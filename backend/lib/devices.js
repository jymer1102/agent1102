// ============================================================
//  Trusted devices: which browsers have already proved (with an emailed code) that they belong to an account.
//
//  How it works: each browser keeps a long random secret in localStorage. After the person types the emailed code, the server
//  saves a fingerprint of that secret for that account (supabase/devices.sql). Next time that browser signs in, the secret matches
//  and no code is needed. A different browser, or one that hasn't been used for TRUST_DAYS, has to confirm by email again.
//  Only sha256("<user id>:<secret>") is stored, so the table alone can't be used to pose as a trusted browser, and the same
//  browser looks different to every account.
// ============================================================
"use strict";
const crypto = require("crypto");

const TRUST_DAYS = (() => { const n = Number(process.env.DEVICE_TRUST_DAYS); return Number.isFinite(n) && n >= 1 && n <= 365 ? Math.floor(n) : 90; })();
const MAX_DEVICES = 20; // per account; the least recently used are dropped past this
const TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/; // what the page generates (43 characters from 32 random bytes)
const DAY = 24 * 3600 * 1000;

const validToken = t => typeof t === "string" && TOKEN_RE.test(t);
const hashToken = (userId, token) => crypto.createHash("sha256").update(`${userId}:${token}`).digest("hex");
const tableMissing = e => !!e && (e.code === "42P01" || e.code === "PGRST205" || /relation .* does not exist|schema cache/i.test(e.message || ""));

// A short, human label from the browser's own description, so a list of devices could be recognised: "Chrome on Windows"
function labelFor(userAgent) {
  const ua = String(userAgent || "");
  const browser = /Edg\//.test(ua) ? "Edge" : /OPR\/|Opera/.test(ua) ? "Opera" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
  const os = /Windows/.test(ua) ? "Windows" : /Android/.test(ua) ? "Android" : /iPhone|iPad|iOS/.test(ua) ? "iOS" : /Mac OS X|Macintosh/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "";
  return os ? `${browser} on ${os}` : browser;
}

function createDevices({ supabaseAdmin, enabled = true }) {
  let missing = false; // the table was never created: the check is off until it is (a setup gap must not lock everyone out)

  // true when device checking applies at all
  const active = () => enabled && !missing;

  // Is this browser trusted for this account? Resolves true/false. REJECTS on a temporary failure, and the caller then asks for a code (safe side).
  async function isTrusted(userId, token) {
    if (!validToken(token)) return false;
    const hash = hashToken(userId, token);
    const { data, error } = await supabaseAdmin.from("trusted_devices").select("id, last_used_at").eq("user_id", userId).eq("token_hash", hash).maybeSingle();
    if (error) {
      if (tableMissing(error)) { missing = true; console.warn("trusted_devices table not found: run supabase/devices.sql. New-device email checks are off until then."); return true; }
      throw new Error(error.message);
    }
    if (!data) return false;
    const idle = Date.now() - new Date(data.last_used_at).getTime();
    if (idle > TRUST_DAYS * DAY) return false; // not used for a long time: confirm again
    if (idle > DAY) supabaseAdmin.from("trusted_devices").update({ last_used_at: new Date().toISOString() }).eq("id", data.id).then(() => {}, () => {}); // (about once a day is enough)
    return true;
  }

  // Remember this browser for this account (call only after it proved itself with an emailed code). Never throws: signing in must not fail over this.
  async function trust(userId, token, userAgent) {
    if (!active() || !validToken(token)) return false;
    try {
      const now = new Date().toISOString();
      const { error } = await supabaseAdmin.from("trusted_devices").upsert({ user_id: userId, token_hash: hashToken(userId, token), label: labelFor(userAgent), last_used_at: now }, { onConflict: "user_id,token_hash" });
      if (error) { if (tableMissing(error)) missing = true; console.warn("Could not remember this device:", error.message); return false; }
      // keep only the newest MAX_DEVICES
      const { data } = await supabaseAdmin.from("trusted_devices").select("id").eq("user_id", userId).order("last_used_at", { ascending: false });
      const extra = (data || []).slice(MAX_DEVICES).map(r => r.id);
      if (extra.length) await supabaseAdmin.from("trusted_devices").delete().in("id", extra);
      return true;
    } catch (e) { console.warn("Could not remember this device:", e && e.message); return false; }
  }

  // Forget every device of this account (after a password change: the old ones were trusted under the old password)
  async function revokeAll(userId) {
    if (!active()) return;
    try { await supabaseAdmin.from("trusted_devices").delete().eq("user_id", userId); } catch (e) { console.warn("Could not clear trusted devices:", e && e.message); }
  }

  // at start-up: say so in the log if the table was never created, so a missing setup step is noticed
  async function probe() {
    if (!enabled) return;
    const { error } = await supabaseAdmin.from("trusted_devices").select("id").limit(1);
    if (error && tableMissing(error)) { missing = true; console.warn("trusted_devices table not found: run supabase/devices.sql. New-device email checks are off until then."); }
  }

  return { enabled, active, isTrusted, trust, revokeAll, probe };
}

module.exports = { createDevices, validToken, hashToken, labelFor, TRUST_DAYS, MAX_DEVICES };
