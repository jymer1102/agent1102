// ============================================================
//  The AI providers a person can bring their own API key for (Settings -> AI).
//
//  Every one of them is reached through an OpenAI-style "chat completions" endpoint (OpenAI itself, Groq, Google Gemini's and
//  Anthropic's OpenAI-compatibility layers, Mistral, DeepSeek, OpenRouter, Meta's Llama API, or any other service that speaks
//  the same format through "Other"). So the rest of the app keeps talking one language, and this file holds what differs:
//    - where each provider lives, which model names to use, and how to prove the key is real
//    - small request tweaks (OpenAI wants max_completion_tokens, reasoning-only options are dropped for models that don't know them)
//    - the address check for "Other", so nobody can aim the server at an internal address
//
//  Model names change over time. Each preset has a default for text and one for pictures; a person can type a different model
//  name in Settings, and that name is then used for everything.
// ============================================================
"use strict";

const { assertPublicUrl } = require("./ssrf");

const GROQ_DEFAULT_URL = "https://api.groq.com/openai/v1/chat/completions";

// id -> everything the server and the page need to know. `base` has no /chat/completions on the end.
//   short       how the name reads inside a sentence ("Your OpenAI key ...")
//   textModel / visionModel   used when the person hasn't typed a model of their own
//   vision      false = this provider's models can't read pictures
//   noJsonMode  the provider ignores or refuses response_format: json_object (the app also reads JSON out of plain text)
//   checkPath   a cheap, free request that tells us whether a key works
//   guess       key prefixes that clearly belong to this provider (used only to say "that looks like a Claude key")
const PROVIDERS = {
  groq: {
    id: "groq", name: "Groq", short: "Groq", suggested: true, free: true,
    base: "https://api.groq.com/openai/v1", textModel: "openai/gpt-oss-120b", visionModel: "qwen/qwen3.8-27b", vision: true,
    keyPlaceholder: "gsk_...", keyUrl: "https://console.groq.com/keys", guess: ["gsk_"],
    note: "Free and fast. This is the one I suggest.",
  },
  openai: {
    id: "openai", name: "OpenAI (ChatGPT)", short: "OpenAI",
    base: "https://api.openai.com/v1", textModel: "gpt-4o-mini", visionModel: "gpt-4o-mini", vision: true,
    keyPlaceholder: "sk-...", keyUrl: "https://platform.openai.com/api-keys", guess: [],
    note: "Paid: OpenAI charges for what you use.",
  },
  anthropic: {
    id: "anthropic", name: "Claude (Anthropic)", short: "Claude",
    base: "https://api.anthropic.com/v1", textModel: "claude-sonnet-5-5", visionModel: "claude-sonnet-5-5", vision: true, noJsonMode: true,
    keyPlaceholder: "sk-ant-...", keyUrl: "https://console.anthropic.com/settings/keys", guess: ["sk-ant-"],
    note: "Paid: Anthropic charges for what you use.",
  },
  gemini: {
    id: "gemini", name: "Google Gemini", short: "Gemini",
    base: "https://generativelanguage.googleapis.com/v1beta/openai", textModel: "gemini-flash-latest", visionModel: "gemini-flash-latest", vision: true,
    keyPlaceholder: "AIza...", keyUrl: "https://aistudio.google.com/apikey", guess: ["AIza"],
    note: "Google offers a free tier for personal use.",
  },
  mistral: {
    id: "mistral", name: "Mistral", short: "Mistral",
    base: "https://api.mistral.ai/v1", textModel: "mistral-small-latest", visionModel: "mistral-small-latest", vision: true,
    keyPlaceholder: "Paste your Mistral key", keyUrl: "https://console.mistral.ai/api-keys", guess: [],
    note: "Has a free tier with lower limits.",
  },
  deepseek: {
    id: "deepseek", name: "DeepSeek", short: "DeepSeek",
    base: "https://api.deepseek.com/v1", textModel: "deepseek-chat", visionModel: "deepseek-chat", vision: false,
    keyPlaceholder: "sk-...", keyUrl: "https://platform.deepseek.com/api_keys", guess: [],
    note: "Cheap, but it can't read pictures.",
  },
  openrouter: {
    id: "openrouter", name: "OpenRouter (many models, one key)", short: "OpenRouter",
    base: "https://openrouter.ai/api/v1", textModel: "openrouter/auto", visionModel: "openrouter/auto", vision: true,
    checkPath: "/auth/key", keyPlaceholder: "sk-or-...", keyUrl: "https://openrouter.ai/keys", guess: ["sk-or-"],
    note: "One key that reaches models from many companies.",
  },
  meta: {
    id: "meta", name: "Meta (Llama API)", short: "Meta",
    base: "https://api.llama.com/compat/v1", textModel: "Llama-4-Maverick-17B-128E-Instruct-FP8", visionModel: "Llama-4-Maverick-17B-128E-Instruct-FP8", vision: true,
    keyPlaceholder: "Paste your Llama API key", keyUrl: "https://llama.developer.meta.com/", guess: [],
    note: "Meta's own Llama models.",
  },
  custom: {
    id: "custom", name: "Other (any OpenAI-compatible AI)", short: "AI service", needsBaseUrl: true,
    base: "", textModel: "", visionModel: "", vision: true,
    keyPlaceholder: "Paste your API key", keyUrl: "", guess: [],
    note: "Any service that works like OpenAI's API: type its address and a model name.",
  },
};
const ORDER = ["groq", "openai", "anthropic", "gemini", "mistral", "deepseek", "openrouter", "meta", "custom"];

// How a provider is named inside a sentence. "Other" has no name of its own, so it reads "your AI service".
const who = p => (p.id === "custom" ? "your AI service" : p.short);
const Who = p => { const w = who(p); return w[0].toUpperCase() + w.slice(1); }; // (at the start of a sentence)
const isProvider = id => typeof id === "string" && Object.prototype.hasOwnProperty.call(PROVIDERS, id);
const get = id => (isProvider(id) ? PROVIDERS[id] : PROVIDERS.groq);

// What the page is told about each provider (nothing secret; the page builds its drop-down and help text from this)
const catalog = () => ORDER.map(id => {
  const p = PROVIDERS[id];
  return { id, name: p.name, short: p.short, suggested: !!p.suggested, free: !!p.free, vision: p.vision !== false, needsBaseUrl: !!p.needsBaseUrl, keyPlaceholder: p.keyPlaceholder, keyUrl: p.keyUrl, defaultModel: p.textModel, note: p.note };
});

// ---------- keys and model names ----------
// Key formats change, so nothing here insists on a particular prefix: the provider itself is asked whether the key works
// (see the check in routes/settings.js). This only refuses things that can't be a key, and notices a key pasted under the wrong provider.
const KEY_SHAPE = /^[\x21-\x7e]{16,400}$/; // visible characters only: no spaces, no line breaks
const looksLikeKey = key => typeof key === "string" && KEY_SHAPE.test(key);
function otherProviderFor(key, chosenId) {
  for (const id of ORDER) {
    if (id === chosenId) continue;
    if (PROVIDERS[id].guess.some(prefix => key.startsWith(prefix))) return PROVIDERS[id];
  }
  return null;
}
const MODEL_SHAPE = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,99}$/;
const looksLikeModel = m => typeof m === "string" && MODEL_SHAPE.test(m);

// ---------- where to send things ----------
// For tests only: AI_TEST_BASE_URL points every preset except Groq at one fake server, as <that>/<provider id>.
const presetBase = p => (process.env.AI_TEST_BASE_URL ? `${process.env.AI_TEST_BASE_URL.replace(/\/+$/, "")}/${p.id}` : p.base);
const baseFor = (providerId, baseUrl) => {
  const p = get(providerId);
  if (p.id === "groq") return (process.env.GROQ_API_URL || GROQ_DEFAULT_URL).replace(/\/chat\/completions\/?$/, "");
  if (p.needsBaseUrl) return String(baseUrl || "").replace(/\/+$/, "");
  return presetBase(p).replace(/\/+$/, "");
};
// (GROQ_API_URL, when set, is the whole chat address and is used exactly as written, as it always was)
const chatUrl = (providerId, baseUrl) => (get(providerId).id === "groq" && process.env.GROQ_API_URL
  ? process.env.GROQ_API_URL : baseFor(providerId, baseUrl) + "/chat/completions");
const checkUrl = (providerId, baseUrl) => baseFor(providerId, baseUrl) + (get(providerId).checkPath || "/models");

// The address typed for "Other": https only, a real public host, nothing hidden in it. Returns the clean address or throws an Error
// whose message is written for the person. (The connection itself is checked again every time it is made: see lib/ssrf.js.)
function parseBaseUrl(text) {
  const raw = String(text == null ? "" : text).trim();
  const fail = message => { throw new Error(message); };
  if (!raw) fail("Type the address of the AI service, for example https://api.example.com/v1.");
  if (raw.length > 200) fail("That address is too long.");
  let u;
  try { u = new URL(raw); } catch (_) { fail("That doesn't look like a web address. It should start with https://."); }
  if (u.protocol !== "https:") fail("The address must start with https:// so your key is sent safely.");
  if (u.username || u.password) fail("Leave the username and password out of the address. Your key goes in the key box.");
  if (u.search || u.hash) fail("Leave anything after a ? or # out of the address.");
  const host = u.hostname.toLowerCase();
  if (host === "localhost" || /\.(localhost|local|internal|lan|home|corp)$/.test(host) || !/[.:]/.test(host.replace(/^\[|\]$/g, ""))) fail("That address points inside a private network, which I can't reach. Use the AI service's public address.");
  try { assertPublicUrl(u); } catch (_) { fail("That address points inside a private network, which I can't reach. Use the AI service's public address."); }
  return (u.origin + u.pathname).replace(/\/+$/, "").replace(/\/chat\/completions$/i, "");
}

// ---------- request tweaks ----------
const REASONING_MODEL = /gpt-oss|^o\d|^gpt-5/i; // the models that take reasoning_effort (and, at OpenAI, refuse a custom temperature)
const bodyHasImage = body => Array.isArray(body && body.messages) && body.messages.some(m => Array.isArray(m && m.content) && m.content.some(c => c && c.type === "image_url"));

// The app writes every request with Groq's model names. For someone's own key, swap in the right model, then smooth over what
// the provider is picky about. `cfg` is { provider, model } (the person's own setting); `app` is { textModel, visionModel } (the app's).
// Returns a new body; throws an Error (message for the person) if the provider can't do what the request needs.
function adaptBody(body, cfg, app) {
  const p = get(cfg && cfg.provider);
  const out = { ...body };
  const custom = cfg && typeof cfg.model === "string" && cfg.model ? cfg.model : "";
  if (custom) out.model = custom;
  else if (p.id !== "groq") out.model = body.model === app.visionModel ? p.visionModel : p.textModel;
  if (p.vision === false && !custom && bodyHasImage(body)) {
    const e = new Error(`${Who(p)} can't look at pictures. Remove the picture, or choose a different AI in Settings, under AI.`);
    e.noVision = true;
    throw e;
  }
  if (p.id === "openai") {
    if (out.max_tokens != null) { out.max_completion_tokens = out.max_tokens; delete out.max_tokens; }
    if (/^(o\d|gpt-5)/i.test(String(out.model))) delete out.temperature; // those models only run at their default
  }
  if (out.reasoning_effort && !REASONING_MODEL.test(String(out.model))) delete out.reasoning_effort;
  if (p.noJsonMode) delete out.response_format;
  return out;
}

// the sign-in headers each provider wants (Anthropic's compatibility layer also takes its own style, so both are sent)
function authHeaders(providerId, key) {
  const h = { "Content-Type": "application/json", "Authorization": `Bearer ${key}` };
  if (get(providerId).id === "anthropic") { h["x-api-key"] = key; h["anthropic-version"] = "2023-06-01"; }
  return h;
}

module.exports = { who, Who, PROVIDERS, ORDER, GROQ_DEFAULT_URL, isProvider, get, catalog, looksLikeKey, otherProviderFor, looksLikeModel, baseFor, chatUrl, checkUrl, parseBaseUrl, adaptBody, authHeaders, bodyHasImage };
