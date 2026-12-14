// Settings -> AI: the person's written preferences and their own AI key (Groq, OpenAI, Claude, Gemini, ...).
//   GET    /settings        what's saved (never the key itself: only whether there is one, which AI, and its last 4 characters),
//                           plus the list of AIs the page offers
//   POST   /settings/ai     save "how to talk to me" + "what to know about me"
//   POST   /settings/key    check the key with its AI, then save it (encrypted). Leave the key out to only change the model name.
//   DELETE /settings/key    go back to the shared key
//   (POST/DELETE /settings/groq-key still work: they are the same thing for a Groq key, kept for pages opened before the update)
"use strict";
const providers = require("../lib/providers");
const { safeFetch } = require("../lib/ssrf");

module.exports = function (ctx) {
  const { app, needUser, userSettings, MSG, fail, L } = ctx;
  const MAX = userSettings.MAX_TEXT;
  const NOT_SET_UP = "Saving settings isn't set up on this server yet. The site owner needs to run supabase/settings.sql once.";
  const NEEDS_UPDATE = "Using an AI other than Groq isn't set up on this server yet. The site owner needs to run supabase/settings.sql again.";

  // Asks the AI's own service whether the key works (a cheap "who am I" / "list models" request: nothing is generated or billed).
  // "unchecked": the service has no such page, so the key will be tried for real the first time it is used.
  async function checkKey(providerId, baseUrl, key) {
    const target = providers.checkUrl(providerId, baseUrl);
    const init = { headers: providers.authHeaders(providerId, key), signal: AbortSignal.timeout(10000) };
    try {
      const r = providerId === "custom" ? await safeFetch(target, init) : await fetch(target, init);
      if (r.ok) return "ok";
      if (r.status === 401 || r.status === 403) return "rejected";
      if (r.status === 400 && /api[_ -]?key|authentication|unauthor/i.test(await r.text().catch(() => ""))) return "rejected"; // (Google answers a bad key with a 400)
      if (r.status === 404 || r.status === 405 || r.status === 501) return "unchecked";
      console.warn(`Key check for ${providerId} got status ${r.status}`); // (never the key itself)
      return "unavailable";
    } catch (e) { console.warn(`Key check for ${providerId} failed: ${e && e.cause && e.cause.code ? e.cause.code : e && e.message}`); return "unavailable"; }
  }

  const send = (res, s) => res.json({
    available: s.available, canStoreKey: s.canStoreKey, anyProvider: s.anyProvider,
    talkStyle: s.talkStyle, aboutMe: s.aboutMe, maxChars: MAX,
    providers: providers.catalog(),
    ai: { provider: s.provider, hasKey: s.hasKey, unreadable: !!s.keyUnreadable, last4: s.last4, model: s.model, baseUrl: s.baseUrl },
  });

  // The accent colour, kept on the account (user_metadata.accent_color), so no SQL is needed. null = the default blue.
  const HEX = /^#[0-9a-f]{6}$/i;
  app.get("/settings/accent", needUser, (req, res) => {
    const c = req.user.user_metadata && req.user.user_metadata.accent_color;
    res.json({ color: HEX.test(c || "") ? c : null });
  });
  app.post("/settings/accent", needUser, L.settings, async (req, res) => {
    const color = req.body && req.body.color;
    if (color !== null && !(typeof color === "string" && HEX.test(color))) return res.status(400).json({ error: "Pick a color like #4faafe." });
    try {
      await ctx.userMeta.patch(req.user.id, { accent_color: color && color.toLowerCase() });
    } catch (e) { return fail(res, 500, MSG.generic, e); }
    res.json({ color: color && color.toLowerCase() });
  });

  // The cookie popup answer follows the account (kept in Supabase auth metadata, so there is no SQL to run)
  const COOKIE_CHOICES = ["all", "essential"];
  app.get("/settings/cookies", needUser, (req, res) => {
    const saved = (req.user.user_metadata || {}).cookie_consent;
    res.set("Cache-Control", "no-store").json({ choice: COOKIE_CHOICES.includes(saved) ? saved : null });
  });
  app.post("/settings/cookies", needUser, L.settings, async (req, res) => {
    const choice = req.body && req.body.choice;
    if (!COOKIE_CHOICES.includes(choice)) return res.status(400).json({ error: "That isn't a cookie choice." });
    await ctx.userMeta.patch(req.user.id, { cookie_consent: choice });
    res.json({ choice });
  });

  app.get("/settings", needUser, async (req, res) => {
    send(res, await userSettings.load(req.user.id));
  });

  app.post("/settings/ai", needUser, L.settings, async (req, res) => {
    const { talkStyle, aboutMe } = req.body || {};
    if ((talkStyle != null && typeof talkStyle !== "string") || (aboutMe != null && typeof aboutMe !== "string")) {
      return res.status(400).json({ error: "Those preferences don't look right. Please check them and try again." });
    }
    if (String(talkStyle || "").length > MAX || String(aboutMe || "").length > MAX) {
      return res.status(400).json({ error: `Each box can hold up to ${MAX} characters. Please shorten it a little.` });
    }
    try {
      await userSettings.saveText(req.user.id, { talkStyle, aboutMe });
    } catch (e) {
      if (e.notSetUp) return res.status(503).json({ error: NOT_SET_UP });
      return fail(res, 500, MSG.generic, e);
    }
    send(res, await userSettings.load(req.user.id));
  });

  // The problems a save can run into, as the answer to send
  function storeProblem(res, e) {
    if (e.notSetUp) return res.status(503).json({ error: NOT_SET_UP });
    if (e.needsUpdate) return res.status(503).json({ error: NEEDS_UPDATE });
    if (e.noSecret) return res.status(503).json({ error: "Saving a key isn't set up on this server yet. The site owner needs to set KEY_ENCRYPTION_SECRET." });
    return fail(res, 500, MSG.generic, e); // (the key is never part of what's logged)
  }

  async function saveKey(req, res, forcedProvider) {
    const body = req.body || {};
    if (!forcedProvider && body.provider != null && typeof body.provider !== "string") return res.status(400).json({ error: "Choose one of the AI services in the list." });
    const providerId = forcedProvider || body.provider || "groq";
    if (!providers.isProvider(providerId)) return res.status(400).json({ error: "Choose one of the AI services in the list." });
    const p = providers.get(providerId);
    for (const field of ["key", "model", "baseUrl"]) if (body[field] != null && typeof body[field] !== "string") return res.status(400).json({ error: "Those details don't look right. Please check them and try again." });
    const key = (body.key || "").trim();
    const model = (body.model || "").trim();
    if (model && !providers.looksLikeModel(model)) return res.status(400).json({ error: "That model name doesn't look right. Copy it exactly as your AI service writes it, for example gpt-4o-mini." });

    let baseUrl = "";
    if (p.needsBaseUrl) {
      try { baseUrl = providers.parseBaseUrl(body.baseUrl); } catch (e) { return res.status(400).json({ error: e.message }); }
      if (!model) return res.status(400).json({ error: "Type the model name to use, exactly as your AI service writes it (for example gpt-4o-mini)." });
    }

    // no key typed: this is only allowed to change the model of the key already saved (the same AI at the same address)
    if (!key) {
      const now = await userSettings.load(req.user.id);
      const same = now.hasKey && now.provider === providerId && (!p.needsBaseUrl || now.baseUrl === baseUrl);
      if (!same) return res.status(400).json({ error: `Paste your ${p.needsBaseUrl ? "" : p.short + " "}API key first.` });
      try { await userSettings.setModel(req.user.id, model); } catch (e) { return storeProblem(res, e); }
      return send(res, await userSettings.load(req.user.id));
    }

    if (!providers.looksLikeKey(key)) return res.status(400).json({ error: `That doesn't look like an API key. Copy the whole key from your ${p.needsBaseUrl ? "AI service" : p.short + " account"} and paste it here, with no spaces.` });
    const other = providers.otherProviderFor(key, providerId);
    if (other) return res.status(400).json({ error: `That looks like a ${other.short} key, not a ${p.short} key. Choose "${other.name}" in the list, or paste the right key.` });

    const verdict = await checkKey(providerId, baseUrl, key);
    if (verdict === "rejected") return res.status(400).json({ error: `${providers.Who(p)} didn't accept that key. Check that you copied all of it and that it hasn't been deleted.` });
    if (verdict === "unavailable") return res.status(503).json({ error: p.needsBaseUrl ? "I couldn't reach that address to check your key. Check the address and try again." : `I couldn't check that key with ${p.short} right now. Please try again in a moment.` });
    try { await userSettings.setKey(req.user.id, { provider: providerId, key, model, baseUrl }); } catch (e) { return storeProblem(res, e); }
    send(res, await userSettings.load(req.user.id));
  }

  async function removeKey(req, res) {
    try { await userSettings.clearKey(req.user.id); } catch (e) { return storeProblem(res, e); }
    send(res, await userSettings.load(req.user.id));
  }

  app.post("/settings/key", needUser, L.settings, (req, res) => saveKey(req, res));
  app.delete("/settings/key", needUser, L.settings, removeKey);
  app.post("/settings/groq-key", needUser, L.settings, (req, res) => saveKey(req, res, "groq"));
  app.delete("/settings/groq-key", needUser, L.settings, removeKey);
};
