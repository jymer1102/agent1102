// ============================================================
//  Settings: the window opened from the button at the bottom of the sidebar.
//    Profile      picture (with a small x to remove it), name (click it to edit first and last name), preferred name (what the AI calls you), emails
//                 (add more, verify them with a code, choose the primary one), password (press Change password and the boxes appear)
//    Personalization  accent colour and chat background image
//    AI           how the AI should talk to you, what it should know about you, saved memories,
//                 and your own Groq API key (the "Suggested" option)
//    Danger Zone  log out, delete account
//  The chat commands /memory, /remember, /forget and /style used to do some of this; they live here now.
// ============================================================
(function () {
  "use strict";

  const $ = id => document.getElementById(id);
  const tabs = [...document.querySelectorAll(".settings-tab:not(.admin-tab)")];
  const pages = { profile: $("page-profile"), personalization: $("page-personalization"), ai: $("page-ai"), danger: $("page-danger") };
  const SERVER_DOWN = "I can't reach the server right now. Check your connection and try again.";
  const GENERIC = "Something went wrong. Please try again.";

  // ---------- helpers ----------
  async function api(method, path, body) {
    let res;
    try {
      res = await fetch(`${BACKEND_URL}${path}`, {
        method,
        headers: { "Authorization": `Bearer ${userToken}`, ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (_) { throw new Error(SERVER_DOWN); }
    let data = {};
    try { data = await res.json(); } catch (_) { /* an empty or non-JSON reply */ }
    if (!res.ok || data.error) {
      const err = new Error(data.error || GENERIC);
      err.status = res.status;
      err.needsCode = !!data.needsCode; // Supabase wants a fresh emailed code before it will change the password
      err.needsCurrentPassword = !!data.needsCurrentPassword; // Supabase also wants the old password (or the one typed was wrong)
      err.badCode = !!data.badCode;     // the code that was typed is wrong or has expired
      throw err;
    }
    return data;
  }

  // a status line under a form: green for done, red for a problem
  function say(el, text, kind) {
    el.textContent = text || "";
    el.classList.toggle("ok", kind === "ok");
    el.classList.toggle("err", kind === "err");
  }

  // runs `work` with the button disabled so a double tap can't send it twice
  async function busy(button, work) {
    button.disabled = true;
    try { await work(); } finally { button.disabled = false; }
  }

  const isOpen = () => settingsModal.classList.contains("open");

  // The Change password button is all that shows until it is pressed: then the boxes open (with Save and Cancel).
  function showPasswordForm(on) {
    $("password-form").hidden = !on;
    $("password-open").hidden = on;
    $("password-open").setAttribute("aria-expanded", String(on));
  }
  // empties the password boxes and puts the Change password button back
  function resetPasswordForm() {
    for (const id of ["profile-password", "profile-password-confirm", "profile-password-current"]) $(id).value = "";
    currentNeeded = false;
    hidePasswords();
    showPasswordForm(false);
  }

  // ---------- open / close / pages ----------
  let returnFocus = null;

  function selectPage(name, focusTab) {
    if (!pages[name]) name = "profile";
    tabs.forEach(t => {
      const on = t.dataset.page === name;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
      if (on && focusTab) t.focus();
    });
    Object.entries(pages).forEach(([key, el]) => { el.hidden = key !== name; });
    if (name === "ai") loadAi();
  }

  function openSettings(page) {
    if (!userToken) return;
    if (typeof closeSidebarFn === "function") closeSidebarFn(); // on a phone the sidebar covers the screen
    returnFocus = document.activeElement;
    closeNameEdit();
    $("profile-preferred").value = localStorage.getItem("agent1102_preferred") || "";
    $("email-add-input").value = "";
    resetPasswordForm();
    say($("profile-msg"), "");
    selectPage(page || "profile", false);
    loadEmails();
    settingsModal.classList.add("open");
    tabs.find(t => t.getAttribute("aria-selected") === "true").focus();
  }

  // also called when signing out, so the window never stays open on top of the sign-in screen
  function closeSettings() {
    if (!isOpen()) return;
    settingsModal.classList.remove("open");
    resetPasswordForm(); $("ai-key").value = ""; // nothing secret is left sitting in a hidden box
    hidePasswords();
    // Put focus back where it came from. The Settings button lives in the sidebar, which closed when this window opened, so it usually
    // can't take focus any more: then use the button that opens the sidebar. (Check that the focus really landed: a hidden element
    // keeps focus until the next repaint, so "is anything focused?" would be answered too early.)
    let restored = false;
    if (returnFocus && typeof returnFocus.focus === "function" && document.contains(returnFocus)) { returnFocus.focus(); restored = document.activeElement === returnFocus; }
    if (!restored) { const h = document.getElementById("history-btn"); if (h) h.focus(); }
    returnFocus = null;
  }
  window.closeSettings = closeSettings;

  // ---------- Personalization: accent colour (the chat background is in chatbackground.js) ----------
  const accent = window.agent1102Accent, accentInput = $("accent-color"), accentMsg = $("accent-msg");
  let accentBefore = null, accentSaves = 0; // the colour before a preview began; only the newest save reports back
  async function saveAccent(color) {
    const old = accentBefore || accent.get(), mine = ++accentSaves;
    accentBefore = null;
    accent.apply(color); accentInput.value = color;
    say(accentMsg, "");
    try {
      await api("POST", "/settings/accent", { color: color === accent.DEFAULT ? null : color });
      if (mine === accentSaves) say(accentMsg, "Saved to your account.", "ok");
    } catch (e) {
      if (mine !== accentSaves) return;
      accent.apply(old); accentInput.value = old; say(accentMsg, e.message, "err");
    }
  }
  accentInput.addEventListener("input", () => { if (!accentBefore) accentBefore = accent.get(); accent.apply(accentInput.value); });
  accentInput.addEventListener("change", () => saveAccent(accentInput.value));
  $("accent-reset").addEventListener("click", () => saveAccent(accent.DEFAULT));

  settingsBtn.addEventListener("click", () => { accentInput.value = accent.get(); say(accentMsg, ""); openSettings("profile"); });
  $("settings-close").addEventListener("click", closeSettings);
  settingsModal.addEventListener("click", e => { if (e.target === settingsModal) closeSettings(); });

  tabs.forEach(t => t.addEventListener("click", () => selectPage(t.dataset.page, false)));
  $("settings-modal").addEventListener("keydown", e => {
    if (e.key === "Escape") { closeSettings(); return; }
    const onTab = e.target.closest && e.target.closest(".settings-tab");
    if (onTab && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) { // arrow keys move between the pages, like any tab bar
      e.preventDefault();
      const i = tabs.indexOf(onTab);
      const next = e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : (i + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
      selectPage(tabs[next].dataset.page, true);
      return;
    }
    if (e.key === "Tab") { // keep keyboard focus inside the window while it's open
      const focusable = [...settingsModal.querySelectorAll("button, input, textarea, summary, a[href], label.glass-btn")]
        .filter(el => !el.disabled && !el.hidden && el.tabIndex !== -1 && el.offsetParent !== null);
      if (!focusable.length) return;
      const first = focusable[0], last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  });

  // ---------- Profile ----------
  const profileMsg = $("profile-msg");

  async function saveProfileField(button, fields, doneText, after) {
    await busy(button, async () => {
      say(profileMsg, "");
      try {
        await api("POST", "/auth/update", fields);
        if (after) after();
        say(profileMsg, doneText, "ok");
      } catch (e) { say(profileMsg, e.message, "err"); }
    });
  }

  // Name: shown as plain text. Clicking it opens the first and last name boxes (with Save and Cancel); saving closes them again.
  const nameShow = $("profile-name-show"), nameEdit = $("profile-name-edit");
  const currentName = () => localStorage.getItem("agent1102_name") || "";
  function showNameText() { $("profile-name-text").textContent = currentName() || "\u2014"; }
  function closeNameEdit() {
    nameEdit.hidden = true; nameShow.hidden = false; nameShow.setAttribute("aria-expanded", "false");
    showNameText();
  }
  function openNameEdit() {
    let first = localStorage.getItem("agent1102_first") || "", last = localStorage.getItem("agent1102_last") || "";
    if (!first && !last) { const t = currentName().replace(/\s+/g, " ").trim(), i = t.indexOf(" "); first = i < 0 ? t : t.slice(0, i); last = i < 0 ? "" : t.slice(i + 1); }
    $("profile-first").value = first; $("profile-last").value = last;
    nameShow.hidden = true; nameEdit.hidden = false; nameShow.setAttribute("aria-expanded", "true");
    say(profileMsg, "");
    $("profile-first").focus();
  }
  nameShow.addEventListener("click", openNameEdit);
  $("cancel-name").addEventListener("click", () => { closeNameEdit(); nameShow.focus(); });
  nameEdit.addEventListener("keydown", e => {
    if (e.key === "Escape") { e.stopPropagation(); closeNameEdit(); nameShow.focus(); } // Escape closes the boxes, not the whole window
    else if (e.key === "Enter" && e.target.tagName === "INPUT") { e.preventDefault(); $("save-name").click(); }
  });
  $("save-name").addEventListener("click", () => {
    const firstName = $("profile-first").value.trim(), lastName = $("profile-last").value.trim();
    if (!firstName || !lastName) return say(profileMsg, "Type your first and last name first.", "err");
    saveProfileField($("save-name"), { firstName, lastName }, "Name saved.", () => {
      setDisplayName(`${firstName} ${lastName}`); setNameParts(firstName, lastName);
      closeNameEdit(); nameShow.focus();
    });
  });

  // Preferred name: what the AI calls the person. Empty is allowed: it clears it, and the AI then uses no name.
  $("save-preferred").addEventListener("click", () => {
    const preferredName = $("profile-preferred").value.trim();
    saveProfileField($("save-preferred"), { preferredName }, preferredName ? "Preferred name saved. The AI will call you that." : "Preferred name cleared.", () => setPreferredName(preferredName));
  });

  // ---------- Emails ----------
  // The account can have several emails. Each one has to be verified with a code emailed to it before it can be used to sign in. The PRIMARY
  // one is where the app sends its emails. (The server side is lib/emails.js; the table is supabase/emails.sql.)
  const emailList = $("email-list"), emailInput = $("email-add-input");
  let emails = [], emailsMax = 5;

  function emailTag(text, cls) { const t = document.createElement("span"); t.className = "email-tag " + cls; t.textContent = text; return t; }
  function emailButton(label, cls, onClick) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "modal-btn " + cls; b.textContent = label;
    b.addEventListener("click", () => busy(b, onClick));
    return b;
  }

  function renderEmails() {
    emailList.textContent = "";
    for (const e of emails) {
      const li = document.createElement("li"); li.className = "email-row";
      const main = document.createElement("div"); main.className = "email-main";
      const addr = document.createElement("span"); addr.className = "email-address"; addr.textContent = e.email; // text, never HTML
      const tags = document.createElement("div"); tags.className = "email-tags";
      if (e.primary) tags.append(emailTag("Primary", "primary"));
      tags.append(e.verified ? emailTag("Verified", "verified") : emailTag("Not verified", "waiting"));
      main.append(addr, tags);
      const actions = document.createElement("div"); actions.className = "email-actions";
      if (!e.verified) actions.append(emailButton("Verify", "primary", () => verifyEmail(e.email)));
      if (e.verified && !e.primary) actions.append(emailButton("Make primary", "primary", () => makePrimary(e)));
      if (!e.primary) actions.append(emailButton("Remove", "danger-outline", () => removeEmail(e)));
      li.append(main, actions);
      emailList.append(li);
    }
    const primary = emails.find(x => x.primary);
    if (primary) setAccountEmail(primary.email);
    $("email-add").disabled = emails.length >= emailsMax;
  }

  async function loadEmails() {
    try { const r = await api("GET", "/auth/emails"); emails = r.emails || []; emailsMax = r.max || 5; renderEmails(); }
    catch (e) { emailList.textContent = ""; $("email-add").disabled = e.status === 503; if (e.status === 503) say(profileMsg, e.message, "err"); }
  }

  // The code window for one address: the code is emailed (already, or now), typed, and checked. A wrong code keeps the window open.
  async function verifyEmail(address, alreadySent) {
    say(profileMsg, "");
    if (!alreadySent) { try { await api("POST", "/auth/emails/add", { email: address }); } catch (e) { return say(profileMsg, e.message, "err"); } }
    const outcome = await codeDialog.open({
      title: "Verify your email",
      email: address,
      note: "Once it's verified you can sign in with this address. Can't find the email? Check your spam folder.",
      resend: () => api("POST", "/auth/emails/add", { email: address }),
      verify: async code => {
        try { return await api("POST", "/auth/emails/verify", { email: address, code }); }
        catch (e) { if (!e.badCode) e.closeDialog = true; throw e; }
      },
    });
    if (outcome.ok) { emails = outcome.result.emails || emails; renderEmails(); return say(profileMsg, `${address} is verified. You can sign in with it now.`, "ok"); }
    if (outcome.error) return say(profileMsg, outcome.error.message, "err");
    say(profileMsg, `${address} isn't verified yet. Press Verify on it when you have the code.`);
  }

  $("email-add").addEventListener("click", () => busy($("email-add"), async () => {
    const address = emailInput.value.trim();
    if (!address) return say(profileMsg, "Type the email address you want to add first.", "err");
    say(profileMsg, "");
    try {
      const r = await api("POST", "/auth/emails/add", { email: address });
      emails = r.emails || emails; renderEmails(); emailInput.value = "";
      await verifyEmail(r.email || address, true);
    } catch (e) { say(profileMsg, e.message, "err"); }
  }));
  emailInput.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); $("email-add").click(); } });

  async function makePrimary(e) {
    say(profileMsg, "");
    try {
      const r = await api("POST", "/auth/emails/primary", { id: e.id });
      emails = r.emails || emails; renderEmails();
      say(profileMsg, `${r.primary || e.email} is now your primary email. I'll send my emails there.`, "ok");
    } catch (err) { say(profileMsg, err.message, "err"); }
  }
  async function removeEmail(e) {
    if (!confirm(`Remove ${e.email} from your account?${e.verified ? " You won't be able to sign in with it any more." : ""}`)) return;
    say(profileMsg, "");
    try { const r = await api("DELETE", `/auth/emails/${encodeURIComponent(e.id)}`); emails = r.emails || emails; renderEmails(); say(profileMsg, `${e.email} was removed.`, "ok"); }
    catch (err) { say(profileMsg, err.message, "err"); }
  }

  // Change password. Supabase emails a 6-digit code to the current address and the person types it into the full-screen code window
  // (js/codedialog.js); the code and the new password then go to the server together. Once a code has been accepted, the rest of
  // this session (this tab, until they sign out) doesn't ask again. If Supabase itself wants a fresh code, the window opens anyway.
  const codeDialog = window.agent1102CodeDialog;
  const newPassword = () => $("profile-password").value.trim(), newPasswordAgain = () => $("profile-password-confirm").value.trim();

  function checkNewPassword() {
    if (!newPassword()) { say(profileMsg, "Type your new password first.", "err"); return false; }
    if (newPassword() !== newPasswordAgain()) { say(profileMsg, newPasswordAgain() ? "The two passwords don't match. Please type them again." : "Type your new password a second time to confirm it.", "err"); return false; }
    return true;
  }
  const sendPasswordCode = () => api("POST", "/auth/password/code");
  // Some Supabase projects also want the OLD password to change it ("Require current password when updating"). The box is always there;
  // whatever is typed in it goes along with every password change, and once Supabase has asked for it, it can't be left empty.
  const currentPassword = () => $("profile-password-current").value;
  let currentNeeded = false; // set once Supabase has asked for it, after which it can't be left empty
  const currentPasswordShowing = () => currentNeeded;
  // (deviceToken + trustDevice: once the password is changed with an emailed code, this browser is remembered so it isn't asked for another code at its next sign-in)
  const passwordBody = extra => ({ password: newPassword(), confirmPassword: newPasswordAgain(), ...(currentPassword() ? { currentPassword: currentPassword() } : {}), deviceToken: agent1102Session.deviceToken(), trustDevice: agent1102Session.stay(), ...extra });
  function askForCurrentPassword(wasWrong) {
    currentNeeded = true;
    $("profile-password-current").scrollIntoView({ block: "center", behavior: "smooth" });
    $("profile-password-current").focus();
    say(profileMsg, wasWrong ? "That current password isn't right. Please try again." : "Please type your current password too, then press Change password again.", "err");
  }
  const passwordChanged = () => {
    resetPasswordForm();
    say(profileMsg, "Password changed. Your other devices were signed out.", "ok");
  };

  $("password-open").addEventListener("click", () => { say(profileMsg, ""); showPasswordForm(true); $("profile-password-current").focus(); });
  $("cancel-password").addEventListener("click", () => { resetPasswordForm(); say(profileMsg, ""); $("password-open").focus(); });
  $("password-form").addEventListener("keydown", e => { if (e.key === "Escape") { e.stopPropagation(); $("cancel-password").click(); } }); // Escape closes the boxes, not the whole window

  $("save-password").addEventListener("click", () => busy($("save-password"), async () => {
    if (!checkNewPassword()) return;
    if (currentPasswordShowing() && !currentPassword()) { say(profileMsg, "Type your current password first.", "err"); $("profile-password-current").focus(); return; }
    say(profileMsg, "");

    // already confirmed with a code in this session: just try. Supabase has the last word, and asks for a fresh code if it wants one.
    if (codeDialog.verifiedThisSession()) {
      try {
        await api("POST", "/auth/password", passwordBody());
        return passwordChanged();
      } catch (e) {
        if (e.needsCurrentPassword) return askForCurrentPassword(!!currentPassword());
        if (!e.needsCode) return say(profileMsg, e.message, "err");
        codeDialog.clearVerified();
      }
    }

    let sent;
    try { sent = await sendPasswordCode(); } catch (e) { return say(profileMsg, e.message, "err"); }
    const outcome = await codeDialog.open({
      title: "Confirm it's you",
      email: sent.sentTo,
      note: "This is to protect your account. You won't be asked again until your next sign-in.",
      resend: sendPasswordCode,
      // the code and the new password go together. A wrong code keeps the window open for another try; anything else (a password that's
      // too weak, say) closes it, and the reason shows here.
      verify: async code => {
        try { return await api("POST", "/auth/password", passwordBody({ code })); }
        catch (e) { if (!e.badCode) e.closeDialog = true; throw e; }
      },
    });
    if (outcome.ok) { codeDialog.markVerified(); return passwordChanged(); }
    if (outcome.error && outcome.error.needsCurrentPassword) return askForCurrentPassword(!!currentPassword());
    if (outcome.error) return say(profileMsg, outcome.error.message, "err");
    say(profileMsg, "Your password wasn't changed.");
  }));

  // ---------- Danger Zone ----------
  profileDelete.addEventListener("click", async () => {
    if (!confirm("Are you sure you want to delete your account? This can't be undone!")) return;
    if (!confirm("Last chance — all your chats will be permanently deleted too. Continue?")) return;
    try {
      await api("DELETE", "/auth/delete");
      localStorage.clear();
      closeSettings();
      showAuth();
    } catch (e) {
      showToast(agent1102Render.escapeHtml(e.message === GENERIC ? "I couldn't delete your account. Please try again." : e.message));
    }
  });
  // (Log out is wired in ui.js; it calls showAuth(), which closes this window.)

  // ---------- AI: written preferences ----------
  const talkBox = $("ai-talk"), aboutBox = $("ai-about"), aiMsg = $("ai-msg");
  let aiLoaded = false;

  // ---------- AI: your own AI key (any service the server lists) ----------
  const providerSel = $("ai-provider"), providerNote = $("ai-provider-note"), baseBox = $("ai-base-url"), modelBox = $("ai-model");
  const keyBox = $("ai-key"), keyMsg = $("ai-key-msg"), keyStatus = $("ai-key-status"), keyRemove = $("ai-key-remove"), keySteps = $("ai-key-steps");
  let providerList = [];         // the services GET /settings says are on offer (Groq first)
  let savedAi = { hasKey: false }; // what is saved for this person: which service, its last 4 characters, model, address (never the key itself)
  const providerById = id => providerList.find(p => p.id === id) || null;

  function fillProviders(list) {
    if (!Array.isArray(list) || !list.length) return;
    providerList = list;
    const keep = providerSel.value;
    providerSel.textContent = "";
    for (const p of list) {
      const o = document.createElement("option");
      o.value = p.id; o.textContent = p.name + (p.suggested ? " (suggested)" : "");
      providerSel.append(o);
    }
    providerSel.value = list.some(p => p.id === keep) ? keep : (list.find(p => p.suggested) || list[0]).id;
  }

  // the hints under the key boxes for whichever service is chosen
  function showProvider() {
    const p = providerById(providerSel.value);
    if (!p) return;
    const saved = savedAi.hasKey && savedAi.provider === p.id;
    keyBox.placeholder = saved ? "Paste a new key to replace the saved one" : (p.keyPlaceholder || "Paste your API key");
    modelBox.placeholder = p.needsBaseUrl ? "Model name (required)" : p.defaultModel ? `Model name (optional, default ${p.defaultModel})` : "Model name (optional)";
    baseBox.hidden = !p.needsBaseUrl;
    providerNote.textContent = p.note || "";
    keySteps.textContent = "";
    const step = (...nodes) => { const li = document.createElement("li"); li.append(...nodes); keySteps.append(li); };
    if (p.keyUrl) {
      const a = document.createElement("a");
      a.href = p.keyUrl; a.target = "_blank"; a.rel = "noopener noreferrer"; a.textContent = `${p.short}'s keys page`;
      step("Open ", a, " and sign in (or create a free account).");
    } else step("Sign in to your AI service and find the page where it lists your API keys.");
    step("Create a new key and copy the whole thing.");
    step("Paste it in the box above and press Save key.");
  }

  function showKeyStatus(ai) {
    const hasKey = !!(ai && ai.hasKey), unreadable = !!(ai && ai.unreadable);
    const p = ai && providerById(ai.provider);
    keyStatus.textContent = hasKey ? `Using your own ${p ? p.short : "AI"} key (ending in ${ai.last4})${ai.model ? `, model ${ai.model}` : ""}.`
      : unreadable ? "Your saved key can't be read any more, so the shared key is being used. Please paste your key again."
      : "Using the shared key.";
    keyStatus.classList.toggle("own", hasKey);
    keyRemove.hidden = !(hasKey || unreadable); // an unreadable key can still be removed
  }

  // puts the saved choice into the boxes (the key box itself is never filled: the key is not sent back)
  function showSavedAi(ai) {
    savedAi = ai || { hasKey: false };
    if ((savedAi.hasKey || savedAi.unreadable) && providerById(savedAi.provider)) providerSel.value = savedAi.provider;
    const same = savedAi.hasKey && providerSel.value === savedAi.provider;
    modelBox.value = same ? (savedAi.model || "") : "";
    baseBox.value = same ? (savedAi.baseUrl || "") : "";
    keyBox.value = "";
    showProvider();
    showKeyStatus(savedAi);
  }

  function applySettings(s, { fillText = true, syncKey = true } = {}) {
    fillProviders(s.providers);
    if (fillText) { talkBox.value = s.talkStyle || ""; aboutBox.value = s.aboutMe || ""; }
    if (syncKey) showSavedAi(s.ai);
    const off = !s.available;
    [$("ai-save"), $("ai-key-save")].forEach(b => { b.disabled = off; });
    if (off) say(aiMsg, "Saving preferences isn't set up on this server yet. The site owner needs to run supabase/settings.sql once.", "err");
    else if (!s.canStoreKey) say(keyMsg, "Saving a key isn't set up on this server yet. The site owner needs to set KEY_ENCRYPTION_SECRET.", "err");
  }

  async function loadAi() {
    loadMemories();
    if (aiLoaded) return;
    try {
      const s = await api("GET", "/settings");
      aiLoaded = true;
      applySettings(s);
    } catch (e) { say(aiMsg, e.message, "err"); }
  }

  $("ai-save").addEventListener("click", () => busy($("ai-save"), async () => {
    say(aiMsg, "");
    try {
      const s = await api("POST", "/settings/ai", { talkStyle: talkBox.value, aboutMe: aboutBox.value });
      applySettings(s, { fillText: false, syncKey: false });
      say(aiMsg, "Saved. The AI will follow these from your next message.", "ok");
    } catch (e) { say(aiMsg, e.message, "err"); }
  }));

  providerSel.addEventListener("change", () => {
    const same = savedAi.hasKey && providerSel.value === savedAi.provider;
    modelBox.value = same ? (savedAi.model || "") : "";
    baseBox.value = same ? (savedAi.baseUrl || "") : "";
    say(keyMsg, "");
    showProvider();
  });

  $("ai-key-save").addEventListener("click", () => busy($("ai-key-save"), async () => {
    say(keyMsg, "");
    const p = providerById(providerSel.value);
    if (!p) return say(keyMsg, "Choose an AI service first.", "err");
    const key = keyBox.value.trim(), model = modelBox.value.trim(), baseUrl = p.needsBaseUrl ? baseBox.value.trim() : "";
    // with no key typed, this only changes the model of the key that is already saved (same service, same address)
    const sameSaved = savedAi.hasKey && savedAi.provider === p.id && (!p.needsBaseUrl || savedAi.baseUrl === baseUrl);
    if (!key && !sameSaved) return say(keyMsg, `Paste your ${p.needsBaseUrl ? "" : p.short + " "}API key first.`, "err");
    if (key) say(keyMsg, `Checking your key with ${p.needsBaseUrl ? "your AI service" : p.short}...`);
    try {
      const s = await api("POST", "/settings/key", { provider: p.id, key, model, baseUrl });
      keyBox.value = ""; hidePasswords();
      applySettings(s, { fillText: false });
      say(keyMsg, key ? "Key saved. The AI now uses your own usage limits." : "Model saved.", "ok");
    } catch (e) { say(keyMsg, e.message, "err"); }
  }));

  keyRemove.addEventListener("click", () => busy(keyRemove, async () => {
    if (!confirm("Remove your key? The AI will go back to the shared key and its limits.")) return;
    say(keyMsg, "");
    try {
      const s = await api("DELETE", "/settings/key");
      applySettings(s, { fillText: false });
      say(keyMsg, "Your key was removed. The AI is using the shared key again.", "ok");
    } catch (e) { say(keyMsg, e.message, "err"); }
  }));

  // ---------- AI: saved memories (this replaces /memory, /remember and /forget) ----------
  const memList = $("memory-list"), memEmpty = $("memory-empty"), memToggle = $("memory-toggle");

  function renderMemories(d) {
    memToggle.checked = !!d.enabled;
    memList.textContent = "";
    for (const m of d.memories || []) {
      const li = document.createElement("li");
      const text = document.createElement("span");
      text.className = "mem-text";
      text.textContent = m.content; // text, never HTML: a memory can contain anything the person ever said
      const x = document.createElement("button");
      x.type = "button"; x.className = "mem-x"; x.title = "Forget this"; x.setAttribute("aria-label", "Forget this: " + m.content);
      x.innerHTML = '<i class="fa-solid fa-xmark"></i>';
      x.addEventListener("click", async () => {
        x.disabled = true;
        try { await api("DELETE", `/memory/${encodeURIComponent(m.id)}`); li.remove(); memEmpty.hidden = memList.children.length > 0; }
        catch (e) { x.disabled = false; showToast(agent1102Render.escapeHtml(e.message)); }
      });
      li.append(text, x);
      memList.append(li);
    }
    memEmpty.hidden = memList.children.length > 0;
    memEmpty.textContent = "Nothing saved yet. The AI picks up lasting facts as you chat.";
    $("memory-clear").disabled = memList.children.length === 0;
  }

  async function loadMemories() {
    try { renderMemories(await api("GET", "/memory")); }
    catch (e) { memList.textContent = ""; memEmpty.hidden = false; memEmpty.textContent = e.message; memToggle.disabled = true; $("memory-clear").disabled = true; }
  }

  memToggle.addEventListener("change", async () => {
    const wanted = memToggle.checked;
    try { await api("POST", "/prefs", { updates: { memory: wanted } }); }
    catch (e) { memToggle.checked = !wanted; showToast(agent1102Render.escapeHtml(e.message)); }
  });

  $("memory-clear").addEventListener("click", () => busy($("memory-clear"), async () => {
    if (!confirm("Delete everything the AI remembers about you? This can't be undone.")) return;
    try { await api("DELETE", "/memory"); await loadMemories(); showToast('<span class="toast-success">Memories cleared <i class="fa-solid fa-circle-check"></i></span>'); }
    catch (e) { showToast(agent1102Render.escapeHtml(e.message)); }
  }));

  $("style-reset").addEventListener("click", () => busy($("style-reset"), async () => {
    try { await api("POST", "/prefs", { command: "reset" }); showToast('<span class="toast-success">Learned style reset <i class="fa-solid fa-circle-check"></i></span>'); }
    catch (e) { showToast(agent1102Render.escapeHtml(e.message)); }
  }));

  // ---------- the old chat commands ----------
  const MOVED = /^\/(memory|remember|forget|style)\b/i;
  const isMovedCommand = text => MOVED.test(String(text || "").trim());

  // shown in the chat, never added to the conversation the AI sees
  function explainMovedCommand(text) {
    const user = window.addMsg("user", String(text).trim(), null, history.length);
    const box = $("input"); if (box) box.value = "";
    const ai = window.addMsg("ai", "Those commands moved into **Settings**. Tap your name at the bottom of the sidebar, then open **AI**. There you can tell me how to talk to you and what to know about you, see or delete what I've remembered, and add your own AI API key.", null, history.length);
    const retry = ai && ai.querySelector(".retry-btn"); if (retry) retry.remove();
    return { user, ai };
  }

  // ---------- reset when the account changes ----------
  window.agent1102Settings = {
    open: openSettings, close: closeSettings, isMovedCommand, explainMovedCommand,
    forgetEmails() { emails = []; emailList.textContent = ""; },
    forgetLoaded() { aiLoaded = false; talkBox.value = ""; aboutBox.value = ""; keyBox.value = ""; modelBox.value = ""; baseBox.value = ""; savedAi = { hasKey: false }; showKeyStatus(savedAi); showProvider(); say(aiMsg, ""); say(keyMsg, ""); },
  };
})();
