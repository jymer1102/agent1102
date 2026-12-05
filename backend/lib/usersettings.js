// Each person's AI settings (Settings -> AI): the written preferences, and their own AI key (Groq, OpenAI, Claude, Gemini...).
// Stored in the user_settings table (supabase/settings.sql), read and written only by the server.
//
// The key columns are ai_provider / ai_key_enc / ai_key_last4 / ai_model / ai_base_url. Older installs only have groq_key_enc and
// groq_key_last4 (the Groq-only version): until settings.sql is run again, those are read as "a Groq key" and everything that
// worked before keeps working; saving any other AI says the SQL needs running.
"use strict";

const providers = require("./providers");

const MAX_TEXT = 1500;

// "table doesn't exist yet" in the two ways Supabase reports it: the new table was never created with settings.sql
const tableMissing = e => !!e && (e.code === "42P01" || e.code === "PGRST205" || /relation .* does not exist|schema cache/i.test(e.message || ""));
// "these columns aren't there yet": settings.sql was run before the any-AI update and not since
const columnsMissing = e => !!e && (e.code === "42703" || e.code === "PGRST204" || /column .* does not exist|could not find the .* column/i.test(e.message || ""));

const NEW_COLUMNS = "talk_style, about_me, ai_provider, ai_key_enc, ai_key_last4, ai_model, ai_base_url";
const OLD_COLUMNS = "talk_style, about_me, groq_key_enc, groq_key_last4";

// Plain text only, trimmed and capped: this text is shown back to the person and placed inside the AI's prompt
const keepChar = ch => { const c = ch.codePointAt(0); return c === 9 || c === 10 || c === 13 || (c >= 32 && c !== 127); }; // tab, newlines and visible text; no other control characters
const cleanText = v => Array.from(String(v == null ? "" : v)).filter(keepChar).join("").trim().slice(0, MAX_TEXT);

function createUserSettings({ supabaseAdmin, box, ttlMs = 60 * 1000 }) {
  const cache = new Map(); // userId -> { at, row }  (a minute is plenty; every write clears it)
  let missing = false;     // set when the table doesn't exist, so we stop asking
  let legacy = false;      // set when the table only has the old Groq-only columns

  async function loadRow(userId) {
    if (missing) return { row: null, available: false };
    const hit = cache.get(userId);
    if (hit && Date.now() - hit.at < ttlMs) return { row: hit.row, available: true };
    const read = () => supabaseAdmin.from("user_settings").select(legacy ? OLD_COLUMNS : NEW_COLUMNS).eq("user_id", userId).maybeSingle();
    let { data, error } = await read();
    if (error && !legacy && columnsMissing(error)) {
      legacy = true;
      console.warn("user_settings has no ai_provider column yet: run supabase/settings.sql again to let people use keys from OpenAI, Claude, Gemini and others. Until then only Groq keys work.");
      ({ data, error } = await read());
    }
    if (error) {
      if (tableMissing(error)) { missing = true; console.warn("user_settings table not found: run supabase/settings.sql. Per-person settings are off until then."); return { row: null, available: false }; }
      throw new Error(error.message);
    }
    // old-style rows are shown to the rest of the code in the new shape
    if (legacy && data) data = { ...data, ai_provider: data.groq_key_enc ? "groq" : null, ai_key_enc: data.groq_key_enc, ai_key_last4: data.groq_key_last4, ai_model: null, ai_base_url: null };
    cache.set(userId, { at: Date.now(), row: data || null });
    if (cache.size > 2000) cache.delete(cache.keys().next().value);
    return { row: data || null, available: true };
  }

  // what the page and the prompt need. Never includes the key itself.
  async function load(userId) {
    try {
      const { row, available } = await loadRow(userId);
      // A saved key only counts if it can still be read. If the server's secret changed, or the value was damaged, the shared key
      // is what's really being used, so the page must not claim otherwise: it says the key needs pasting again.
      const saved = !!(row && row.ai_key_enc);
      const readable = saved && !!box && box.decrypt(row.ai_key_enc, userId) !== null;
      return {
        available, canStoreKey: !!box, anyProvider: !legacy,
        talkStyle: (row && row.talk_style) || "", aboutMe: (row && row.about_me) || "",
        hasKey: readable, keyUnreadable: saved && !readable, last4: readable ? (row.ai_key_last4 || "") : "",
        provider: saved && providers.isProvider(row.ai_provider) ? row.ai_provider : (saved ? "groq" : ""),
        model: saved ? (row.ai_model || "") : "", baseUrl: saved ? (row.ai_base_url || "") : "",
      };
    } catch (e) {
      console.warn("Loading settings failed:", e.message);
      return { available: false, canStoreKey: !!box, anyProvider: !legacy, talkStyle: "", aboutMe: "", hasKey: false, keyUnreadable: false, last4: "", provider: "", model: "", baseUrl: "" };
    }
  }

  // the AI the person chose, with their key ready to use: { provider, key, model, baseUrl }, or null (none saved, or the key can't
  // be decrypted: then the shared key is used)
  async function aiConfig(userId) {
    if (!box) return null;
    try {
      const { row } = await loadRow(userId);
      if (!row || !row.ai_key_enc) return null;
      const key = box.decrypt(row.ai_key_enc, userId);
      if (key === null) return null;
      return { provider: providers.isProvider(row.ai_provider) ? row.ai_provider : "groq", key, model: row.ai_model || "", baseUrl: row.ai_base_url || "" };
    } catch (_) { return null; }
  }

  async function upsert(userId, fields) {
    if (missing) throw Object.assign(new Error("settings storage is not set up"), { notSetUp: true });
    const { error } = await supabaseAdmin.from("user_settings").upsert({ user_id: userId, ...fields, updated_at: new Date().toISOString() });
    cache.delete(userId);
    if (error) {
      if (tableMissing(error)) { missing = true; throw Object.assign(new Error("settings storage is not set up"), { notSetUp: true }); }
      throw new Error(error.message);
    }
  }

  const saveText = (userId, { talkStyle, aboutMe }) => upsert(userId, { talk_style: cleanText(talkStyle), about_me: cleanText(aboutMe) });

  // Saves the person's AI: { provider, key, model, baseUrl }. (async on purpose: a refusal is always a rejected promise, never a synchronous throw)
  async function setKey(userId, { provider, key, model, baseUrl }) {
    if (!box) throw Object.assign(new Error("no encryption secret"), { noSecret: true });
    const enc = box.encrypt(key, userId), last4 = key.slice(-4);
    if (!legacy) await loadRow(userId).catch(() => {}); // finds out whether the new columns exist before writing to them
    if (legacy) {
      if (provider !== "groq" || model) throw Object.assign(new Error("settings storage needs the update"), { needsUpdate: true });
      return upsert(userId, { groq_key_enc: enc, groq_key_last4: last4 });
    }
    return upsert(userId, { ai_provider: provider, ai_key_enc: enc, ai_key_last4: last4, ai_model: model || null, ai_base_url: baseUrl || null, groq_key_enc: null, groq_key_last4: null });
  }
  // changes only the model name, keeping the saved key (so switching models doesn't mean pasting the key again)
  async function setModel(userId, model) {
    if (!legacy) await loadRow(userId).catch(() => {});
    if (legacy) throw Object.assign(new Error("settings storage needs the update"), { needsUpdate: true });
    return upsert(userId, { ai_model: model || null });
  }
  async function clearKey(userId) {
    if (!legacy) await loadRow(userId).catch(() => {});
    if (legacy) return upsert(userId, { groq_key_enc: null, groq_key_last4: null });
    return upsert(userId, { ai_provider: null, ai_key_enc: null, ai_key_last4: null, ai_model: null, ai_base_url: null, groq_key_enc: null, groq_key_last4: null });
  }

  return { load, aiConfig, saveText, setKey, setModel, clearKey, invalidate: id => cache.delete(id), MAX_TEXT, cleanText };
}

module.exports = { createUserSettings, MAX_TEXT, cleanText };
