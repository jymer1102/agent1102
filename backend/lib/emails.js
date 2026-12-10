// ============================================================
//  More than one email on an account (supabase/emails.sql).
//
//  The account's PRIMARY email is Supabase's own account email (auth.users.email): it is where every email the app sends goes (codes,
//  reset links, confirmations). The others are kept in the user_emails table. Any VERIFIED address can be typed at sign-in: the server
//  swaps it for the primary one before it asks Supabase to check the password, so there is still just one password per account.
//
//  An address is verified by a code emailed to it. The only mail Supabase will send to an address that is not an account yet is its
//  "email me a code" one, so that is what is used: Supabase makes a throwaway account for the address (marked with PROBE_FLAG), the
//  code comes back to us, and the throwaway account is deleted at once. An address is never "verified" until its code has been typed.
//  Supabase's template that carries the code ("Confirm signup", the one used for addresses that are new) must show {{ .Token }}.
//
//  Rules that keep this safe:
//    - an unverified address can never be used to sign in
//    - a verified address belongs to exactly one account (a unique index in emails.sql, and a check here)
//    - the code of an address that already has a real account signs THAT account in, so it is refused and the session thrown away
// ============================================================
"use strict";

const { looksLikeEmail } = require("./gotrue");

const MAX_EMAILS = 5;                 // per account, verified and waiting together
const PENDING_HOURS = 24;             // an address nobody confirmed within a day is forgotten
const PROBE_FLAG = "agent1102_email_check";
const TABLE = "user_emails";

const norm = e => String(e == null ? "" : e).trim().toLowerCase();
const tableMissing = e => !!e && (e.code === "42P01" || e.code === "PGRST205" || /relation .* does not exist|schema cache|could not find the table/i.test(String(e.message || "")));
const uniqueViolation = e => !!e && (e.code === "23505" || /duplicate key|unique constraint/i.test(String(e.message || "")));

// An error whose message is already written for the person, with the status to answer with
class EmailError extends Error {
  constructor(message, status = 400, extra = {}) { super(message); this.status = status; this.extra = extra; }
}

const MSG = {
  notSetUp: "Adding more emails isn't set up on this server yet. The site owner needs to run supabase/emails.sql once.",
  badAddress: "That email address doesn't look right. Please check it and try again.",
  mine: "That email is already on your account.",
  taken: "That email can't be added. It may already belong to another account.",
  tooMany: `You can have up to ${MAX_EMAILS} emails on one account. Remove one first.`,
  notFound: "I couldn't find that email on your account.",
  addFirst: "Add that email first, then I'll send it a code.",
  badCode: "That code isn't right, or it has expired. Check your newest email, or ask for a new code.",
  sendFailed: "I couldn't email a code to that address right now. Please try again in a moment.",
  rate: "Too many attempts. Please wait a minute and try again.",
  primary: "That's your primary email, so it can't be removed. Make another one primary first.",
  notVerified: "Verify that email first, then you can make it your primary one.",
  generic: "Something went wrong on our end. Please try again.",
};

function createEmails({ supabase, supabaseAdmin, auth, siteUrl, profiles }) {
  let missing = false; // the table was never created: sign-in simply ignores extra emails until it is

  const handle = error => {
    if (tableMissing(error)) { missing = true; throw new EmailError(MSG.notSetUp, 503); }
    console.warn("Emails table problem:", error && error.message ? error.message : error);
    throw new EmailError(MSG.generic, 500);
  };
  const guardMissing = () => { if (missing) throw new EmailError(MSG.notSetUp, 503); };

  // ---------- what is stored ----------
  async function rowsOf(userId) {
    const { data, error } = await supabaseAdmin.from(TABLE).select("*").eq("user_id", userId).order("added_at", { ascending: true });
    if (error) handle(error);
    return data || [];
  }

  // The account's own email is always in the list, verified and primary. (Also puts things right if the old "change email" link
  // flow or a hand edit moved the account's email.)
  async function ensurePrimary(user, existing) {
    const email = norm(user && user.email);
    if (!email) return existing || [];
    const all = existing || await rowsOf(user.id);
    const now = new Date().toISOString();
    try {
      const wrong = all.filter(r => r.is_primary && r.email !== email);
      if (wrong.length) { const { error } = await supabaseAdmin.from(TABLE).update({ is_primary: false }).in("id", wrong.map(r => r.id)); if (error) throw error; wrong.forEach(r => { r.is_primary = false; }); }
      const cur = all.find(r => r.email === email);
      if (!cur) {
        const { error } = await supabaseAdmin.from(TABLE).insert({ user_id: user.id, email, verified: true, is_primary: true, verified_at: now });
        if (error && !uniqueViolation(error)) throw error;
        return rowsOf(user.id);
      }
      if (!cur.is_primary || !cur.verified) {
        const { error } = await supabaseAdmin.from(TABLE).update({ is_primary: true, verified: true, verified_at: cur.verified_at || now }).eq("id", cur.id);
        if (error && !uniqueViolation(error)) throw error;
        Object.assign(cur, { is_primary: true, verified: true });
      }
    } catch (e) { if (tableMissing(e)) { missing = true; throw new EmailError(MSG.notSetUp, 503); } console.warn("Could not tidy the primary email row:", e && e.message ? e.message : e); }
    return all;
  }

  const shape = r => ({ id: r.id, email: r.email, verified: !!r.verified, primary: !!r.is_primary, added_at: r.added_at || null });
  const order = (a, b) => (b.primary - a.primary) || (b.verified - a.verified) || String(a.added_at).localeCompare(String(b.added_at));

  // ---------- finding things in Supabase Auth ----------
  // The account (if any) whose email is exactly this one. Supabase has no "find by email" in its JS library, so this asks its admin list
  // with the address as the filter. null = none found (or it couldn't be asked).
  async function findAuthUser(email) {
    try {
      const url = new URL(`${process.env.SUPABASE_URL}/auth/v1/admin/users`);
      url.searchParams.set("filter", email); url.searchParams.set("per_page", "20");
      const res = await fetch(url, { headers: { apikey: process.env.SUPABASE_SERVICE_KEY, Authorization: `Bearer ${process.env.SUPABASE_SERVICE_KEY}` }, signal: AbortSignal.timeout(10000) });
      if (!res.ok) return null;
      const body = await res.json().catch(() => null);
      const users = Array.isArray(body) ? body : body && Array.isArray(body.users) ? body.users : [];
      return users.find(u => norm(u && u.email) === email) || null;
    } catch (_) { return null; }
  }
  const isProbe = u => !!u && !!u.user_metadata && u.user_metadata[PROBE_FLAG] === true;

  // Deletes the throwaway account made to email a code to this address, if one is still there (and only ever such an account: it must carry
  // the flag and never have been confirmed or signed in).
  async function dropProbe(email) {
    const u = await findAuthUser(email);
    if (!u || !isProbe(u) || u.email_confirmed_at || u.confirmed_at || u.last_sign_in_at) return;
    await supabaseAdmin.auth.admin.deleteUser(u.id).catch(e => console.warn("Could not delete a throwaway account:", e && e.message ? e.message : e));
  }

  // Is this address used by somebody else already (a verified extra email, another account's primary one, or a profile)?
  async function takenByOther(email, userId) {
    const { data, error } = await supabaseAdmin.from(TABLE).select("user_id").eq("email", email).eq("verified", true).neq("user_id", userId).limit(1);
    if (error) handle(error);
    if (data && data.length) return true;
    try {
      const { data: prof } = await supabaseAdmin.from("profiles").select("id").eq("email", email).neq("id", userId).limit(1);
      if (prof && prof.length) return true;
    } catch (_) { /* the profile check is only an extra */ }
    const u = await findAuthUser(email);
    return !!u && u.id !== userId && !isProbe(u);
  }

  // ---------- reading ----------
  async function list(user) {
    guardMissing();
    let rows = await ensurePrimary(user);
    // an address nobody confirmed within a day is forgotten, with its throwaway account
    const cutoff = Date.now() - PENDING_HOURS * 3600 * 1000;
    const stale = rows.filter(r => !r.verified && Date.parse(r.added_at) < cutoff);
    if (stale.length) {
      await supabaseAdmin.from(TABLE).delete().in("id", stale.map(r => r.id));
      stale.forEach(r => dropProbe(r.email).catch(() => {}));
      rows = rows.filter(r => !stale.includes(r));
    }
    return rows.map(shape).sort(order);
  }

  // What to hand to Supabase when someone types `typed` at sign-in: their account's primary address if `typed` is one of their other
  // verified ones, otherwise exactly what was typed. Never throws: sign-in must work even when this can't be looked up.
  async function resolveLoginEmail(typed) {
    const e = norm(typed);
    if (missing || !looksLikeEmail(e)) return typed;
    try {
      const { data, error } = await supabaseAdmin.from(TABLE).select("user_id, is_primary").eq("email", e).eq("verified", true).limit(1);
      if (error) { if (tableMissing(error)) missing = true; return typed; }
      const row = data && data[0];
      if (!row || row.is_primary) return typed;
      const { data: found } = await supabaseAdmin.auth.admin.getUserById(row.user_id);
      return found && found.user && found.user.email ? found.user.email : typed;
    } catch (_) { return typed; }
  }

  // ---------- adding ----------
  async function startAdd(user, input) {
    guardMissing();
    const email = norm(input);
    if (!looksLikeEmail(email)) throw new EmailError(MSG.badAddress, 400);
    const rows = await ensurePrimary(user);
    const mine = rows.find(r => r.email === email);
    if (mine && mine.verified) throw new EmailError(MSG.mine, 400);
    if (!mine && rows.length >= MAX_EMAILS) throw new EmailError(MSG.tooMany, 400);
    if (await takenByOther(email, user.id)) throw new EmailError(MSG.taken, 409);

    if (!mine) {
      const { error } = await supabaseAdmin.from(TABLE).insert({ user_id: user.id, email, verified: false, is_primary: false });
      if (error && !uniqueViolation(error)) handle(error);
    }
    const { error } = await supabase.auth.signInWithOtp({ email, options: { shouldCreateUser: true, data: { [PROBE_FLAG]: true }, emailRedirectTo: `${siteUrl()}/auth/callback` } });
    if (error) {
      console.warn(`Code for a new extra email not sent: status ${error.status}, code ${error.code || "(none)"}, message: ${String(error.message || "").slice(0, 200)}`);
      if (error.status === 429 || /rate limit|for security purposes/i.test(error.message || "")) throw new EmailError("I just sent a code. Please wait a minute before asking for another.", 429);
      if (/signups? (not allowed|are disabled)/i.test(error.message || "") || error.code === "signup_disabled") throw new EmailError("I can't verify new addresses while sign-ups are turned off for this site.", 503);
      throw new EmailError(MSG.sendFailed, 503);
    }
    return { email };
  }

  // ---------- confirming ----------
  async function confirm(user, input, codeInput) {
    guardMissing();
    const email = norm(input);
    const token = String(codeInput == null ? "" : codeInput).replace(/\s+/g, "");
    const rows = await rowsOf(user.id);
    const row = rows.find(r => r.email === email && !r.verified);
    if (!row) throw new EmailError(rows.some(r => r.email === email && r.verified) ? MSG.mine : MSG.addFirst, 400);

    let result = await supabase.auth.verifyOtp({ email, token, type: "email" });
    if (result.error && result.error.status !== 429 && result.error.status < 500) result = await supabase.auth.verifyOtp({ email, token, type: "signup" });
    const { data, error } = result;
    if (error) {
      if (error.status === 429) throw new EmailError(MSG.rate, 429);
      if (!error.status || error.status >= 500) throw new EmailError("I couldn't reach the account service just now. Please try again in a moment.", 503);
      throw new EmailError(MSG.badCode, 400, { badCode: true });
    }
    const found = data && data.user;
    if (!found) throw new EmailError(MSG.badCode, 400, { badCode: true });

    if (!isProbe(found) || found.id === user.id) {
      // the code belongs to an account that already existed: it just signed THAT account in, so throw that sign-in away
      if (data.session && found.id !== user.id) Promise.resolve().then(() => supabaseAdmin.auth.admin.signOut(data.session.access_token, "local")).catch(() => {});
      throw new EmailError(MSG.taken, 409);
    }
    await supabaseAdmin.auth.admin.deleteUser(found.id).catch(e => console.warn("Could not delete a throwaway account:", e && e.message ? e.message : e));

    const { error: upErr } = await supabaseAdmin.from(TABLE).update({ verified: true, verified_at: new Date().toISOString() }).eq("id", row.id);
    if (upErr) {
      if (uniqueViolation(upErr)) { await supabaseAdmin.from(TABLE).delete().eq("id", row.id); throw new EmailError(MSG.taken, 409); } // someone else confirmed it a moment earlier
      handle(upErr);
    }
    return list(user);
  }

  // ---------- removing and choosing the primary one ----------
  async function remove(user, id) {
    guardMissing();
    const row = (await rowsOf(user.id)).find(r => r.id === id);
    if (!row) throw new EmailError(MSG.notFound, 404);
    if (row.is_primary || norm(user.email) === row.email) throw new EmailError(MSG.primary, 400);
    const { error } = await supabaseAdmin.from(TABLE).delete().eq("id", row.id).eq("user_id", user.id);
    if (error) handle(error);
    if (!row.verified) dropProbe(row.email).catch(() => {});
    return list(user);
  }

  async function makePrimary(user, id) {
    guardMissing();
    const rows = await ensurePrimary(user);
    const row = rows.find(r => r.id === id);
    if (!row) throw new EmailError(MSG.notFound, 404);
    if (!row.verified) throw new EmailError(MSG.notVerified, 400);
    if (!row.is_primary) {
      // Supabase's account email IS the primary one: that is where its emails go. Changed here with the admin API (no confirmation link needed:
      // this address was already confirmed with its code).
      const { error } = await supabaseAdmin.auth.admin.updateUserById(user.id, { email: row.email, email_confirm: true });
      if (error) {
        console.warn("Could not change the primary email:", error.message);
        throw new EmailError(/already|exists|registered/i.test(error.message || "") ? MSG.taken : "I couldn't change your primary email. Please try again.", /already|exists|registered/i.test(error.message || "") ? 409 : 500);
      }
      const old = rows.find(r => r.is_primary);
      if (old) await supabaseAdmin.from(TABLE).update({ is_primary: false }).eq("id", old.id);
      const { error: setErr } = await supabaseAdmin.from(TABLE).update({ is_primary: true }).eq("id", row.id);
      if (setErr && !uniqueViolation(setErr)) handle(setErr);
      auth.invalidate(user.id);
      if (profiles) await profiles.ensure({ ...user, email: row.email }).catch(() => {}); // the profile row shows the new primary address
    }
    return { emails: await list({ ...user, email: row.email }), primary: row.email };
  }

  return { list, resolveLoginEmail, startAdd, confirm, remove, makePrimary, ensurePrimary, EmailError, MAX_EMAILS, get missing() { return missing; } };
}

module.exports = { createEmails, EmailError, MAX_EMAILS, PROBE_FLAG, PENDING_HOURS };
