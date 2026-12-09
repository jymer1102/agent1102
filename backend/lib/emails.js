// Several emails per account.
//
// Supabase Auth keeps ONE email per account, so the app keeps its own list in the account_emails table (supabase/schema.sql):
// the main email (is_primary: the one Supabase has, where sign-in codes and password resets go) plus extra emails the person added.
//
// Adding one: the server asks Supabase to change the account's email to it, and Supabase emails the new address a confirmation (the
// same safe flow as before). The new address is saved here as "waiting" (verified_at = null). Once the link in that email is opened,
// Supabase's email IS the new address; reconcile() notices, marks it verified, and puts the original address back as the main one
// (so nothing changes for the person except that they can now sign in with either). Only a verified email can sign in.
"use strict";

const norm = e => String(e || "").trim().toLowerCase();
const DAY = 24 * 3600 * 1000;
const tableMissing = e => !!e && (["42P01", "PGRST205", "PGRST204"].includes(String(e.code || "")) || /does not exist|schema cache|could not find the table/i.test(String(e.message || "")));

function createEmails(supabaseAdmin) {
  const T = () => supabaseAdmin.from("account_emails");

  async function listFor(userId) {
    const { data, error } = await T().select("email, user_id, verified_at, is_primary, created_at").eq("user_id", userId);
    if (error) return tableMissing(error) ? null : Promise.reject(error); // null: schema.sql hasn't been run, so there are no extra emails
    return data || [];
  }

  // Makes the list agree with the account Supabase has. Returns the rows (null when the table isn't there).
  async function reconcile(user) {
    if (!user || !user.id) return null;
    const cur = norm(user.email);
    let rows = await listFor(user.id);
    if (rows === null || !cur) return rows;
    const curRow = rows.find(r => r.email === cur);
    const primary = rows.find(r => r.is_primary);
    if (curRow && curRow.is_primary) return rows; // nothing to do: the usual case

    const now = new Date().toISOString();
    if (curRow && !curRow.verified_at && primary) {
      // an address that was waiting for confirmation has just been confirmed: it is verified now, and the original stays the main one
      await T().update({ verified_at: now }).eq("email", cur);
      const { error } = await supabaseAdmin.auth.admin.updateUserById(user.id, { email: primary.email, email_confirm: true });
      if (error) { // couldn't put the original back: leave things as Supabase has them, with the newly confirmed address as the main one
        console.warn(`Couldn't put ${user.id}'s original email back as the main one: ${error.message}`);
        await T().update({ is_primary: false }).eq("user_id", user.id);
        await T().update({ is_primary: true }).eq("email", cur);
      }
    } else {
      // Supabase's email is one this list doesn't know (or only knows as an extra): it is the main one now. The others stay as extras.
      await T().update({ is_primary: false }).eq("user_id", user.id);
      if (curRow) await T().update({ is_primary: true, verified_at: curRow.verified_at || now }).eq("email", cur);
      else await T().insert({ email: cur, user_id: user.id, verified_at: now, is_primary: true });
    }
    return listFor(user.id);
  }

  // The address to sign in as: an extra verified email belongs to an account whose main email is something else, so the password
  // check has to be made against that main one. Anything else is used as typed.
  async function resolveLoginEmail(typed) {
    const e = norm(typed);
    if (!e) return typed;
    try {
      const { data: row, error } = await T().select("user_id, verified_at, is_primary").eq("email", e).maybeSingle();
      if (error || !row || !row.verified_at || row.is_primary) return typed;
      const { data: main } = await T().select("email").eq("user_id", row.user_id).eq("is_primary", true).maybeSingle();
      return main && main.email ? main.email : typed;
    } catch (_) { return typed; }
  }

  // Is this address already an extra email of someone's account (so it can't be used to sign up)?
  async function isExtraEmail(typed) {
    try {
      const { data: row } = await T().select("is_primary, verified_at").eq("email", norm(typed)).maybeSingle();
      return !!(row && row.verified_at && !row.is_primary);
    } catch (_) { return false; }
  }

  // Reserve an address for this account while its confirmation email is out. { error } says why not.
  async function claim(userId, typed) {
    const email = norm(typed);
    const { data: row, error } = await T().select("user_id, verified_at, created_at").eq("email", email).maybeSingle();
    if (error) return { error: tableMissing(error) ? "missing" : "failed" };
    if (row) {
      if (row.user_id === userId) return { error: "yours" };
      const stale = !row.verified_at && Date.now() - Date.parse(row.created_at) > DAY; // an abandoned, never-confirmed attempt by someone else
      if (!stale) return { error: "taken" };
      await T().delete().eq("email", email);
    }
    const { error: insErr } = await T().insert({ email, user_id: userId, verified_at: null, is_primary: false });
    return insErr ? { error: insErr.code === "23505" ? "taken" : "failed" } : { email };
  }

  // Make a confirmed extra email the main one (Supabase's own email has already been switched to it). The old main stays on the list as an extra.
  // Demoting first keeps "one main email per account" true at every step; if the second step fails, reconcile() settles it on the next look.
  async function setPrimary(userId, typed) {
    const email = norm(typed);
    await T().update({ is_primary: false }).eq("user_id", userId);
    const { error } = await T().update({ is_primary: true }).eq("user_id", userId).eq("email", email);
    return error || null;
  }

  async function release(userId, typed) { await T().delete().eq("user_id", userId).eq("email", norm(typed)).eq("is_primary", false); }

  // what the page shows: the main email first, then the others, with confirmed or waiting
  function present(rows) {
    return (rows || []).slice().sort((a, b) => (b.is_primary ? 1 : 0) - (a.is_primary ? 1 : 0) || String(a.created_at).localeCompare(String(b.created_at)))
      .map(r => ({ email: r.email, primary: !!r.is_primary, verified: !!r.verified_at }));
  }

  return { reconcile, resolveLoginEmail, isExtraEmail, claim, release, setPrimary, listFor, present, tableMissing };
}

module.exports = { createEmails, norm };
