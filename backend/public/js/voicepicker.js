// Read-aloud voice picker (Settings > Personalization). The choice is saved in this browser.
(() => {
  const select = document.getElementById("tts-voice");
  const tab = document.getElementById("tab-personalization");
  if (!select || !tab) return;
  let loaded = false;

  async function load() {
    if (loaded || !userToken) return;
    loaded = true;
    try {
      const res = await fetch(`${BACKEND_URL}/tts/voices`, { headers: { "Authorization": `Bearer ${userToken}` } });
      const { voices } = await res.json();
      for (const v of voices) select.add(new Option(v.name, v.id));
      const saved = localStorage.getItem("agent1102_voice");
      if (voices.some(v => v.id === saved)) select.value = saved;
      else localStorage.removeItem("agent1102_voice"); // that voice is gone from the account
      if (!voices.length) loaded = false;
    } catch (_) {
      loaded = false; // try again next time the tab is opened
    }
  }

  tab.addEventListener("click", load);
  // Settings can reopen straight onto this page, without a click on its tab.
  select.addEventListener("pointerdown", load);
  select.addEventListener("focus", load);
  select.addEventListener("change", () => {
    if (select.value) localStorage.setItem("agent1102_voice", select.value);
    else localStorage.removeItem("agent1102_voice");
  });
})();
