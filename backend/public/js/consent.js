// Cookie popup. The answer ("all" or "essential") is kept in localStorage and, when signed in, on the account.
// Before loading any optional tool in future, check: window.cookieConsent() === "all"
(function () {
  "use strict";
  var KEY = "agent1102_cookie_consent";
  var OWNER = "agent1102_cookie_owner"; // whose answer this browser is holding
  var memory = null; // used when storage is blocked
  function read(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }
  function write(key, value) {
    try {
      if (value) localStorage.setItem(key, value); else localStorage.removeItem(key);
    } catch (e) { /* storage blocked */ }
  }
  window.cookieConsent = function () { return read(KEY) || memory; };
  function userId(token) {
    try { return JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).sub || null; } catch (e) { return null; }
  }
  function remember(choice, id) {
    memory = choice;
    write(KEY, choice);
    write(OWNER, id);
  }
  function hide() {
    var box = document.getElementById("cookie-banner");
    if (box) box.remove();
  }
  // GET the account's answer, or POST a new one
  function account(token, choice) {
    return fetch("/settings/cookies", {
      method: choice ? "POST" : "GET",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: choice ? JSON.stringify({ choice: choice }) : undefined
    }).then(function (res) {
      if (!res.ok) throw new Error(res.status);
      return res.json();
    });
  }
  function save(choice) {
    var token = read("agent1102_token");
    remember(choice, token && userId(token));
    if (token) account(token, choice).catch(function () { /* stays in this browser */ });
  }
  function sync() {
    var token = read("agent1102_token");
    if (!token) {
      if (!window.cookieConsent()) show();
      return;
    }
    var id = userId(token);
    account(token).then(function (saved) {
      if (saved.choice) {
        remember(saved.choice, id);
        hide();
        return null;
      }
      var local = window.cookieConsent();
      var owner = read(OWNER);
      // an answer given while signed out moves to the account; someone else's answer does not
      if (local && (!owner || owner === id)) {
        remember(local, id);
        hide();
        return account(token, local);
      }
      show();
      return null;
    }).catch(function () {
      if (!window.cookieConsent()) show();
    });
  }
  window.agent1102Consent = { sync: sync };
  function show() {
    if (document.getElementById("cookie-banner")) return;
    var box = document.createElement("aside");
    box.id = "cookie-banner";
    box.tabIndex = -1; // so a click on the card keeps it highlighted
    box.setAttribute("aria-label", "Cookie choice");
    box.innerHTML = '<p>We use browser storage to keep you signed in and remember your settings. <a href="/cookies">Cookie details</a></p>' +
      '<button type="button" data-choice="all">Accept all</button><button type="button" data-choice="essential">Essential only</button>';
    box.addEventListener("click", function (e) {
      var choice = e.target.getAttribute("data-choice");
      if (choice) { save(choice); box.remove(); }
    });
    document.body.appendChild(box);
  }
  sync();
  document.addEventListener("click", function (e) {
    if (e.target.closest("[data-consent-reset]")) show();
  });
  // the glow that follows the cursor or finger inside the cards (styled in consent.css)
  function glow(e) {
    var card = e.target.closest && e.target.closest("#cookie-banner, .legal-card");
    if (!card) return;
    var rect = card.getBoundingClientRect();
    card.style.setProperty("--mx", (e.clientX - rect.left) + "px");
    card.style.setProperty("--my", (e.clientY - rect.top) + "px");
  }
  document.addEventListener("pointermove", glow, { passive: true });
  document.addEventListener("pointerdown", glow, { passive: true });
})();
