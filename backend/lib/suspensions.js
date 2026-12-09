// Suspensions and bans, kept by the app in the account_suspensions table (supabase/admin.sql).
//
// Why not just use Supabase's own "ban": Supabase refuses a banned account's sign-in outright, before any emailed code is checked, so the
// person only ever sees an error and there is nowhere to say why. With the suspension kept here the person signs in normally (password,
// then the emailed code), and only afterwards is told, on the "Access revoked" page, whether they were banned or suspended, until when,
// and the reason the admin wrote. Every other request from a suspended account is turned away (the check in server.js).
// An account Supabase itself has banned (banned_until, set by hand in its dashboard) is still honoured; it just has no reason to show.
"use strict";

const HOUR = 3600 * 1000;
const tableMissing = e => !!e && (["42P01", "PGRST205", "PGRST204"].includes(String(e.code || "")) || /does not exist|schema cache|could not find the table/i.test(String(e.message || "")));

// What the "Access revoked" page is told (and nothing else: no ids, no admin names).
//   { status: "suspended" | "banned", until: ISO date | null (null = for good), reason: text | "", since: ISO date | null }
function describe(row, now = Date.now()) {
  if (!row) return null;
  const until = row.until ? Date.parse(row.until) : null;
  if (until !== null && (!Number.isFinite(until) || until <= now)) return null; // it has run out
  const forGood = until === null || row.permanent === true;
  return { status: forGood ? "banned" : "suspended", until: forGood ? null : new Date(until).toISOString(), reason: String(row.reason || "").trim(), since: row.created_at || null };
}

// Supabase's own ban on an account, in the same shape (more than 5 years ahead reads as a ban, as in lib/admin.js)
function fromSupabaseBan(user, now = Date.now()) {
  const until = Date.parse(user && user.banned_until);
  if (!Number.isFinite(until) || until <= now) return null;
  const forGood = until - now > 5 * 365 * 24 * HOUR;
  return { status: forGood ? "banned" : "suspended", until: forGood ? null : new Date(until).toISOString(), reason: "", since: null };
}

function createSuspensions(supabaseAdmin, { ttlMs = 20 * 1000, maxEntries = 2000 } = {}) {
  const cache = new Map(); // user id -> { at, row }
  let warnedAt = 0;

  async function rowFor(userId) {
    const hit = cache.get(userId);
    if (hit && Date.now() - hit.at < ttlMs) return hit.row;
    const { data, error } = await supabaseAdmin.from("account_suspensions").select("user_id, reason, until, permanent, created_at").eq("user_id", userId).maybeSingle();
    if (error) {
      if (!tableMissing(error) && Date.now() - warnedAt > 60000) { warnedAt = Date.now(); console.warn("Couldn't check whether an account is suspended:", error.message); }
      if (tableMissing(error)) cache.set(userId, { at: Date.now(), row: null });
      return null; // can't tell: the person isn't locked out by a hiccup
    }
    cache.set(userId, { at: Date.now(), row: data || null });
    if (cache.size > maxEntries) cache.delete(cache.keys().next().value);
    return data || null;
  }

  // null when the account may be used, else what the page shows
  async function restriction(user) {
    if (!user || !user.id) return null;
    return describe(await rowFor(user.id)) || fromSupabaseBan(user);
  }

  function invalidate(userId) { cache.delete(userId); }

  // { hours, permanent } from lib/admin.js parseSuspension; the reason is plain text, up to 500 characters
  async function set(userId, { hours, permanent, reason, by }) {
    const row = {
      user_id: userId, permanent: !!permanent, until: permanent ? null : new Date(Date.now() + hours * HOUR).toISOString(),
      reason: String(reason || "").trim().slice(0, 500) || null, created_by: by || null, created_at: new Date().toISOString(),
    };
    const { error } = await supabaseAdmin.from("account_suspensions").upsert(row, { onConflict: "user_id" });
    invalidate(userId);
    return { error: error || null, row };
  }

  async function clear(userId) {
    const { error } = await supabaseAdmin.from("account_suspensions").delete().eq("user_id", userId);
    invalidate(userId);
    return { error: error || null };
  }

  // the suspensions that are on now, by user id (for the admin's account list)
  async function activeByUser() {
    const { data, error } = await supabaseAdmin.from("account_suspensions").select("user_id, reason, until, permanent, created_at");
    const map = new Map();
    if (error || !data) return map;
    for (const row of data) { const d = describe(row); if (d) map.set(row.user_id, d); }
    return map;
  }

  return { restriction, set, clear, invalidate, activeByUser, tableMissing };
}

module.exports = { createSuspensions, describe, fromSupabaseBan, tableMissing };
