// Cookie popup. The answer ("all" or "essential") is kept in localStorage.
// Before loading any optional tool in future, check: window.cookieConsent() === "all"
(function () {
  "use strict";
  var KEY = "agent1102_cookie_consent";
  var memory = null; // used when storage is blocked
  window.cookieConsent = function () {
    try { return localStorage.getItem(KEY) || memory; } catch (e) { return memory; }
  };
  function save(value) {
    memory = value;
    try { localStorage.setItem(KEY, value); } catch (e) { /* storage blocked */ }
  }
  function show() {
    if (document.getElementById("cookie-banner")) return;
    var box = document.createElement("aside");
    box.id = "cookie-banner";
    box.setAttribute("aria-label", "Cookie choice");
    box.innerHTML = '<p>We use browser storage to keep you signed in and remember your settings. <a href="/cookies">Cookie details</a></p>' +
      '<button type="button" data-choice="all">Accept all</button><button type="button" data-choice="essential">Essential only</button>';
    box.addEventListener("click", function (e) {
      var choice = e.target.getAttribute("data-choice");
      if (choice) { save(choice); box.remove(); }
    });
    document.body.appendChild(box);
  }
  if (!window.cookieConsent()) show();
  document.addEventListener("click", function (e) {
    if (e.target.closest("[data-consent-reset]")) show();
  });
})();
