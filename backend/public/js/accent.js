// The accent colour, on every page: sets --blue (style.css) and tints the custom cursors to match.
// The account holds the real copy (GET/POST /settings/accent); this browser keeps one so pages paint right away
// and the games and 404 page, which don't sign in, follow it too. The default colour uses the original files.
(function () {
  "use strict";
  const DEFAULT = "#4faafe", KEY = "agent1102_accent";
  // CSS variable suffix -> [file in images/cursor, the browser's own cursor]
  const CURSORS = {
    arrow: ["arrow", "default"], pointer: ["pointer", "pointer"], text: ["text-select", "text"],
    unavailable: ["unavailable", "not-allowed"], busy: ["busy", "wait"], working: ["working-in-background", "progress"],
    precision: ["precision-select", "crosshair"], move: ["move", "move"], "resize-h": ["horizontal-resize", "ew-resize"],
    "resize-v": ["vertical-resize", "ns-resize"], "resize-nwse": ["diagonal-resize-1", "nwse-resize"],
    "resize-nesw": ["diagonal-resize-2", "nesw-resize"], handwriting: ["handwriting", "crosshair"],
  };
  const root = document.documentElement;
  const valid = c => /^#[0-9a-f]{6}$/i.test(c || "");
  const read = () => { try { const v = JSON.parse(localStorage.getItem(KEY)); return v && valid(v.color) ? v : null; } catch (_) { return null; } };
  const write = v => { try { if (v) localStorage.setItem(KEY, JSON.stringify(v)); else localStorage.removeItem(KEY); } catch (_) { /* storage blocked */ } };
  const sources = {};
  let current = DEFAULT, changes = 0;

  // A .cur file here is a small header (hotspot, position of the picture) followed by a PNG
  function source(file) {
    sources[file] = sources[file] || fetch(`/images/cursor/${file}.cur`).then(async res => {
      if (!res.ok) throw new Error(file);
      const buf = await res.arrayBuffer(), d = new DataView(buf);
      const png = buf.slice(d.getUint32(18, true), d.getUint32(18, true) + d.getUint32(14, true));
      return { x: d.getUint16(10, true), y: d.getUint16(12, true), image: await createImageBitmap(new Blob([png], { type: "image/png" })) };
    }).catch(e => { delete sources[file]; throw e; });
    return sources[file];
  }

  // Each cursor is one flat colour, so filling its opaque pixels keeps the shape and soft edges exactly
  async function tint(color) {
    const out = {};
    await Promise.all(Object.entries(CURSORS).map(async ([name, [file, fallback]]) => {
      try {
        const { x, y, image } = await source(file);
        const canvas = document.createElement("canvas");
        canvas.width = image.width; canvas.height = image.height;
        const g = canvas.getContext("2d");
        g.drawImage(image, 0, 0);
        g.globalCompositeOperation = "source-in";
        g.fillStyle = color;
        g.fillRect(0, 0, canvas.width, canvas.height);
        out[name] = `url("${canvas.toDataURL("image/png")}") ${x} ${y}, ${fallback}`;
      } catch (_) { /* that one keeps the original file */ }
    }));
    return out;
  }

  function setCursors(map) {
    for (const name of Object.keys(CURSORS)) {
      if (map && map[name]) root.style.setProperty(`--cur-${name}`, map[name]);
      else root.style.removeProperty(`--cur-${name}`);
    }
  }

  function apply(input) {
    const color = valid(input) ? input.toLowerCase() : DEFAULT;
    current = color;
    if (color === DEFAULT) {
      root.style.removeProperty("--blue"); root.style.removeProperty("--on-accent");
      root.removeAttribute("data-accent"); setCursors(null); write(null);
      return;
    }
    const [r, g, b] = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
    root.style.setProperty("--blue", color); root.setAttribute("data-accent", "");
    root.style.setProperty("--on-accent", r * 299 + g * 587 + b * 114 > 110000 ? "#0a0a0c" : "#ffffff"); // readable selected text
    const saved = read();
    if (saved && saved.color === color && saved.cursors) { setCursors(saved.cursors); return; }
    write({ color });
    tint(color).then(cursors => {
      if (current !== color) return; // another colour was picked meanwhile
      setCursors(cursors);
      write({ color, cursors });
    });
  }

  // After sign-in: the account's colour, so it follows the person to any device
  async function load(base, token) {
    const before = changes;
    try {
      const res = await fetch(`${base}/settings/accent`, { headers: { "Authorization": `Bearer ${token}` } });
      if (!res.ok) return; // offline: keep what's showing
      const data = await res.json();
      if (before === changes && "color" in data) apply(data.color || DEFAULT);
    } catch (_) { /* network error: keep what's showing */ }
  }

  window.agent1102Accent = {
    DEFAULT, load,
    get: () => current,
    apply: color => { changes++; apply(color); },
    reset: () => apply(DEFAULT),
  };
  apply((read() || {}).color);
  window.addEventListener("storage", e => { if (e.key === KEY) apply((read() || {}).color); }); // changed in another tab
})();
