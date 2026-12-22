// Read-aloud voice picker (Settings > Personalization): lists this device's voices, best first.
// The choice is saved in this browser. "Best available" lets the app choose.
(() => {
  const select = document.getElementById("tts-voice");
  if (!select || !("speechSynthesis" in window)) return;
  localStorage.removeItem("agent1102_voice_old");

  function fill() {
    const voices = speechSynthesis.getVoices();
    if (!voices.length || !window.rankedVoices) return;
    while (select.options.length > 1) select.remove(1);
    for (const v of window.rankedVoices(voices)) select.add(new Option(`${v.name} (${v.lang})`, v.voiceURI));
    const saved = localStorage.getItem("agent1102_voice");
    if (saved && [...select.options].some(o => o.value === saved)) select.value = saved;
    else localStorage.removeItem("agent1102_voice"); // an old or removed choice
  }

  fill();
  speechSynthesis.addEventListener("voiceschanged", fill);
  select.addEventListener("change", () => {
    if (select.value) localStorage.setItem("agent1102_voice", select.value);
    else localStorage.removeItem("agent1102_voice");
  });
})();
