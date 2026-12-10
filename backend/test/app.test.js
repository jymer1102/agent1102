// Drives the REAL page (index.html + every script, see test/app-harness.js) in jsdom: easter-egg toasts, the chat
// background button, /photos, the .zip download, and the theme colours in style.css.   run:  node test/app.test.js
"use strict";
const fs = require("fs"), path = require("path"), assert = require("assert"), { spawnSync } = require("child_process");
const { bootApp } = require("./app-harness");

let passed = 0;
async function t(name, fn) { try { await fn(); passed++; console.log("  ok   " + name); } catch (e) { console.log("  FAIL " + name + "\n       " + (e && e.message)); process.exitCode = 1; } }
// every test gets a fresh page and always closes it (the page's timers would keep Node running)
async function withApp(opts, fn) { const app = await bootApp(opts); try { await fn(app); assert.deepStrictEqual(app.errors.map(e => String(e && e.message || e)), [], "the page reported script errors"); } finally { app.close(); } }

const plain = x => JSON.parse(JSON.stringify(x)); // values made inside the page come from another JS realm; compare them as plain data
const CSS = fs.readFileSync(path.join(__dirname, "..", "public", "style.css"), "utf8");

// ---- a tiny CSS reader: [{ selectors: [...], decl: { prop: value } }] (top-level and @media rules alike) ----
function cssRules(css) {
  const rules = [];
  const flat = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const m of flat.matchAll(/([^{}@][^{}]*)\{([^{}]*)\}/g)) {
    const decl = {};
    m[2].split(";").forEach(d => { const i = d.indexOf(":"); if (i > 0) decl[d.slice(0, i).trim()] = d.slice(i + 1).trim().replace(/\s*!important$/, ""); });
    rules.push({ selectors: m[1].split(",").map(s => s.trim().replace(/\s+/g, " ")).filter(Boolean), decl });
  }
  return rules;
}
const RULES = cssRules(CSS);
const rulesFor = sel => RULES.filter(r => r.selectors.includes(sel));
const lum = hex => { const n = parseInt(hex.replace("#", "").padEnd(6, hex.length === 4 ? hex.slice(1).replace(/(.)/g, "$1$1") : "0").slice(0, 6), 16); const c = [n >> 16, (n >> 8) & 255, n & 255].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

// ---- an independent .zip reader (its own CRC, written differently from zip.js) so a bug in one can't hide in both ----
function slowCrc(buf) { let c = 0xffffffff; for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return (~c) >>> 0; }
function readZip(buf) {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert(eocd >= 0, "no end-of-zip record");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = {};
  for (let i = 0; i < count; i++) {
    assert.strictEqual(buf.readUInt32LE(p), 0x02014b50, "bad directory entry");
    const flag = buf.readUInt16LE(p + 8), method = buf.readUInt16LE(p + 10), crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28), elen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), at = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nlen);
    assert.strictEqual(buf.readUInt32LE(at), 0x04034b50, "bad file header for " + name);
    assert(flag & 0x800, "name not marked UTF-8: " + name);
    const data = buf.subarray(at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28), at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28) + csize);
    assert.strictEqual(method, 0); assert.strictEqual(csize, usize);
    assert.strictEqual(slowCrc(data), crc, "checksum mismatch for " + name);
    files[name] = data.toString("utf8");
    p += 46 + nlen + elen + clen;
  }
  return files;
}
const blobBytes = (w, blob) => new Promise((res, rej) => { const fr = new w.FileReader(); fr.onload = () => res(Buffer.from(fr.result)); fr.onerror = rej; fr.readAsArrayBuffer(blob); });

const IMAGES = q => ({ status: 200, json: { query: q, provider: "Wikimedia Commons", images: [
  { title: "Golden Gate", thumb: "https://upload.wikimedia.org/thumb/a.jpg", url: "https://upload.wikimedia.org/a.jpg", page: "https://commons.wikimedia.org/wiki/File:A.jpg", source: "commons.wikimedia.org" },
  { title: "Insecure", thumb: "http://insecure.example/b.jpg", url: "", page: "", source: "insecure.example" },
  { title: "Odd page link", thumb: "https://upload.wikimedia.org/thumb/c.jpg", url: "https://upload.wikimedia.org/c.jpg", page: "javascript:alert(1)", source: "example.org" },
] } });

(async () => {
  /* ------------------------------------------------------------ */
  console.log("easter eggs: toasts");
  for (const [word, expected] of [["dinosaur", "Dino game unlocked! Click the T-Rex button anytime to play!"], ["t-rex", "Dino game unlocked! Click the T-Rex button anytime to play!"], ["pacman", "Pac-Man game unlocked! Click the Pac-Man button anytime to play!"], ["pac-man", "Pac-Man game unlocked! Click the Pac-Man button anytime to play!"]]) {
    await t(`typing "${word}" shows the plain-text toast (no emoji, no icon)`, () => withApp({}, async app => {
      await app.send(word);
      const toasts = app.toasts();
      assert.deepStrictEqual(toasts, [expected]);
      assert(!/[<>]/.test(toasts[0]) && !/\p{Extended_Pictographic}/u.test(toasts[0]), "no markup, no emoji");
    }));
  }

  /* ------------------------------------------------------------ */
  console.log("chat background: the always-there image button");
  const BG_URL = "https://img.test/chat-backgrounds/u/background-1.png";
  const bgRoutes = (over = {}) => ({ "/chat-background": (b, opts) => opts && opts.method === "POST" ? { status: 200, json: { success: true, background: { image_url: BG_URL, content_type: "image/png" } } } : { status: 200, json: { background: null } }, ...over });
  const chooseFile = async (app, file) => { const input = app.$("#chat-bg-input"); Object.defineProperty(input, "files", { value: [file], configurable: true }); input.dispatchEvent(new app.w.Event("change")); await app.sleep(80); };
  const bgPosts = app => app.calls.filter(c => c.path === "/chat-background" && c.method === "POST");
  const layerUrl = app => app.$("#chat-bg-layer").style.backgroundImage;
  await t("the button is in the header from the start: nothing to unlock, and the old 'Toggle background' button is gone", () => withApp({}, async app => {
    const btn = app.$("#header-btns #chat-bg-btn");
    assert(btn, "the button exists"); assert.notStrictEqual(btn.style.display, "none"); assert.strictEqual(btn.title, "Chat background");
    assert(![...app.w.document.querySelectorAll("button")].some(b => b.title === "Toggle background"));
    await app.send("jymer1102"); // the old secret word no longer does anything special
    assert.deepStrictEqual(app.toasts(), []);
    assert.strictEqual(app.$("#chat-bg-layer").style.display, "none", "no picture until one is chosen");
  }));
  const bgOpen = app => app.$("#chat-bg-modal").classList.contains("open");
  const visible = (app, id) => !app.$(id).hidden;
  await t("with no picture yet, the button opens a window with Add image and Cancel only; Cancel closes it, Add image opens the device's own picker (a plain file input, no 'capture')", () => withApp({}, async app => {
    const input = app.$("#chat-bg-input"); let opened = 0; input.click = () => { opened++; };
    assert(!bgOpen(app), "closed to start with");
    app.$("#chat-bg-btn").click();
    assert(bgOpen(app) && opened === 0, "a window first, the picker is not opened straight away");
    assert.deepStrictEqual(["#chat-bg-add", "#chat-bg-change", "#chat-bg-remove", "#chat-bg-cancel"].map(id => visible(app, id)), [true, false, false, true]);
    assert(app.$("#chat-bg-preview").hidden, "nothing to preview");
    app.$("#chat-bg-cancel").click(); assert(!bgOpen(app) && opened === 0, "Cancel just closes");
    app.$("#chat-bg-btn").click(); app.$("#chat-bg-add").click();
    assert.strictEqual(opened, 1); assert(!bgOpen(app), "the window closes when the picker opens");
    assert.strictEqual(input.type, "file"); assert(!input.hasAttribute("capture"), "the phone offers camera AND library AND files");
    for (const part of ["image/*", ".heic", ".heif", ".svg", ".avif"]) assert(input.accept.split(",").includes(part), "accepts " + part);
    app.$("#chat-bg-btn").click(); app.$("#chat-bg-modal").dispatchEvent(new app.w.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); assert(!bgOpen(app), "Escape closes it");
    app.$("#chat-bg-btn").click(); app.$("#chat-bg-modal").click(); assert(!bgOpen(app), "so does clicking outside it");
  }));
  await t("with a picture set, the window shows it with Change image, Remove image and Cancel; Change opens the picker; Remove deletes it from the account and the page", () => withApp({
    storage: { agent1102_chat_bg: BG_URL },
    routes: bgRoutes({ "/chat-background": (b, opts) => opts && opts.method === "DELETE" ? { status: 200, json: { success: true, background: null } } : { status: 200, json: { background: { image_url: BG_URL, content_type: "image/png" } } } }),
  }, async app => {
    const input = app.$("#chat-bg-input"); let opened = 0; input.click = () => { opened++; };
    await app.sleep(50);
    app.$("#chat-bg-btn").click();
    assert.deepStrictEqual(["#chat-bg-add", "#chat-bg-change", "#chat-bg-remove", "#chat-bg-cancel"].map(id => visible(app, id)), [false, true, true, true]);
    assert(!app.$("#chat-bg-preview").hidden && app.$("#chat-bg-preview").style.backgroundImage.includes(BG_URL), "it shows the current picture");
    app.$("#chat-bg-change").click(); assert.strictEqual(opened, 1);
    app.$("#chat-bg-btn").click(); app.$("#chat-bg-remove").click(); await app.sleep(80);
    const del = app.calls.filter(c => c.path === "/chat-background" && c.method === "DELETE"); assert.strictEqual(del.length, 1);
    assert(/^Bearer \S+/.test(del[0].headers.Authorization));
    assert(!bgOpen(app), "the window closes"); assert.strictEqual(app.$("#chat-bg-layer").style.display, "none", "the picture is gone from the page");
    assert.strictEqual(app.w.localStorage.getItem("agent1102_chat_bg"), null);
    assert(app.toasts().some(h => /Chat background removed/.test(h)));
    app.$("#chat-bg-btn").click(); assert(visible(app, "#chat-bg-add") && !visible(app, "#chat-bg-remove"), "now it offers Add image again");
  }));
  await t("if removing fails, the picture stays and a message says so", () => withApp({
    storage: { agent1102_chat_bg: BG_URL },
    routes: bgRoutes({ "/chat-background": (b, opts) => opts && opts.method === "DELETE" ? { status: 500, json: { error: "I couldn't remove that. Please try again." } } : { status: 200, json: { background: { image_url: BG_URL, content_type: "image/png" } } } }),
  }, async app => {
    await app.sleep(50); app.$("#chat-bg-btn").click(); app.$("#chat-bg-remove").click(); await app.sleep(80);
    assert.strictEqual(app.w.localStorage.getItem("agent1102_chat_bg"), BG_URL); assert(app.toasts().some(h => /couldn't remove/.test(h)));
  }));
  await t("a chosen picture goes to the account untouched and shows at once; its saved address is remembered", () => withApp({ routes: bgRoutes() }, async app => {
    const file = new app.w.File([new Uint8Array([137, 80, 78, 71])], "photo.png", { type: "image/png" });
    await chooseFile(app, file);
    const [post] = bgPosts(app); assert.strictEqual(bgPosts(app).length, 1);
    assert.strictEqual(post.headers["Content-Type"], "image/png"); assert(/^Bearer \S+/.test(post.headers.Authorization));
    assert.strictEqual(post.body, file, "the file itself is sent, not re-encoded");
    assert.strictEqual(app.$("#chat-bg-layer").style.display, "block"); assert(layerUrl(app).includes("blob:test"), "shown from the local file straight away");
    assert.strictEqual(app.w.localStorage.getItem("agent1102_chat_bg"), BG_URL);
    assert(app.toasts().some(h => /Chat background updated/.test(h)), "success toast");
    assert.strictEqual(app.$("#chat-bg-btn").disabled, false, "the button works again");
  }));
  await t("JPG, GIF, WEBP, SVG, AVIF, BMP and HEIC are all sent; a HEIC with no type from the browser is told apart by its name", () => withApp({ routes: bgRoutes() }, async app => {
    const cases = [["a.jpg", "image/jpeg", "image/jpeg"], ["a.jpeg", "image/jpg", "image/jpeg"], ["a.gif", "image/gif", "image/gif"], ["a.webp", "image/webp", "image/webp"], ["a.svg", "image/svg+xml", "image/svg+xml"],
      ["a.avif", "image/avif", "image/avif"], ["a.bmp", "image/bmp", "image/bmp"], ["IMG_0001.HEIC", "", "image/heic"], ["b.heif", "", "image/heif"], ["c.heic", "image/heic", "image/heic"]];
    for (const [name, type] of cases) await chooseFile(app, new app.w.File([new Uint8Array(8)], name, { type }));
    assert.deepStrictEqual(bgPosts(app).map(c => c.headers["Content-Type"]), cases.map(c => c[2]));
  }));
  await t("a HEIC can't be previewed by most browsers, so it appears once it is saved", () => withApp({ routes: bgRoutes() }, async app => {
    await chooseFile(app, new app.w.File([new Uint8Array(8)], "IMG_2.heic", { type: "image/heic" }));
    assert(layerUrl(app).includes("img.test/chat-backgrounds") && !layerUrl(app).includes("blob:"), layerUrl(app));
  }));
  await t("a file that isn't a picture, or is over the limit, is refused before anything is sent", () => withApp({ routes: bgRoutes() }, async app => {
    await chooseFile(app, new app.w.File(["hello"], "notes.txt", { type: "text/plain" }));
    assert(app.toasts().some(h => /JPG, PNG, GIF, WEBP, SVG, AVIF, BMP or HEIC/.test(h)), app.toasts().join("|"));
    const big = new app.w.File([new Uint8Array(8)], "big.png", { type: "image/png" }); Object.defineProperty(big, "size", { value: 16 * 1024 * 1024 });
    await chooseFile(app, big);
    assert(app.toasts().some(h => /too big.*15 MB/.test(h)), app.toasts().join("|"));
    assert.strictEqual(bgPosts(app).length, 0); assert.strictEqual(app.$("#chat-bg-layer").style.display, "none");
  }));
  await t("if saving fails the reason is shown and the previous background comes back", () => withApp({ storage: { agent1102_chat_bg: "https://img.test/old.png" }, routes: bgRoutes({ "/chat-background": (b, opts) => opts && opts.method === "POST" ? { status: 400, json: { error: "I can't use that file." } } : { status: 200, json: { background: { image_url: "https://img.test/old.png" } } } }) }, async app => {
    await chooseFile(app, new app.w.File([new Uint8Array(8)], "x.png", { type: "image/png" }));
    assert(layerUrl(app).includes("img.test/old.png"), layerUrl(app));
    assert.strictEqual(app.w.localStorage.getItem("agent1102_chat_bg"), "https://img.test/old.png");
    assert(app.toasts().some(h => h.includes("I can&#39;t use that file.") || h.includes("I can't use that file.")), app.toasts().join("|"));
    assert.strictEqual(app.$("#chat-bg-btn").disabled, false);
  }));
  await t("the account's saved background is fetched at sign-in and shown; with none saved, a stale copy on this browser is dropped", async () => {
    await withApp({ routes: bgRoutes({ "/chat-background": () => ({ status: 200, json: { background: { image_url: BG_URL } } }) }) }, async app => {
      assert.strictEqual(app.$("#chat-bg-layer").style.display, "block"); assert(layerUrl(app).includes("background-1.png"));
      assert.strictEqual(app.w.localStorage.getItem("agent1102_chat_bg"), BG_URL);
    });
    await withApp({ storage: { agent1102_chat_bg: "https://img.test/stale.png" }, routes: bgRoutes() }, async app => {
      assert.strictEqual(app.$("#chat-bg-layer").style.display, "none"); assert.strictEqual(app.w.localStorage.getItem("agent1102_chat_bg"), null);
    });
  });
  await t("a saved background shows from the first moment the page loads (before the server has answered)", () => withApp({ storage: { agent1102_chat_bg: BG_URL }, routes: bgRoutes({ "/chat-background": () => new Promise(() => {}) }) }, async app => {
    assert.strictEqual(app.$("#chat-bg-layer").style.display, "block");
  }));
  await t("signing out removes it, so the next person on this browser starts clean", () => withApp({ routes: bgRoutes({ "/chat-background": () => ({ status: 200, json: { background: { image_url: BG_URL } } }) }) }, async app => {
    assert.strictEqual(app.$("#chat-bg-layer").style.display, "block");
    app.peek("showAuth()");
    assert.strictEqual(app.$("#chat-bg-layer").style.display, "none"); assert.strictEqual(app.w.localStorage.getItem("agent1102_chat_bg"), null);
  }));
  await t("the old background code is gone: no old layer or flags, no leftover browser keys, nothing about it sent to the account", () => withApp({ storage: { agent1102_easter: "true", agent1102_easter_unlocked: "true" } }, async app => {
    assert.strictEqual(app.$("#bg-layer"), null);
    assert(!app.w.document.body.classList.contains("bg-on") && !app.w.document.documentElement.classList.contains("bg-on"));
    assert.strictEqual(app.w.localStorage.getItem("agent1102_easter"), null); assert.strictEqual(app.w.localStorage.getItem("agent1102_easter_unlocked"), null);
    await app.send("dinosaur");
    const egg = app.calls.filter(c => c.path === "/easter-eggs" && c.method === "POST").pop();
    assert.deepStrictEqual(egg.body, { eggs: { dino: true, pacman: false } });
    assert(!/bg-on|#bg-layer|--bg-blur/.test(CSS), "style.css has none of it");
    assert(!fs.existsSync(path.join(__dirname, "..", "public", "images", "background-image.gif")), "the old 5 MB picture is deleted");
  }));

  /* ------------------------------------------------------------ */
  console.log("colour swatches: a small square beside a hex colour");
  const lastReply = app => [...app.w.document.querySelectorAll(".ai-text")].pop(); // (the greeting is the first one)
  const swatches = root => [...root.querySelectorAll(".color-swatch")];
  const hexOf = sw => sw.style.getPropertyValue("--swatch");
  await t("a hex colour in a reply (in `code` or plain text, in bold or a table) gets a square of that colour", () => withApp({}, async app => {
    app.w.addMsg("ai", "Use `#4faafe` and `#0a0a0c`, or just #fff and **#4faafe80**.\n\n| Name | Colour |\n|---|---|\n| Blue | #1a73e8 |");
    const body = lastReply(app);
    assert.deepStrictEqual(swatches(body).map(hexOf), ["#4faafe", "#0a0a0c", "#fff", "#4faafe80", "#1a73e8"]);
    const code = body.querySelector("code"); assert(code.firstChild.classList.contains("color-swatch"), "inside the code pill, before the text");
    assert.strictEqual(code.textContent, "#4faafe", "the text itself is unchanged");
    assert(body.querySelector("strong .color-chip"), "also inside bold");
    assert(body.querySelector("td .color-chip"), "also in a table");
  }));
  await t("things that only look like a colour don't get one: numbers, longer or glued-on text, links, and code blocks", () => withApp({}, async app => {
    app.w.addMsg("ai", "Issue #123, ranked #1234, id #4faafe1, tag page#abc, entity &#xfff; and [link](https://x.test/#abc123).\n\n```css\ncolor: #4faafe;\n```");
    assert.strictEqual(swatches(lastReply(app)).length, 0);
  }));
  await t("a colour you type in your own message gets its square too, and the message text is unchanged", () => withApp({}, async app => {
    const typed = "my colours are #4faafe and #0a0a0c, not #12";
    await app.send(typed);
    const bubble = app.w.document.querySelector(".msg-wrap.user .msg-text");
    assert.deepStrictEqual(swatches(bubble).map(hexOf), ["#4faafe", "#0a0a0c"]);
    assert.strictEqual(bubble.textContent, typed);
  }));
  await t("the colour only reaches the page as a plain hex value: nothing typed after it can slip into the square's style", () => withApp({}, async app => {
    app.w.addMsg("ai", "`#4faafe;background:url(https://evil.test/x)` and #4faafe;background:url(https://evil.test/y)");
    const sws = swatches(lastReply(app));
    assert.deepStrictEqual(sws.map(hexOf), ["#4faafe"]); // the code one isn't purely a colour; the plain one stops at the hex
    assert(sws.every(sw => /^--swatch:\s*#[0-9a-f]{3,8};?$/i.test(sw.getAttribute("style"))), "a swatch's style is only its colour: " + sws.map(sw => sw.getAttribute("style")));
    assert.deepStrictEqual([...lastReply(app).querySelectorAll("[style]")].filter(e => !e.classList.contains("color-swatch")), [], "no other element got a style")
  }));
  await t("the squares have a thin edge (so white and black show on either theme) and show checks through a see-through colour", () => {
    const sw = rulesFor(".color-swatch")[0].decl;
    assert(/border:\s*1px solid/.test("border:" + sw.border.replace(/^border:/, "")) || sw.border, "has an edge");
    assert(/linear-gradient\(var\(--swatch\)/.test(sw.background) && /conic-gradient/.test(sw.background), sw.background);
    assert.strictEqual(rulesFor(".color-chip")[0].decl["white-space"], "nowrap");
  });

  /* ------------------------------------------------------------ */
  console.log("images: the Download button saves a file");
  const BUCKET_IMG = "https://abc.supabase.co/storage/v1/object/public/chat-uploads/u/pic.png";
  const imageCard = app => { app.w.addMsg("ai", `![A cat](${BUCKET_IMG})`); return app.w.document.querySelector(".image-card"); };
  await t("Download fetches the picture through our own server and saves it as a file: it never opens the storage link", () => withApp({ routes: { "/download-image": () => ({ status: 200, bytes: new Uint8Array([137, 80, 78, 71]), type: "image/png", json: {} }) } }, async app => {
    let opened = 0; app.w.open = () => { opened++; };
    const card = imageCard(app); card.querySelector(".image-actions button").click(); await app.sleep(60);
    const call = app.calls.find(c => c.path === "/download-image"); assert(call, "asked our server");
    assert(/^Bearer \S+/.test(call.headers.Authorization));
    assert.strictEqual(app.calls.filter(c => c.path.startsWith("/storage/")).length, 0, "never fetched from the storage address itself");
    assert.strictEqual(opened, 0, "never opened a new tab");
    assert(/^agent1102-image-.*\.png$/.test(app.w.__lastDownload.name), JSON.stringify(app.w.__lastDownload));
    assert(/^blob:/.test(app.w.__lastDownload.href), "a saved file, not the bucket link");
  }));
  await t("the address sent to our server is the picture's own, without the retry marker the page adds after a failed load", () => withApp({ routes: { "/download-image": () => ({ status: 200, bytes: new Uint8Array(4), type: "image/png", json: {} }) } }, async app => {
    const card = imageCard(app); card.querySelector("img").src = BUCKET_IMG + "?retry=123";
    let asked = null; const realFetch = app.w.fetch; app.w.fetch = (u, o) => { if (String(u).includes("/download-image")) asked = new URL(String(u), "http://x/").searchParams.get("url"); return realFetch(u, o); };
    card.querySelector(".image-actions button").click(); await app.sleep(60);
    assert.strictEqual(asked, BUCKET_IMG);
  }));
  await t("if the download fails the person is told, and still isn't sent to the storage link", () => withApp({ routes: { "/download-image": () => ({ status: 502, json: { error: "I couldn't load that image to download it. Try again in a moment." } }) } }, async app => {
    let opened = 0; app.w.open = () => { opened++; };
    const card = imageCard(app); card.querySelector(".image-actions button").click(); await app.sleep(60);
    assert.strictEqual(opened, 0); assert.strictEqual(app.w.__lastDownload, undefined);
    assert(app.toasts().some(h => /couldn.t load that image to download/.test(h)), app.toasts().join("|"));
  }));

  /* ------------------------------------------------------------ */
  console.log("colours in style.css (read from the real stylesheet)");
  await t("text highlight is the app's blue with readable dark text, in every browser engine", () => {
    for (const sel of ["::selection", "::-moz-selection"]) {
      const r = rulesFor(sel)[0];
      assert(r, sel + " has a rule");
      assert.strictEqual(r.decl.background, "#4faafe", "literal #4faafe: var() is not reliably read inside ::selection on phones"); assert(/^#0a0a0c$/i.test(r.decl.color), "dark text, since white on this light blue is under 3:1");
    }
    const accent = /--blue:\s*(#[0-9a-f]{6})/i.exec(CSS)[1];
    const [r, g, b] = [1, 3, 5].map(i => parseInt(accent.slice(i, i + 2), 16));
    assert(b > r + 60 && b > g + 40, accent + " is a blue");
    assert.strictEqual(accent.toLowerCase(), "#4faafe"); assert(contrast("#0a0a0c", accent) >= 4.5, "dark text on the highlight is readable");
  });
  await t("light theme: replies use the light theme's dark text, with no special white-text case left over", () => {
    const light = rulesFor(".light").find(r => r.decl["--text"]);
    assert(lum(light.decl["--text"]) < 0.05, "dark text: " + light.decl["--text"]);
    RULES.filter(r => r.selectors.some(s => /^\.light\b/.test(s) && /\.(ai-text|msg-wrap)/.test(s)))
      .forEach(r => { ["--text", "color"].forEach(p => { if (r.decl[p] && /^#[0-9a-f]{3,6}$/i.test(r.decl[p])) assert(lum(r.decl[p]) < 0.5, r.selectors.join() + " " + p); }); });
  });
  await t("the chat background sits behind everything, can't be clicked, is blurred, and is covered by the page colour so text stays readable on any picture", () => {
    const layer = rulesFor("#chat-bg-layer")[0].decl;
    assert.strictEqual(layer["z-index"], "-1"); assert.strictEqual(layer["pointer-events"], "none"); assert(/blur\(var\(--chat-bg-blur\)\)/.test(layer.filter));
    const tint = rulesFor("#chat-bg-layer::after")[0].decl;
    assert(/var\(--bg\)/.test(tint.background) && /var\(--chat-bg-tint\)/.test(tint.background), tint.background);
    assert(/^\d+%$/.test(rulesFor(":root")[0].decl["--chat-bg-tint"]));
  });

  /* ------------------------------------------------------------ */
  console.log("/photos: pictures from the web");
  await t("/photos <words> shows a gallery; nothing is sent to the AI; the request is signed in and carries the search", () => withApp({ routes: { "/web-images": b => IMAGES(b.query) } }, async app => {
    await app.send("/photos golden gate bridge");
    const req = app.calls.find(c => c.path === "/web-images");
    assert.deepStrictEqual(req.body, { query: "golden gate bridge" });
    assert(/^Bearer \S+/.test(req.headers.Authorization));
    assert(!app.calls.some(c => c.path === "/chat"), "this never goes to the AI");
    assert.strictEqual(app.$("#input").value, "");
    assert([...app.w.document.querySelectorAll(".msg-wrap.user .msg-text")].some(n => n.textContent === "/photos golden gate bridge"));
    assert.strictEqual(app.$(".web-gallery-head").textContent, "Pictures from the web for \u201cgolden gate bridge\u201d");
    assert.strictEqual(app.w.document.querySelectorAll(".web-image").length, 2, "the http:// picture is dropped");
    app.w.document.querySelectorAll(".web-image img").forEach(img => {
      assert(img.src.startsWith("https://")); assert.strictEqual(img.getAttribute("referrerpolicy"), "no-referrer"); assert.strictEqual(img.getAttribute("loading"), "lazy");
    });
    const links = [...app.w.document.querySelectorAll(".web-gallery a")];
    links.forEach(a => { assert.strictEqual(a.target, "_blank"); assert(/noopener/.test(a.rel)); assert(/^https:/.test(a.href), a.href); });
    assert(!app.$(".web-gallery a[href^='javascript']"), "a javascript: link is never created");
    assert(/credit and licence/.test(app.$(".web-gallery-note").textContent) && /Wikimedia Commons/.test(app.$(".web-gallery-note").textContent));
  }));
  await t("the result is saved on the chat, and a follow-up question shows the AI a plain text list (never the gallery data)", () => withApp({
    routes: { "/web-images": b => IMAGES(b.query), "/chat": () => ({ status: 500, json: { error: "not needed" } }) },
  }, async app => {
    await app.send("/photos golden gate bridge");
    const entry = app.peek("history").pop();
    assert.strictEqual(entry.role, "assistant");
    assert(entry.webImages && entry.webImages.query === "golden gate bridge");
    assert(/^Pictures from the web for "golden gate bridge" \(via Wikimedia Commons\):/.test(entry.content));
    assert(entry.content.includes("1. [Golden Gate](https://commons.wikimedia.org/wiki/File:A.jpg) (commons.wikimedia.org)"), entry.content);
    await app.sleep(100);
    const saved = app.calls.filter(c => c.path === "/chats" && c.method === "POST").pop();
    assert(saved && saved.body.history.pop().webImages.images.length === 3, "the chat is saved with its gallery data");
    await app.send("which one is the best?");
    const asked = app.calls.filter(c => c.path === "/chat").pop();
    const seen = asked.body.messages.find(m => m.role === "assistant" && /^Pictures from the web/.test(m.content));
    assert(seen, "the AI can see what was shown");
    assert.deepStrictEqual(Object.keys(seen).sort(), ["content", "role"], "only role + content go to the server");
  }));
  await t("a saved chat reopens with its gallery; without the saved data the same message is just a text list", () => withApp({}, async app => {
    const saved = IMAGES("tower").json;
    const content = app.w.agent1102Render.webImagesText(saved);
    app.w.addHistoryMsg({ role: "assistant", content, webImages: saved }, 1);
    assert.strictEqual(app.w.document.querySelectorAll(".web-image").length, 2);
    app.w.document.getElementById("chat").innerHTML = "";
    app.w.addHistoryMsg({ role: "assistant", content }, 1);
    assert.strictEqual(app.w.document.querySelectorAll("#chat .web-image, #chat img").length, 0, "no pictures without the data");
    assert(/Golden Gate/.test(app.$(".ai-text").textContent));
  }));
  await t("an AI reply can NOT make the page load a picture: fake galleries and markdown images stay as text/links", () => withApp({}, async app => {
    const sneaky = '```webimages\n{"images":[{"thumb":"https://evil.example/p.png"}]}\n```\n\n![x](https://evil.example/q.png?secret=1)\n\n<img src="https://evil.example/r.png">';
    app.w.addMsg("ai", sneaky);
    assert.strictEqual(app.w.document.querySelectorAll('img[src*="evil.example"]').length, 0);
    assert.strictEqual(app.w.document.querySelectorAll(".web-gallery, .web-image").length, 0);
    // and passing gallery data through the 5th argument does not work for user messages either
    app.w.addMsg("user", "hi", null, undefined, { webImages: IMAGES("x").json });
    assert.strictEqual(app.w.document.querySelectorAll(".web-image").length, 0);
  }));
  await t("/photos with nothing after it explains itself; a search with no results, a refusal and an outage each say so", () => {
    let mode = "ok";
    return withApp({ routes: { "/web-images": b => mode === "none" ? { status: 200, json: { query: b.query, images: [] } } : mode === "refuse" ? { status: 400, json: { error: "I can't search for pictures of that." } } : mode === "down" ? { status: 502, json: { error: "The picture search isn't working right now. Please try again in a moment." } } : IMAGES(b.query) } }, async app => {
      const lastAi = () => [...app.w.document.querySelectorAll(".msg-wrap.ai .ai-text")].pop().textContent;
      await app.send("/photos");
      assert(/What should I look for\? For example: \/photos golden gate bridge/.test(lastAi()));
      assert(!app.calls.some(c => c.path === "/web-images"), "no request for an empty search");
      mode = "none"; await app.send("/photos zzzz");
      assert(/couldn't find any pictures for zzzz/.test(lastAi()));
      mode = "refuse"; await app.send("/photos something");
      assert.strictEqual(lastAi().trim(), "I can't search for pictures of that.");
      mode = "down"; await app.send("/pics eiffel tower");
      assert(/isn't working right now/.test(lastAi()));
      assert.deepStrictEqual(app.calls.filter(c => c.path === "/web-images").pop().body, { query: "eiffel tower" }, "/pics is the same command");
    });
  });
  await t("Try again runs the search again and replaces the gallery", () => withApp({ routes: { "/web-images": b => IMAGES(b.query) } }, async app => {
    await app.send("/photos golden gate bridge");
    app.$(".msg-wrap.ai:last-of-type .retry-btn").click();
    await app.sleep(200);
    assert.strictEqual(app.calls.filter(c => c.path === "/web-images").length, 2);
    assert.strictEqual(app.w.document.querySelectorAll(".web-gallery-block").length, 1, "still one gallery, not two");
    assert.strictEqual(app.peek("history.length"), 3, "greeting + your command + one result");
  }));
  await t("a picture that won't load disappears; if none load, the gallery says so", () => withApp({ routes: { "/web-images": b => IMAGES(b.query) } }, async app => {
    await app.send("/photos golden gate bridge");
    const imgs = [...app.w.document.querySelectorAll(".web-image img")];
    imgs[0].dispatchEvent(new app.w.Event("error"));
    assert.strictEqual(app.w.document.querySelectorAll(".web-image").length, 1);
    imgs[1].dispatchEvent(new app.w.Event("error"));
    assert.strictEqual(app.w.document.querySelectorAll(".web-image").length, 0);
    assert(/None of those pictures would load/.test(app.$(".web-gallery-head").textContent));
  }));
  await t("the command is in the / menu, has aliases, /help explains it, and /image (create) is unaffected", () => withApp({}, async app => {
    const C = app.w.agent1102Commands, R = app.w.agent1102Render;
    const cmd = C.COMMANDS.find(c => c.name === "photos");
    assert(cmd && cmd.group === "Search" && cmd.aliases.includes("pics") && cmd.aliases.includes("pictures"));
    assert.deepStrictEqual(plain(C.parseWebImages("/photos golden gate bridge")), { query: "golden gate bridge" });
    assert.deepStrictEqual(plain(C.parseWebImages("/Pictures of the eiffel tower")), { query: "the eiffel tower" });
    assert.deepStrictEqual(plain(C.parseWebImages("/pics   cats  ")), { query: "cats" });
    assert.deepStrictEqual(plain(C.parseWebImages("/photos")), { query: "" });
    assert.strictEqual(C.parseWebImages("/image a cat"), null); assert.strictEqual(C.parseWebImages("show me photos of cats"), null);
    assert.strictEqual(R.parseImageRequest("/photos golden gate bridge"), null, "never mistaken for 'create an image'");
    assert(R.parseImageRequest("/image a cat"), "/image still creates pictures");
    assert(/\/photos/.test(C.helpMarkdown()));
  }));

  /* ------------------------------------------------------------ */
  console.log("download all files (.zip)");
  const SITE = [
    "Here is your site.", "", "**index.html**", "```html", "<!doctype html><title>Café</title><link rel=\"stylesheet\" href=\"style.css\">", "```", "",
    "Save this as `style.css`:", "```css", "body { color: red; }", "```", "",
    "```js title=\"src/app.js\"", "console.log('héllo ✓');", "```", "",
    "```python", "# server.py", "print('hi')", "```", "",
    "Install first:", "```bash", "npm install", "```", "",
    "```chart", "{\"type\":\"bar\"}", "```",
  ].join("\n");
  await t("a reply with several files gets a button; the .zip holds each file under a sensible name, byte for byte", () => withApp({}, async app => {
    app.w.addMsg("ai", SITE);
    const btn = app.$('button[title^="Download all"]');
    assert(btn, "the button is there"); assert.strictEqual(btn.title, "Download all 4 files (.zip)");
    btn.click();
    assert(/^agent1102-files-\d{8}-\d{6}\.zip$/.test(app.w.__lastDownload.name), app.w.__lastDownload.name);
    const files = readZip(await blobBytes(app.w, app.w.__lastBlob));
    assert.deepStrictEqual(Object.keys(files).sort(), ["index.html", "src/app.js", "server.py", "style.css"].sort());
    assert.strictEqual(files["index.html"], "<!doctype html><title>Café</title><link rel=\"stylesheet\" href=\"style.css\">\n");
    assert.strictEqual(files["src/app.js"], "console.log('héllo ✓');\n");
    assert.strictEqual(files["style.css"], "body { color: red; }\n");
    assert.strictEqual(files["server.py"], "# server.py\nprint('hi')\n");
  }));
  await t("python's own zip reader and `unzip` agree the file is valid (when they're installed)", () => withApp({}, async app => {
    app.w.addMsg("ai", SITE); app.$('button[title^="Download all"]').click();
    const file = path.join(require("os").tmpdir(), "agent1102-test-" + process.pid + ".zip");
    fs.writeFileSync(file, await blobBytes(app.w, app.w.__lastBlob));
    const py = spawnSync("python3", ["-c", "import zipfile,sys; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print(len(z.namelist()))", file], { encoding: "utf8" });
    if (!py.error) { assert.strictEqual(py.status, 0, py.stderr); assert.strictEqual(py.stdout.trim(), "4"); } else console.log("       (python3 not installed: skipped)");
    const un = spawnSync("unzip", ["-tq", file], { encoding: "utf8" });
    if (!un.error) assert.strictEqual(un.status, 0, un.stdout + un.stderr); else console.log("       (unzip not installed: skipped)");
    fs.unlinkSync(file);
  }));
  await t("no button for a single file, for shell commands, or for a reply with no code", () => withApp({}, async app => {
    const has = () => !!app.$('button[title^="Download all"]');
    app.w.addMsg("ai", "```js\nconsole.log(1)\n```"); assert(!has(), "one file");
    app.w.addMsg("ai", "```js\nconsole.log(1)\n```\n\n```bash\nnpm install\n```\n\n```bash\nnpm start\n```"); assert(!has(), "one file + two commands");
    app.w.addMsg("ai", "Just words, and a table:\n\n| a | b |\n|---|---|\n| 1 | 2 |"); assert(!has());
    app.w.addMsg("ai", "```js\na()\n```\n\n```css\nb{}\n```"); assert(has(), "two unnamed files still count");
  }));
  await t("file names: from the code block's label, its first line, or the line above it; tool names like Node.js are not file names", () => withApp({}, async app => {
    const names = md => plain(app.w.agent1102Zip.extractFiles(md, l => ({ js: "js", html: "html", css: "css", python: "py", json: "json" })[l]).map(f => f.name));
    assert.deepStrictEqual(names("```html index.html\n<p>1</p>\n```\n```js:src/a.js\nx\n```\n```index2.html\n<p>2</p>\n```"), ["index.html", "src/a.js", "index2.html"]);
    assert.deepStrictEqual(names("```css\n/* theme.css */\na{}\n```\n```html\n<!-- page.html -->\n<p>x</p>\n```\n```python\n# filename: tool.py\nx=1\n```"), ["theme.css", "page.html", "tool.py"]);
    assert.deepStrictEqual(names("### config.json\n```json\n{\"a\":1}\n```\n1. `main.js`:\n```js\nm()\n```\nFile: other.css\n```css\no{}\n```"), ["config.json", "main.js", "other.css"]);
    assert.deepStrictEqual(names("Here is a Node.js example:\n```js\nx()\n```\nand `Array.map` works:\n```js\ny()\n```"), ["file-1.js", "file-2.js"]);
    assert.deepStrictEqual(names("**a.js**\n```js\n1\n```\n```js\n2\n```"), ["a.js", "file-2.js"], "one label names only the block right under it");
    assert.deepStrictEqual(names("```js title=\"a.js\"\n1\n```\n```js title=\"a.js\"\n2\n```\n```js title=\"a.js\"\n1\n```"), ["a.js", "a-2.js"], "same name twice gets a number; an identical repeat is skipped");
    assert.deepStrictEqual(names("```text .gitignore\nnode_modules\n```\n```text .gitignore\nother\n```"), [".gitignore", ".gitignore-2"]);
    const nested = plain(app.w.agent1102Zip.extractFiles("````md\n```js\ninner()\n```\n````\n```js\nouter()\n```\n```js\nouter2()\n```", l => ({ js: "js", md: "md" })[l]));
    assert.deepStrictEqual(nested.map(f => f.name), ["file-1.md", "file-2.js", "file-3.js"], "the inner fence belongs to the markdown file, not a separate file");
    assert.strictEqual(nested[0].content, "```js\ninner()\n```\n");
  }));
  await t("file names can never escape the zip: no .., no leading /, no drive letters, no control characters", () => withApp({}, async app => {
    const names = md => plain(app.w.agent1102Zip.extractFiles(md, () => "txt").map(f => f.name));
    const out = names(['```js title="../../etc/passwd.js"', "a", "```", '```js title="/etc/cron.d/x.js"', "b", "```", '```js title="C:\\\\win\\\\evil.js"', "c", "```", '```js title="a/../../b.js"', "d", "```'"].join("\n"));
    assert(out.length >= 3, out.join());
    out.forEach(n => { assert(!n.split("/").includes(".."), n); assert(!n.startsWith("/"), n); assert(!/[:\\\u0000-\u001f]/.test(n), n); });
    assert.deepStrictEqual(out.slice(0, 2), ["etc/passwd.js", "etc/cron.d/x.js"]);
  }));

  console.log("\nicons");
  await t("history button = right-sidebar arrow icon (>), close button = left-sidebar arrow icon (<), bomb = Reicon bomb3", () => withApp({}, async app => {
    const name = sel => { const g = app.$(sel + " svg.ri-glyph"); return g && g.getAttribute("data-name"); };
    assert.strictEqual(name("#history-btn"), "sidebar-right2");
    assert.strictEqual(name("#close-sidebar"), "sidebar-left2");
    const bombs = [...app.w.document.querySelectorAll("#backpack-egg-label svg.ri-glyph")].map(g => g.getAttribute("data-name"));
    assert.deepStrictEqual(bombs, ["bomb3", "bomb3"]);
    assert.notStrictEqual(app.$("#history-btn svg.ri-glyph").innerHTML, app.$("#close-sidebar svg.ri-glyph").innerHTML, "mirror images, not the same drawing twice");
    // everything else is untouched: a normal circle-x button keeps the circle-x
    app.w.document.body.insertAdjacentHTML("beforeend", '<button id="other-x"><i class="fa-solid fa-circle-xmark"></i></button>');
    await app.sleep(20);
    assert.strictEqual(name("#other-x"), "close-circle");
  }));

  /* ------------------------------------------------------------ */
  console.log("quizzes: as many questions as asked, or ask how many");
  const QUIZ_REPLY = n => ({ status: 200, json: { reply: "Here's your quiz.\n\n```quiz\n" + JSON.stringify({ title: "Quiz", questions: Array.from({ length: n }, (_, i) => ({ question: "Q" + (i + 1), options: ["a", "b", "c", "d"], answer: 0, explanation: "e" })) }) + "\n```" } });
  const studyCalls = app => app.calls.filter(c => c.path === "/study");
  await t("the size can be written several ways: up front, after the topic, as words; a number inside a topic is left alone", () => withApp({}, async app => {
    const P = app.w.agent1102Commands.parseStudy;
    const got = x => { const r = P(x); return r && [r.mode, r.topic, r.count]; };
    assert.deepStrictEqual(got("/quiz 5 the French Revolution"), ["quiz", "the French Revolution", 5]);
    assert.deepStrictEqual(got("/quiz the French Revolution, 25 questions"), ["quiz", "the French Revolution", 25]);
    assert.deepStrictEqual(got("/quiz ten questions on cells"), ["quiz", "cells", 10]);
    assert.deepStrictEqual(got("/quiz make it 12 questions about WW2"), ["quiz", "WW2", 12]);
    assert.deepStrictEqual(got("/quiz 100 questions on math"), ["quiz", "math", 100], "the server applies the limit");
    assert.deepStrictEqual(got("/quiz photosynthesis"), ["quiz", "photosynthesis", null], "no size: it will ask");
    assert.deepStrictEqual(got("/quiz 1984"), ["quiz", "1984", null]); assert.deepStrictEqual(got("/quiz 20th century"), ["quiz", "20th century", null]);
    assert.deepStrictEqual(got("/flashcards 30 spanish verbs"), ["flashcards", "spanish verbs", 30]);
    assert.deepStrictEqual(got("/learn 5 things about cats"), ["learn", "5 things about cats", null], "lessons have no question count");
    const C = app.w.agent1102Commands.parseCountReply;
    assert.deepStrictEqual(["10", "ten", "25 questions", "make it 15", "hello", "0", "10 apples"].map(C), [10, 10, 25, 15, null, null, null]);
  }));
  await t("a quiz with no size asks how many (with quick numbers) and builds nothing yet; tapping a number builds it with that many", () => withApp({ routes: { "/study": () => QUIZ_REPLY(10) } }, async app => {
    await app.send("/quiz photosynthesis");
    assert.strictEqual(studyCalls(app).length, 0, "nothing is built before the size is known");
    const text = app.$("#chat").textContent; assert(/How many questions/.test(text) && /photosynthesis/.test(text), text);
    const chips = [...app.w.document.querySelectorAll(".quiz-count-chips button")].map(b => b.textContent); assert.deepStrictEqual(chips, ["5", "10", "15", "20", "30"]);
    [...app.w.document.querySelectorAll(".quiz-count-chips button")].find(b => b.textContent === "10").click(); await app.sleep(150);
    assert.strictEqual(studyCalls(app).length, 1); assert.deepStrictEqual([studyCalls(app)[0].body.mode, studyCalls(app)[0].body.topic, studyCalls(app)[0].body.count], ["quiz", "photosynthesis", 10]);
    assert(/\/quiz 10 photosynthesis/.test(app.$("#chat").textContent), "the choice shows as a message, so Try again works on it");
    assert.strictEqual(app.w.document.querySelectorAll(".quiz-count-chips").length, 0, "the buttons go away");
    assert(app.w.document.querySelector(".study-block"), "the quiz is shown");
  }));
  await t("typing a number answers the question too (digits, words or '15 questions'); it needs to be in the same chat", () => withApp({ routes: { "/study": () => QUIZ_REPLY(3) } }, async app => {
    await app.send("/quiz the water cycle"); await app.send("fifteen questions"); await app.sleep(100);
    assert.strictEqual(studyCalls(app).length, 1); assert.strictEqual(studyCalls(app)[0].body.count, 15); assert.strictEqual(studyCalls(app)[0].body.topic, "the water cycle");
    await app.send("12"); await app.sleep(60);
    assert.strictEqual(studyCalls(app).length, 1, "a number with nothing waiting is just a message, not a second quiz");
  }));
  await t("a quiz that says its size doesn't ask: '/quiz 7 topic' and '/quiz topic, 25 questions' go straight to the server with that count; flashcards never ask", () => withApp({ routes: { "/study": () => QUIZ_REPLY(2) } }, async app => {
    await app.send("/quiz 7 volcanoes"); await app.send("/quiz volcanoes, 25 questions"); await app.send("/flashcards volcanoes");
    assert.deepStrictEqual(studyCalls(app).map(c => [c.body.mode, c.body.count]), [["quiz", 7], ["quiz", 25], ["flashcards", null]]);
    assert(!app.w.document.querySelector(".quiz-count-chips"));
  }));
  await t("every quiz has a full screen button: the browser's full screen where it exists, otherwise the quiz is stretched over the page; Escape or the button leaves", () => withApp({}, async app => {
    app.w.addMsg("ai", "Here.\n\n```quiz\n" + JSON.stringify({ title: "T", questions: [{ question: "Q1", options: ["a", "b", "c", "d"], answer: 0, explanation: "e" }] }) + "\n```");
    const block = app.w.document.querySelector(".study-block"), b = block.querySelector(".study-full");
    assert(b, "the button is in the quiz header"); assert.strictEqual(b.getAttribute("aria-label"), "Full screen");
    // a browser with no element full screen (an iPhone): the page-sized version
    block.requestFullscreen = undefined;
    b.click(); await app.sleep(20);
    assert(block.classList.contains("study-fullscreen") && app.w.document.body.classList.contains("study-fullscreen-open"));
    assert.strictEqual(b.getAttribute("aria-label"), "Exit full screen"); assert(b.querySelector(".fa-compress"));
    b.click(); await app.sleep(20);
    assert(!block.classList.contains("study-fullscreen") && !app.w.document.body.classList.contains("study-fullscreen-open")); assert(b.querySelector(".fa-expand"));
    b.click(); await app.sleep(20); app.w.document.dispatchEvent(new app.w.KeyboardEvent("keydown", { key: "Escape" })); await app.sleep(20);
    assert(!block.classList.contains("study-fullscreen"), "Escape leaves it");
    // a browser that has it: the real full screen is asked for
    let asked = 0; block.requestFullscreen = () => { asked++; return Promise.resolve(); };
    b.click(); await app.sleep(20); assert.strictEqual(asked, 1); assert(!block.classList.contains("study-fullscreen"), "the browser does the work, the page-sized version isn't used");
    // a browser that refuses (a frame that doesn't allow it): falls back to the page-sized version
    block.requestFullscreen = () => Promise.reject(new Error("not allowed"));
    b.click(); await app.sleep(30); assert(block.classList.contains("study-fullscreen"));
    assert.strictEqual(block.querySelectorAll(".quiz-option").length, 4, "the quiz still works inside");
  }));

  /* ------------------------------------------------------------ */
  console.log("toast and button colours (read from the real stylesheet)");
  const decl = sel => Object.assign({}, ...rulesFor(sel).map(r => r.decl));
  await t("a toast is the page's own background colour with #4faafe text, and a check mark is green; the success text itself is not", () => withApp({}, async app => {
    const toast = decl(".toast"); assert.strictEqual(toast.background, "var(--bg)"); assert.strictEqual(toast.color, "#4faafe");
    assert.strictEqual(/^\s*--bg:\s*(#[0-9a-f]{6})/im.exec(CSS.slice(CSS.indexOf(":root")))[1].toLowerCase(), "#0a0a0c", "var(--bg) is #0a0a0c in the dark theme");
    const light = /\.light\s*\{[^}]*--bg:\s*(#[0-9a-f]{6})/i.exec(CSS); assert(light, "and the light theme has its own --bg: " + (light && light[1]));
    assert.strictEqual(decl(".toast i.fa-circle-check")["color"], "#2ecc71"); assert.strictEqual(decl(".toast .toast-success i")["color"], "#2ecc71");
    assert.strictEqual(decl(".toast .toast-success").color, "#4faafe", "the words next to the check stay blue");
    assert(!rulesFor(".toast-success").length, "no rule turns every success message green any more");
    app.w.showToast('<span class="toast-success">Saved <i class="fa-solid fa-circle-check"></i></span>');
    const el = [...app.w.document.body.children].find(c => c.classList.contains("toast")); assert(el && el.style.zIndex === "9999" && el.querySelector("i.fa-circle-check"));
  }));
  await t("every button that used to be filled with the blue is outlined: transparent inside, blue outline and text; a faint blue fill on hover, a stronger one when pressed", () => {
    const blueButtons = ["button", ".auth-box button.primary", ".modal-btn.primary", ".study-btn.primary", "#bottom-row #send.send-ready"];
    for (const sel of blueButtons) {
      const d = decl(sel); assert.strictEqual(d.background, "transparent", sel + " background"); assert.strictEqual(d.color, "var(--accent)", sel + " text");
      assert(/var\(--accent\)/.test(d.border || d["border-color"] || ""), sel + " outline: " + d.border);
    }
    assert.strictEqual(/--blue:\s*(#[0-9a-f]{6})/i.exec(CSS)[1].toLowerCase(), "#4faafe"); assert(/--accent:\s*var\(--blue\)/.test(CSS), "the accent is that blue");
    const hov = decl(".modal-btn.primary:not(:disabled):hover"), act = decl(".modal-btn.primary:not(:disabled):active");
    assert(/color-mix\(in srgb, var\(--accent\) var\(--btn-hover-fill\), transparent\)/.test(hov.background)); assert(/var\(--btn-press-fill\)/.test(act.background));
    const pct = n => parseInt(new RegExp("--btn-" + n + "-fill:\\s*(\\d+)%").exec(CSS)[1], 10);
    assert(pct("hover") > 0 && pct("hover") < pct("press") && pct("press") <= 40, "a faint fill that gets stronger when pressed: " + pct("hover") + "% then " + pct("press") + "%");
    // nothing else paints a button solid blue
    const solid = RULES.filter(r => /background(-color)?$/.test(Object.keys(r.decl).find(k => /^background(-color)?$/.test(k)) || "x") && /^var\(--accent\)$/.test(r.decl.background || r.decl["background-color"] || "") && r.selectors.some(x => /button|btn|send/.test(x)));
    assert.deepStrictEqual(solid.map(r => r.selectors.join(",")), [], "no button is still solid blue");
    assert.strictEqual(decl(".auth-box button.social").color, "#fff", "Discord and GitHub keep their own colours");
  });

  /* ------------------------------------------------------------ */
  console.log("admin: suspend with a message, and answers drawn nicely");
  const openAdmin = async (app, tab) => { app.$("#admin-btn").hidden = false; app.$("#admin-btn").click(); await app.sleep(50); app.w.document.querySelector(`.admin-tab[data-page="${tab}"]`).click(); await app.sleep(150); };
  const callsTo = (app, p) => app.calls.filter(c => c.path === p);
  const ok = json => ({ status: 200, json });
  const USER_ID = "33333333-3333-4333-8333-333333333333";
  const adminRoutes = detail => ({
    "/admin/health": () => ok({ checks: [] }),
    "/admin/users": () => ok({ users: [{ id: USER_ID, name: "Kim", email: "kim@x.co", status: "active" }], total: 1, shown: 1 }),
    [`/admin/users/${USER_ID}`]: () => ok({ user: { id: USER_ID, name: "Kim", email: "kim@x.co", phone: null, status: "active", banned_until: null, reason: null, admin: false, provider: "email", created_at: null, last_sign_in_at: null, ...detail }, chats: [], memories: [], profile: null }),
    [`/admin/users/${USER_ID}/suspend`]: () => ok({ ok: true, status: "suspended" }),
  });
  await t("suspending sends the message the person will read, along with how long", () => withApp({ routes: adminRoutes({}) }, async app => {
    app.w.confirm = () => true;
    await openAdmin(app, "users"); app.w.document.querySelector(".admin-user").click(); await app.sleep(150);
    assert(app.$("#admin-sus-reason") && app.$("#admin-sus-reason").maxLength === 500, "there is a box for the message");
    app.$("#admin-sus-len").value = "3"; app.$("#admin-sus-reason").value = "  Spamming other people  "; app.$("#admin-suspend").click(); await app.sleep(100);
    assert.deepStrictEqual(callsTo(app, `/admin/users/${USER_ID}/suspend`).map(c => c.body), [{ days: 3, reason: "Spamming other people" }]);
    app.$("#admin-sus-len").value = "permanent"; app.$("#admin-suspend") && app.$("#admin-suspend").click(); await app.sleep(100);
  }));
  await t("an account that is suspended shows the message it was given (as text), or says none was", () => withApp({ routes: adminRoutes({ status: "suspended", banned_until: new Date(Date.now() + 86400000).toISOString(), reason: "<b>Spam</b> & worse" }) }, async app => {
    await openAdmin(app, "users"); app.w.document.querySelector(".admin-user").click(); await app.sleep(150);
    const r = app.w.document.querySelector(".admin-reason"); assert(r && r.textContent === "<b>Spam</b> & worse" && !r.querySelector("b"));
  }));
  await t("Ask AI: the answer is drawn as Markdown (a real table, a list, bold), not a block of raw symbols; people's own text is never run as HTML", () => withApp({ routes: {
    "/admin/ask": () => ok({ answer: "Two people asked about **maths**.\n\n| Person | Chats |\n|---|---|\n| Kim | 3 |\n| Lee | 1 |\n\n- Kim: fractions\n- Lee: \\(x^2\\)\n\n<img src=x onerror=alert(1)>", chatsRead: 4, truncated: false }),
  } }, async app => {
    await openAdmin(app, "ask"); app.$("#admin-q").value = "What are people asking?"; app.$("#admin-ask-go").click(); await app.sleep(150);
    const out = app.$("#admin-answer"); assert(!out.hidden);
    assert.strictEqual(out.querySelectorAll("table").length, 1, "a real table"); assert.strictEqual(out.querySelectorAll("tbody tr").length, 2);
    assert(out.querySelector("strong") && out.querySelectorAll("li").length === 2, "bold text and a list");
    assert.strictEqual(out.querySelectorAll("img").length, 0, "no injected image");
    assert(!/\|---\|/.test(out.textContent), "the table markup is not shown as symbols");
  }));

  console.log(`\n${passed} passed${process.exitCode ? ", SOME FAILED" : ""}`);
  process.exit(process.exitCode || 0);
})();
