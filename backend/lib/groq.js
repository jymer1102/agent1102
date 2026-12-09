// ============================================================
//  The AI client: normal calls AND streaming, for whichever AI is answering this request.
//  (The file is still called groq.js because it started as the Groq helper. It now talks to any OpenAI-style chat endpoint:
//  the shared Groq key by default, or the AI the person chose in Settings -> AI. lib/providers.js holds what differs.)
//  GROQ_API_URL can be set to point the shared Groq key at a different OpenAI-compatible endpoint (also used by the tests).
// ============================================================
"use strict";

const { AsyncLocalStorage } = require("async_hooks");
const providers = require("./providers");
const { safeFetch } = require("./ssrf");
const { TEXT_MODEL, VISION_MODEL } = require("./models");

// A person can add their own key (Settings -> AI) for Groq, OpenAI, Claude, Gemini or another AI. The server resolves it ONCE per
// request and runs the request inside runWithConfig(); every AI call made while handling it (the answer, the title, the
// drawing, memory...) then picks it up from here, so no function has to pass a key around. With nothing set, the shared
// GROQ_API_KEY is used as before.
const keyContext = new AsyncLocalStorage();
const runWithConfig = (cfg, next) => keyContext.run({ apiKey: cfg.key, provider: providers.isProvider(cfg.provider) ? cfg.provider : "groq", model: cfg.model || "", baseUrl: cfg.baseUrl || "", own: true }, next);
const runWithKey = (apiKey, next) => runWithConfig({ provider: "groq", key: apiKey }, next); // (a Groq key, as before)
const usingOwnKey = () => !!(keyContext.getStore() && keyContext.getStore().own);
const active = () => keyContext.getStore() || { provider: "groq", model: "", baseUrl: "" };
const activeProvider = () => providers.get(active().provider);
const currentKey = () => (keyContext.getStore() && keyContext.getStore().apiKey) || process.env.GROQ_API_KEY;
const headers = () => providers.authHeaders(active().provider, currentKey());
const url = () => providers.chatUrl(active().provider, active().baseUrl);
// "Other" addresses are typed by a person, so every connection to one goes through the guarded fetch (never to a private address)
const doFetch = (target, init) => (active().provider === "custom" ? safeFetch(target, init) : fetch(target, init));

// "1m23.4s" / "7.66s" / "850ms" / "60" -> whole seconds (the old code read "1m23s" as 1)
function parseResetSeconds(v) {
  const s = String(v == null ? "" : v).trim();
  if (!s) return 60;
  let total = 0, matched = false;
  for (const m of s.matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)) {
    matched = true;
    const n = parseFloat(m[1]);
    total += m[2] === "h" ? n * 3600 : m[2] === "m" ? n * 60 : m[2] === "ms" ? n / 1000 : n;
  }
  if (!matched) { const n = parseFloat(s); total = Number.isFinite(n) ? n : 60; }
  return Math.max(1, Math.ceil(total));
}

const AI_PROBLEM = "The AI service had a problem. Please try again in a moment.";
const AI_NO_REPLY = "The AI didn't send a reply. Please try again.";

function rateLimitText(resetSeconds) {
  const mins = Math.floor(resetSeconds / 60), secs = resetSeconds % 60;
  const t = mins > 0 ? `${mins} minute${mins !== 1 ? "s" : ""}` : `${secs} second${secs !== 1 ? "s" : ""}`;
  // their own key: their own limits, so say whose. The shared key: point at the fix (any provider's key will do).
  if (usingOwnKey()) { const p = activeProvider(); return `Your ${p.id === "custom" ? "" : p.short + " "}key has reached its usage limit for now. Please try again in ${t}, or check your limits with ${providers.who(p)}.`; }
  return `I've hit my usage limit for now. Please try again in ${t}. To get your own usage limits, add an API key in Settings, under AI.`;
}
const keyRejectedText = name => `${name} didn't accept your API key. Open Settings, go to AI, and update it, or remove it to use the shared key.`;
const KEY_REJECTED = keyRejectedText("Groq");

// Turns a failed AI reply into { status, message } for the client
function describeError(data, response) {
  const err = data && data.error;
  const status = response && response.status;
  const code = String((err && (err.code || err.type)) || "").toLowerCase();
  const text = String((err && err.message) || (data && typeof data.message === "string" ? data.message : "") || "");
  const own = usingOwnKey(), p = activeProvider(), st = active();
  // the person's own key was refused (typo, deleted, revoked). 400, not 401: the app treats a 401 as "your login expired".
  if (own && (status === 401 || status === 403 || /invalid_api_key|invalid_authentication|authentication_error|unauthorized/.test(code))) {
    return { status: 400, message: keyRejectedText(providers.Who(p)) };
  }
  // out of credit (their own account's money, not a short wait)
  if (own && (code === "insufficient_quota" || /exceeded your current quota|credit balance|insufficient (funds|credit|balance)|out of credit|billing/i.test(text))) {
    return { status: 429, message: `Your ${p.id === "custom" ? "AI service" : p.short} account is out of credit or has reached its spending limit. Please check your billing with ${providers.who(p)}.` };
  }
  if (status === 429 || code === "rate_limit_exceeded" || code === "rate_limit_error") {
    const h = name => (response && response.headers && response.headers.get(name)) || null;
    return { status: 429, message: rateLimitText(parseResetSeconds(h("x-ratelimit-reset-tokens") || h("x-ratelimit-reset-requests") || h("retry-after"))) };
  }
  // a model name the provider doesn't have (they may have typed it, or a preset's default may have been retired)
  const modelWords = code === "model_not_found" || /model[^.]{0,60}(not found|does not exist|not supported|unavailable|decommissioned)|no such model|unknown model/i.test(text);
  if (own && (modelWords || (status === 404 && st.provider !== "custom"))) {
    const shown = st.model || (p.id === "groq" ? TEXT_MODEL : p.textModel) || "";
    return { status: 400, message: `${providers.Who(p)} doesn't have ${shown ? `the model "${shown}"` : "that model"}. Open Settings, go to AI, and choose a different model name.` };
  }
  if (own && st.provider === "custom" && ((status >= 300 && status < 400) || status === 404 || status === 405)) {
    return { status: 400, message: "I couldn't reach the chat address of your AI service. Open Settings, go to AI, and check the address." };
  }
  // the AI service's own wording is for the server log, not for the person chatting
  console.error(`${p.short} error:`, JSON.stringify(err || data));
  return { status: 500, message: err && err.message ? AI_PROBLEM : AI_NO_REPLY };
}

class GroqError extends Error {
  constructor(info) { super(info.message); this.status = info.status; this.rate = info.status === 429; this.ai = true; } // (ai: the message is written for the person, so a route may show it as it is)
}

// The request as it will really go out: the right address, sign-in headers and model for whoever is answering. Used by every caller
// (complete and stream below, and the study routes), so nobody has to know which AI it is. Throws a GroqError if that AI can't
// do the job (a picture sent to an AI that can't see pictures).
function prepare(body) {
  const st = keyContext.getStore();
  let out = body;
  if (st && st.own) {
    try { out = providers.adaptBody(body, { provider: st.provider, model: st.model }, { textModel: TEXT_MODEL, visionModel: VISION_MODEL }); }
    catch (e) { if (e && e.noVision) throw new GroqError({ status: 400, message: e.message }); throw e; }
  }
  return { url: url(), headers: headers(), body: JSON.stringify(out) };
}
// Sends one prepared request and returns the raw response
async function post(body, signal, extra) {
  const req = prepare(extra ? { ...body, ...extra } : body);
  return doFetch(req.url, { method: "POST", headers: req.headers, body: req.body, signal });
}

// One normal (non-streaming) call -> the reply text
async function complete(body, signal) {
  const response = await post(body, signal);
  let data = null;
  try { data = await response.json(); } catch (_) {}
  if (!data || !data.choices || !data.choices[0]) throw new GroqError(describeError(data, response));
  return String(data.choices[0].message.content || "");
}

// Streaming call: onDelta(text) fires for every piece of the answer as it arrives (reasoning text is never
// forwarded). Resolves with the full text. Throws GroqError if the AI refuses before sending anything.
async function stream(body, onDelta, signal) {
  const response = await post(body, signal, { stream: true });
  if (!response.ok || !response.body) {
    let data = null;
    try { data = await response.json(); } catch (_) {}
    throw new GroqError(describeError(data, response));
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buf = "", full = "";
  const handleLine = line => {
    line = line.trim();
    if (!line.startsWith("data:")) return;
    const payload = line.slice(5).trim();
    if (!payload || payload === "[DONE]") return;
    let evt; try { evt = JSON.parse(payload); } catch (_) { return; }
    if (evt.error) throw new GroqError(describeError(evt, null));
    const piece = evt.choices && evt.choices[0] && evt.choices[0].delta && evt.choices[0].delta.content;
    if (piece) { full += piece; if (onDelta) onDelta(piece); }
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf("\n")) !== -1) { handleLine(buf.slice(0, nl)); buf = buf.slice(nl + 1); }
  }
  if (buf) handleLine(buf);
  if (!full.trim()) throw new GroqError({ status: 500, message: AI_NO_REPLY });
  return full;
}

module.exports = { complete, stream, post, prepare, GroqError, parseResetSeconds, rateLimitText, describeError, AI_PROBLEM, AI_NO_REPLY, runWithKey, runWithConfig, usingOwnKey, authHeaders: headers, url, KEY_REJECTED, keyRejectedText };
