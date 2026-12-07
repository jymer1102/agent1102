// The one place that writes the `profiles` table.
//
// Why this exists: profile rows used to be written from several places (sign-up, saving a name, a profile picture, the phone
// sync), and most of them wrote ONLY the one thing they were about. An upsert of just { id, phone } on an account that had no
// profile row yet made a row with a phone number and nothing else: no name, no email. This file always writes a COMPLETE row
// (name, email, phone, preferred name, picture) built from the signed-in account, and never replaces something already saved
// with an empty value.
//
// Columns added later (preferred_name, trex_high_score, pacman_high_score, chat_background_url) come from supabase/schema.sql. If it has not been
// run yet, a write that mentions them is repeated without them, so nothing breaks in the meantime.
"use strict";
const { toE164, withPlus } = require("./phone");

const LATER_COLUMNS = ["preferred_name", "trex_high_score", "pacman_high_score", "chat_background_url"];

// Postgres says 42703 and PostgREST says PGRST204 when a column isn't there.
const isMissingColumn = e => !!e && (e.code === "42703" || e.code === "PGRST204" || /column .* does not exist|could not find the .* column/i.test(String(e.message || "")));

// The first of these that is a non-empty string.
const firstText = (...values) => { for (const v of values) if (typeof v === "string" && v.trim()) return v.trim(); return null; };

// A preferred name is shown to the AI, so keep it short, on one line, and free of anything that looks like markup.
const MAX_PREFERRED = 40;
function cleanPreferredName(input) {
  if (typeof input !== "string") return "";
  return input.replace(/[\p{Cc}<>`]/gu, " ").replace(/\s+/g, " ").trim().slice(0, MAX_PREFERRED);
}

// First and last name. They are kept on the account as first_name and last_name, and joined into `name` (what the rest of the app,
// the profiles table and saved chats use). Each part is one short plain line.
const MAX_NAME_PART = 30; // two parts + a space stay inside the 60-character limit on a full name
function cleanNamePart(input) {
  if (typeof input !== "string") return "";
  return input.replace(/[\p{Cc}<>`]/gu, " ").replace(/\s+/g, " ").trim().slice(0, MAX_NAME_PART);
}
const joinName = (first, last) => [cleanNamePart(first), cleanNamePart(last)].filter(Boolean).join(" ");
// "Mary Jane Watson" -> first "Mary", last "Jane Watson" (for accounts made before the two boxes existed)
function splitName(full) {
  const t = typeof full === "string" ? full.replace(/\s+/g, " ").trim() : "";
  const i = t.indexOf(" ");
  return i < 0 ? { first: t, last: "" } : { first: t.slice(0, i), last: t.slice(i + 1) };
}

function createProfiles({ supabaseAdmin }) {
  // Writes one row. `row` must contain the id.
  async function write(row) {
    const full = { ...row, updated_at: new Date().toISOString() };
    let { error } = await supabaseAdmin.from("profiles").upsert(full);
    if (error && isMissingColumn(error)) {
      const slim = { ...full };
      for (const c of LATER_COLUMNS) delete slim[c];
      ({ error } = await supabaseAdmin.from("profiles").upsert(slim));
    }
    return error || null;
  }

  // Brings this person's row up to date from their account, then applies `extra` (what just changed) on top.
  // `user` is the account from Supabase (it has id, email, phone and user_metadata). Existing saved values are kept
  // unless the account has something better; nothing is ever blanked.
  async function ensure(user, extra = {}) {
    if (!user || !user.id) return null;
    let row = null;
    try {
      const r = await supabaseAdmin.from("profiles").select("*").eq("id", user.id).maybeSingle();
      row = r && r.data ? r.data : null;
    } catch (_) { /* can't read it: write what we know */ }
    const m = user.user_metadata || {};
    const next = {
      id: user.id,
      name: firstText(extra.name, row && row.name, m.name, m.full_name),
      email: firstText(user.email, row && row.email),
      // the phone number: the real account column first (Supabase keeps it without the "+"), then what is saved, then what was typed at sign-up
      phone: firstText(withPlus(user.phone), row && (toE164(row.phone) || row.phone), toE164(m.phone)),
      preferred_name: firstText(extra.preferred_name, row && row.preferred_name, cleanPreferredName(m.preferred_name)),
      avatar_url: firstText(extra.avatar_url, row && row.avatar_url),
    };
    for (const k of Object.keys(extra)) if (!(k in next) && extra[k] !== undefined) next[k] = extra[k];
    if ("avatar_url" in extra && extra.avatar_url === null) next.avatar_url = null; // removing the picture is a real change
    if ("preferred_name" in extra && extra.preferred_name === "") next.preferred_name = null; // so is clearing the preferred name
    return write(next);
  }

  // At most once per account per server start, in the background: used when someone signs in or refreshes, so an account
  // that has no profile row (or an incomplete one) is fixed the next time they show up.
  const done = new Set();
  function ensureOnce(user) {
    if (!user || !user.id || done.has(user.id)) return;
    done.add(user.id);
    if (done.size > 5000) done.delete(done.values().next().value);
    ensure(user).then(err => { if (err) done.delete(user.id); }, () => done.delete(user.id));
  }

  return { ensure, ensureOnce, write };
}

module.exports = { createProfiles, cleanPreferredName, MAX_PREFERRED, isMissingColumn, cleanNamePart, joinName, splitName, MAX_NAME_PART };
