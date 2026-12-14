// Easter eggs: the two games (T-Rex and Pac-Man) and the Zombified site. Typing their secret word the first time unlocks a header button for good.
  // (The chat background lives in Settings -> Personalization: see chatbackground.js.)
  // older versions kept the old background egg's switches in this browser: they are not used any more
  localStorage.removeItem("agent1102_easter"); localStorage.removeItem("agent1102_easter_unlocked");

  // Easter egg — dino game
  let dinoUnlocked = localStorage.getItem("agent1102_dino") === "true";
  const dinoBtn = document.createElement("button");
  dinoBtn.className = "icon-btn"; dinoBtn.title = "Play Dino Game"; dinoBtn.innerHTML = '<img class="game-icon dino" src="images/dino.png" alt="Dino game">'; dinoBtn.style.display = dinoUnlocked ? "flex" : "none";
  headerBtns.prepend(dinoBtn);
  function toggleDino() { window.open("/trex", "_blank"); }
  dinoBtn.addEventListener("click", toggleDino);

  // Easter egg — PAC-MAN GAME (NEW)
  let pacmanUnlocked = localStorage.getItem("agent1102_pacman") === "true";
  const pacmanBtn = document.createElement("button");
  pacmanBtn.className = "icon-btn"; pacmanBtn.title = "Play Pac-Man Game"; pacmanBtn.innerHTML = '<img class="game-icon pacman" src="images/pacman.png" alt="Pac-Man game">'; pacmanBtn.style.display = pacmanUnlocked ? "flex" : "none";
  headerBtns.prepend(pacmanBtn);
  function togglePacman() { window.open("/pacman", "_blank"); }
  pacmanBtn.addEventListener("click", togglePacman);

  // Easter egg: zombified.jymer1102.com (added last, so it sits left of the two games)
  let zombifiedUnlocked = localStorage.getItem("agent1102_zombified") === "true";
  const zombifiedBtn = document.createElement("button");
  zombifiedBtn.className = "icon-btn"; zombifiedBtn.title = "Visit Zombified"; zombifiedBtn.innerHTML = '<img class="game-icon zombified" src="images/zombified_logo.png" alt="Zombified">'; zombifiedBtn.style.display = zombifiedUnlocked ? "flex" : "none";
  headerBtns.prepend(zombifiedBtn);
  zombifiedBtn.addEventListener("click", () => window.open("https://zombified.jymer1102.com/", "_blank", "noopener"));

  // --- Saving progress ---
  // localStorage is just a cache so buttons appear instantly on load. The real copy lives on the account
  // (GET/POST /easter-eggs in server.js), so unlocks follow you to any device or browser.
  const EGG_STORAGE_KEYS = ["agent1102_dino", "agent1102_pacman", "agent1102_zombified"];

  function eggsSnapshot() {
    return { dino: dinoUnlocked, pacman: pacmanUnlocked, zombified: zombifiedUnlocked };
  }

  function saveEggsLocal() {
    localStorage.setItem("agent1102_dino", dinoUnlocked);
    localStorage.setItem("agent1102_pacman", pacmanUnlocked);
    localStorage.setItem("agent1102_zombified", zombifiedUnlocked);
  }

  function applyEggUI() {
    dinoBtn.style.display = dinoUnlocked ? "flex" : "none";
    pacmanBtn.style.display = pacmanUnlocked ? "flex" : "none";
    zombifiedBtn.style.display = zombifiedUnlocked ? "flex" : "none";
  }

  // Send the current state to the account. The server only ever adds unlocks, never removes them.
  async function pushEggs() {
    if (!userToken) return;
    try {
      await fetch(`${BACKEND_URL}/easter-eggs`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${userToken}` },
        body: JSON.stringify({ eggs: eggsSnapshot() }),
      });
    } catch { /* offline: the local copy is kept and gets uploaded the next time the app loads */ }
  }

  // Called after sign-in / page load: merge what the account has with what this browser has.
  async function loadEasterEggs() {
    if (!userToken) return;
    try {
      const res = await fetch(`${BACKEND_URL}/easter-eggs`, { headers: { "Authorization": `Bearer ${userToken}` } });
      if (!res.ok) return; // keep whatever is cached
      const saved = (await res.json()).eggs || {};
      // anything found on this browser before progress was saved to accounts gets uploaded once
      const needsUpload = (dinoUnlocked && !saved.dino) || (pacmanUnlocked && !saved.pacman) || (zombifiedUnlocked && !saved.zombified);
      dinoUnlocked   = dinoUnlocked   || !!saved.dino;
      pacmanUnlocked = pacmanUnlocked || !!saved.pacman;
      zombifiedUnlocked = zombifiedUnlocked || !!saved.zombified;
      saveEggsLocal();
      applyEggUI();
      if (needsUpload) pushEggs();
    } catch { /* network error: keep whatever is cached */ }
  }

  // On sign-out: progress belongs to the account, so clear it from this browser (it comes back at the next sign-in)
  function resetEasterEggs() {
    EGG_STORAGE_KEYS.forEach(k => localStorage.removeItem(k));
    dinoUnlocked = false; pacmanUnlocked = false; zombifiedUnlocked = false;
    applyEggUI();
  }

  // Input easter egg detection
 input.addEventListener("input", () => {
  const val = input.value.trim().toLowerCase();

  // Typing a secret word only matters the FIRST time: it unlocks the button.
  // After that the word is left alone (it can be sent as a normal message) and
  // only the header buttons are used.
  if ((val === "dinosaur" || val === "trex" || val === "t-rex") && !dinoUnlocked) { 
    input.value = ""; 
    dinoUnlocked = true; 
    localStorage.setItem("agent1102_dino","true"); 
    dinoBtn.style.display = "flex"; 
    pushEggs(); 
    showToast("Dino game unlocked! Click the T-Rex button anytime to play!"); 
  }

  if ((val === "pac-man" || val === "pacman") && !pacmanUnlocked) { 
    input.value = ""; 
    pacmanUnlocked = true; 
    localStorage.setItem("agent1102_pacman","true"); 
    pacmanBtn.style.display = "flex"; 
    pushEggs(); 
    showToast("Pac-Man game unlocked! Click the Pac-Man button anytime to play!"); 
  }

  if (val === "zombified" && !zombifiedUnlocked) {
    input.value = "";
    zombifiedUnlocked = true;
    localStorage.setItem("agent1102_zombified","true");
    zombifiedBtn.style.display = "flex";
    pushEggs();
    showToast("Zombified unlocked! Click the Zombified button anytime to visit!");
  }

  if (val === "allahu akbar") { 
    input.value = ""; 
    triggerBackpackEgg(); 
  }
});

  // Easter egg — spinning backpack that bursts into starbursts
  function triggerBackpackEgg() {
    const overlay = document.getElementById("backpack-egg-overlay");
    const wrap = document.getElementById("backpack-egg-wrap");
    const label = document.getElementById("backpack-egg-label");
    overlay.classList.add("active");
    wrap.classList.remove("spinning");
    void wrap.offsetWidth;
    wrap.classList.add("spinning");
    setTimeout(() => label.classList.add("visible"), 600);
    setTimeout(() => {
      overlay.classList.remove("active");
      wrap.classList.remove("spinning");
      label.classList.remove("visible");
      burstBackpackParticles();
    }, 1900);
  }

  let backpackParticles = [];
  let backpackAnimId = null;
  const backpackCanvas = document.getElementById("backpack-egg-canvas");
  const backpackCtx = backpackCanvas.getContext("2d");
  backpackCanvas.width = window.innerWidth;
  backpackCanvas.height = window.innerHeight;
  window.addEventListener("resize", () => {
    backpackCanvas.width = window.innerWidth;
    backpackCanvas.height = window.innerHeight;
  });

  // A jagged "burst" shape (like an explosion / comic-book POW), drawn as a
  // canvas path so it doesn't depend on any icon font. Unit radius = 1;
  // spike tips alternate with shallow notches, with a little jitter so
  // every burst looks slightly different.
  function makeBurstPath() {
    const spikes = 8 + Math.floor(Math.random() * 5);   // 8-12 points
    const notch = 0.45 + Math.random() * 0.2;           // how deep the notches cut in
    const path = new Path2D();
    for (let i = 0; i < spikes * 2; i++) {
      const angle = (Math.PI * i) / spikes;
      const r = i % 2 === 0 ? 1 - Math.random() * 0.15 : notch;
      const x = Math.cos(angle) * r, y = Math.sin(angle) * r;
      if (i === 0) path.moveTo(x, y); else path.lineTo(x, y);
    }
    path.closePath();
    return path;
  }

  function burstBackpackParticles() {
    backpackParticles = [];
    cancelAnimationFrame(backpackAnimId);
    const cx = window.innerWidth / 2;
    const cy = window.innerHeight / 2;
    for (let i = 0; i < 80; i++) {
      const angle = (Math.PI * 2 / 80) * i + (Math.random() - 0.5) * 0.4;
      const speed = 4 + Math.random() * 14;
      backpackParticles.push({
        x: cx, y: cy,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - Math.random() * 6,
        size: 14 + Math.random() * 28,
        alpha: 1,
        gravity: 0.25 + Math.random() * 0.2,
        rot: Math.random() * Math.PI * 2,
        rotV: (Math.random() - 0.5) * 0.3,
        color: Math.random() < 0.5 ? "#FFD700" : "#FFA500",
        shape: makeBurstPath(),
      });
    }
    animateBackpackParticles();
  }

  function animateBackpackParticles() {
    backpackCtx.clearRect(0, 0, backpackCanvas.width, backpackCanvas.height);
    backpackParticles = backpackParticles.filter(p => p.alpha > 0.02);

    for (const p of backpackParticles) {
      p.x += p.vx; p.y += p.vy;
      p.vy += p.gravity; p.vx *= 0.98;
      p.alpha -= 0.018; p.rot += p.rotV;
      backpackCtx.save();
      backpackCtx.globalAlpha = Math.max(0, p.alpha);
      backpackCtx.translate(p.x, p.y);
      backpackCtx.rotate(p.rot);
      backpackCtx.fillStyle = p.color;
      backpackCtx.scale(p.size / 2, p.size / 2);  // shape is unit-radius
      backpackCtx.fill(p.shape);
      backpackCtx.restore();
    }
    if (backpackParticles.length > 0) backpackAnimId = requestAnimationFrame(animateBackpackParticles);
    else backpackCtx.clearRect(0, 0, backpackCanvas.width, backpackCanvas.height);
  }
