// Chat background: the picture behind the chat.
//
// Settings -> Personalization has the controls: "Upload image", or "Change image" and "Remove image" once there is one. Uploading opens the
// device's own picker, and the chosen picture is saved to the account (POST /chat-background -> Supabase Storage + the chat_backgrounds
// table), so it follows the person to any device. JPG, PNG, GIF (animated too), WEBP, SVG,
// AVIF, BMP and HEIC all work: the server checks what the file really is, and turns HEIC into JPEG so every browser can show it.
window.agent1102ChatBackground = (() => {
  const CACHE_KEY = "agent1102_chat_bg"; // only the picture's address, so it shows the instant the page opens
  const MAX_BYTES = 15 * 1024 * 1024;    // keep in sync with MAX_BYTES in lib/chatbackground.js
  const TYPE_BY_EXT = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", avif: "image/avif", bmp: "image/bmp", heic: "image/heic", heif: "image/heif" };
  const NOT_A_PICTURE = "Choose a JPG, PNG, GIF, WEBP, SVG, AVIF, BMP or HEIC picture.";

  const layer = document.getElementById("chat-bg-layer");
  const input = document.getElementById("chat-bg-input");

  const bgPreview = document.getElementById("chat-bg-preview");
  const bgText = document.getElementById("chat-bg-text");
  const addBtn = document.getElementById("chat-bg-add"), changeBtn = document.getElementById("chat-bg-change");
  const removeBtn = document.getElementById("chat-bg-remove");
  const setBusy = on => { busy = on; addBtn.disabled = changeBtn.disabled = removeBtn.disabled = on; };

  let shownBlob = null; // a preview made from the local file while it uploads
  let busy = false;

  // The one place the picture changes on screen, behind the chat and in Settings (url = null removes it).
  function show(url) {
    const ok = typeof url === "string" && /^(https?:|blob:)/.test(url);
    layer.style.backgroundImage = ok ? `url("${url.replace(/["\\\n\r]/g, c => encodeURIComponent(c))}")` : "";
    layer.style.display = ok ? "block" : "none";
    bgPreview.hidden = !ok;
    bgPreview.style.backgroundImage = layer.style.backgroundImage;
    bgText.textContent = ok ? "This is the picture behind your chat." : "You don't have a chat background yet.";
    addBtn.hidden = ok; changeBtn.hidden = removeBtn.hidden = !ok;
  }
  function dropBlob() { if (shownBlob) { URL.revokeObjectURL(shownBlob); shownBlob = null; } }
  function setBackground(url) {
    dropBlob();
    if (url) localStorage.setItem(CACHE_KEY, url); else localStorage.removeItem(CACHE_KEY);
    show(url || null);
  }

  // What the page knows before the server answers: the cached address (real addresses only)
  const cached = localStorage.getItem(CACHE_KEY);
  show(cached && /^https?:/.test(cached) ? cached : null);

  // Called after sign-in / page load: pulls the account's saved background, so it follows the person to any device.
  async function load() {
    if (!userToken) return;
    try {
      const res = await fetch(`${BACKEND_URL}/chat-background`, { headers: { "Authorization": `Bearer ${userToken}` } });
      if (!res.ok) return; // offline, or not set up: keep whatever is showing
      const { background } = await res.json();
      if (!busy) setBackground(background && background.image_url ? background.image_url : null);
    } catch { /* network error: keep whatever is showing */ }
  }

  // On sign-out: the background belongs to the account, so the next person on this browser starts clean.
  function reset() { setBackground(null); }

  // What the file is: the browser's own answer, or (when it gives none, e.g. HEIC on a computer) the ending of its name.
  function typeOf(file) {
    if (/^image\//i.test(file.type)) return file.type.toLowerCase().replace("image/jpg", "image/jpeg");
    const ext = (/\.([a-z0-9]+)$/i.exec(file.name || "") || [])[1];
    return ext ? TYPE_BY_EXT[ext.toLowerCase()] || null : null;
  }

  async function upload(file, type) {
    const res = await fetch(`${BACKEND_URL}/chat-background`, {
      method: "POST",
      headers: { "Content-Type": type, "Authorization": `Bearer ${userToken}` },
      body: file,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) throw new Error(data.error || "I couldn't save that background. Please try again.");
    return data.background.image_url;
  }

  addBtn.addEventListener("click", () => input.click());
  changeBtn.addEventListener("click", () => input.click());

  removeBtn.addEventListener("click", async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await fetch(`${BACKEND_URL}/chat-background`, { method: "DELETE", headers: { "Authorization": `Bearer ${userToken}` } });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.error) throw new Error(data.error || "I couldn't remove that background. Please try again.");
      setBackground(null);
      addBtn.focus();
      showToast('<span class="toast-success">Chat background removed <i class="fa-solid fa-circle-check"></i></span>');
    } catch (err) {
      console.error("Chat background removal failed:", err);
      const reason = err instanceof TypeError ? "I can't reach the server right now. Check your connection and try again." : err.message;
      showToast(agent1102Render.escapeHtml(reason || "I couldn't remove that background. Please try again."));
    } finally { setBusy(false); }
  });

  input.addEventListener("change", async (e) => {
    const file = e.target.files[0];
    e.target.value = ""; // so choosing the same picture again still counts
    if (!file) return;
    const type = typeOf(file);
    if (!type) { showToast(NOT_A_PICTURE); return; }
    if (file.size > MAX_BYTES) { showToast(`That picture is too big. Chat backgrounds can be up to ${MAX_BYTES / 1024 / 1024} MB.`); return; }

    setBusy(true);
    const previous = localStorage.getItem(CACHE_KEY);
    // Show it straight away from the local file while it uploads. (HEIC can't be shown by most browsers: it appears once it is saved.)
    const previewable = !/^image\/(heic|heif)/.test(type);
    if (previewable) { dropBlob(); shownBlob = URL.createObjectURL(file); show(shownBlob); }
    showToast('<i class="fa-solid fa-spinner fa-spin-pulse"></i> Saving chat background...');

    try {
      const url = await upload(file, type);
      localStorage.setItem(CACHE_KEY, url);
      if (!previewable) show(url); // (a previewed picture stays on screen as it is: no flicker or second download)
      showToast('<span class="toast-success">Chat background updated! <i class="fa-solid fa-circle-check"></i></span>');
    } catch (err) {
      console.error("Chat background upload failed:", err);
      setBackground(previous && /^https?:/.test(previous) ? previous : null); // put the old one back
      // a failed request (no connection) has the browser's own wording, so only server messages are shown as-is
      const reason = err instanceof TypeError ? "I can't reach the server right now. Check your connection and try again." : err.message;
      showToast(agent1102Render.escapeHtml(reason || "I couldn't save that background. Please try again."));
    } finally {
      setBusy(false);
    }
  });

  return { load, reset };
})();
