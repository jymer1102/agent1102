// ============================================================
//  Suspensions and bans, in one place.
//
//  Where a suspension is kept: in the account's app_metadata, under "suspension" (only the service key can write app_metadata, so
//  nobody can lift their own). It says how long, and WHY:
//      { until: "2026-12-20T10:00:00.000Z", permanent: false, reason: "Spamming other people", since: "...", by: "<admin id>" }
//
//  Why not Supabase's own ban (banned_until)? Supabase refuses a banned person's password sign-in before the app can do anything, so
//  there is no way to make them confirm with the emailed code first and THEN tell them why. With the suspension kept here, the
//  password is checked, the emailed code is asked for as usual, and only then does the person see the "Access revoked" page.
//  The server still turns away every request that carries a suspended account's sign-in (server.js), and refuses to refresh or
//  verify one, so a suspension takes hold at once.
//
//  Older suspensions made by the previous version live in Supabase's banned_until. They still count (readSuspension reads both),
//  they just have no reason. Lifting one clears both places.
//
//  Plain logic only: no network or database calls, so it is tested on its own (test/admin.test.js).
// ============================================================
"use strict";

const HOUR = 3600 * 1000;
const PERMANENT_HOURS = 876000;           // 100 years: how "banned for good" is stored
const BAN_AFTER_MS = 5 * 365 * 24 * HOUR; // longer than this reads as a ban rather than a suspension
const MAX_REASON = 500;

// Anything the admin typed, tidied: plain text, one paragraph break at most, not too long. Empty = "no reason given".
function cleanReason(input) {
  if (typeof input !== "string") return "";
  // (\p{Cc} is every control character; line breaks are kept and tidied separately)
  return input.replace(/\r\n?/g, "\n").replace(/[^\P{Cc}\n\t]|[<>]/gu, " ").replace(/[ \t]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, MAX_REASON);
}

// The stored record for a new suspension of `hours` (or for good).
function buildSuspension({ hours, permanent, reason, by }, now = Date.now()) {
  const h = permanent ? PERMANENT_HOURS : hours;
  return {
    until: new Date(now + h * HOUR).toISOString(),
    permanent: !!permanent,
    reason: cleanReason(reason),
    since: new Date(now).toISOString(),
    ...(by ? { by: String(by) } : {}),
  };
}

// null while the account is allowed in; otherwise { status: "suspended" | "banned", until, permanent, reason, since }.
function readSuspension(user, now = Date.now()) {
  if (!user) return null;
  const meta = user.app_metadata && typeof user.app_metadata === "object" ? user.app_metadata.suspension : null;
  let until = NaN, reason = "", since = null, permanent = false;
  if (meta && typeof meta === "object") {
    until = Date.parse(meta.until);
    reason = typeof meta.reason === "string" ? meta.reason : "";
    since = typeof meta.since === "string" ? meta.since : null;
    permanent = meta.permanent === true;
  }
  const legacy = Date.parse(user.banned_until); // Supabase's own ban, from before reasons existed
  if (Number.isFinite(legacy) && legacy > now && !(Number.isFinite(until) && until > now)) { until = legacy; reason = ""; since = null; permanent = false; }
  if (!Number.isFinite(until) || until <= now) return null;
  const forGood = permanent || until - now > BAN_AFTER_MS;
  return { status: forGood ? "banned" : "suspended", until: new Date(until).toISOString(), permanent: forGood, reason, since };
}

// true while the account is suspended or banned (replaces the old check of banned_until alone)
const isSuspended = (user, now) => !!readSuspension(user, now);

// What the person themselves may be shown on the "Access revoked" page.
function publicDetails(user, now) {
  const s = readSuspension(user, now);
  if (!s) return null;
  return { status: s.status, permanent: s.permanent, until: s.permanent ? null : s.until, since: s.since, reason: s.reason };
}

module.exports = { readSuspension, isSuspended, publicDetails, buildSuspension, cleanReason, PERMANENT_HOURS, MAX_REASON };
