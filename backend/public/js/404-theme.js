// Runs in the <head> of 404.html, before the page is drawn: uses the theme the visitor saved in the app
// ("theme" in localStorage, set by the theme button), else their system setting. The site marks light mode
// with a "light" class (style.css), so that is what gets set here.
(function () {
  var light = false;
  try {
    var stored = localStorage.getItem("theme");
    if (stored === "light" || stored === "dark") light = stored === "light";
    else if (window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches) light = true;
  } catch (e) { /* storage blocked: fall back to dark */ }
  if (light) document.documentElement.classList.add("light");
})();
