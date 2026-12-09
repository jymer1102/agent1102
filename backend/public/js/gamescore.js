// Sends a game's score to the player's agent1102 account. Used by the Pac-Man and T-Rex pages, which open in their own tab.
//
//   agent1102Scores.submit("pacman", 1234)                     (also "trex")
//   agent1102Scores.submit("pacman", 1234, { keepalive: true })   for when the page is being closed
//
// Why this is not just one fetch():
//   - The sign-in token only lasts about an hour, and a game page never refreshed it, so a score finished after the token ran out was
//     refused with a 401 and silently lost. Here an expired token is swapped for a fresh one (with the saved refresh token) and the
//     score is sent again.
//   - A score that could not be sent (offline, server busy) is remembered in this browser and sent the next time any game page opens
//     (or the connection comes back), but only for the same person who earned it.
//   - It talks to the page's own server (a relative address), so it works from whichever address the site is opened on.
// The server only ever RAISES a saved high score, so sending the same or a lower score again is harmless.
(function () {
  "use strict";

  const TOKEN = "agent1102_token", REFRESH = "agent1102_refresh_token", PENDING = "agent1102_pending_scores";
  const ROUTE = { pacman: "/pacman-score", trex: "/trex-score" };
  const safe = fn => { try { return fn(); } catch (_) { return undefined; } }; // storage can be blocked (private mode, settings)

  function payload(token) {
    try { return JSON.parse(atob(String(token).split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))); } catch (_) { return null; }
  }
  const secondsLeft = token => { const p = payload(token); return p && p.exp ? p.exp - Math.floor(Date.now() / 1000) : 0; };
  const whoIs = token => { const p = payload(token); return (p && p.sub) || ""; };

  const post = (game, score, token, keepalive) => fetch(ROUTE[game], {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ score, token }), keepalive: !!keepalive,
  });

  // ---- a fresh sign-in token ----
  let refreshing = null;
  function freshToken(oldToken) {
    // another tab (the chat page) may have refreshed it already: use that one
    const current = safe(() => localStorage.getItem(TOKEN));
    if (current && current !== oldToken && secondsLeft(current) > 30) return Promise.resolve(current);
    const refresh = safe(() => localStorage.getItem(REFRESH));
    if (!refresh) return Promise.resolve(null);
    if (!refreshing) {
      refreshing = fetch("/auth/refresh", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ refresh_token: refresh }) })
        .then(r => (r.ok ? r.json() : null))
        .then(d => {
          const s = d && d.session;
          if (!s || !s.access_token) return null;
          safe(() => { localStorage.setItem(TOKEN, s.access_token); if (s.refresh_token) localStorage.setItem(REFRESH, s.refresh_token); });
          return s.access_token;
        })
        .catch(() => null)
        .finally(() => { refreshing = null; });
    }
    return refreshing;
  }

  // ---- scores that could not be sent yet: { pacman: { score, sub }, trex: { score, sub } } ----
  const readPending = () => { const v = safe(() => JSON.parse(localStorage.getItem(PENDING) || "{}")); return v && typeof v === "object" ? v : {}; };
  function remember(game, score, sub) {
    const all = readPending();
    if (all[game] && all[game].sub === sub && all[game].score >= score) return;
    all[game] = { score, sub };
    safe(() => localStorage.setItem(PENDING, JSON.stringify(all)));
  }
  function forget(game, score, sub) {
    const all = readPending();
    if (!all[game] || all[game].sub !== sub || all[game].score > score) return;
    delete all[game];
    safe(() => localStorage.setItem(PENDING, JSON.stringify(all)));
  }

  const sent = {}; // the highest score already sent (or on its way) for each game, in this page

  // true = the server has it (or does not need it); false = not sent
  async function submit(game, score, opts) {
    if (!ROUTE[game]) return false;
    score = Math.round(Number(score));
    if (!(score > 0)) return false;
    if (sent[game] >= score) return true;
    let token = safe(() => localStorage.getItem(TOKEN));
    if (!token) return false; // not signed in: there is no account to save it to
    const sub = whoIs(token), before = sent[game] || 0, keepalive = !!(opts && opts.keepalive);
    sent[game] = score;
    try {
      if (secondsLeft(token) < 60) token = (await freshToken(token)) || token; // about to run out (or already has): get a new one first
      let res = await post(game, score, token, keepalive);
      if (res.status === 401) { // the server did not accept the token: try once more with a fresh one
        const fresh = await freshToken(token);
        if (fresh) res = await post(game, score, fresh, keepalive);
      }
      if (res.ok) { forget(game, score, sub); return true; }
      // 400 / 403: the server looked at it and said no (a banned account, a score that is not valid): sending it again will not help
      if (res.status >= 400 && res.status < 500 && res.status !== 401 && res.status !== 429) { console.warn(`agent1102 score not saved (server said ${res.status}).`); return false; }
      throw new Error(`server said ${res.status}`);
    } catch (err) {
      sent[game] = before;
      remember(game, score, sub);
      console.warn("agent1102 score not saved yet, it will be tried again:", err && err.message ? err.message : err);
      return false;
    }
  }

  // sends what an earlier visit could not, for the person who is signed in now
  async function flush() {
    const token = safe(() => localStorage.getItem(TOKEN));
    if (!token) return;
    const sub = whoIs(token), all = readPending();
    for (const game of Object.keys(all)) {
      if (!ROUTE[game] || !all[game] || all[game].sub !== sub) continue;
      await submit(game, all[game].score);
    }
  }

  window.agent1102Scores = { submit, flush };
  window.addEventListener("online", () => { flush(); });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") flush(); });
  setTimeout(flush, 1500);
})();
