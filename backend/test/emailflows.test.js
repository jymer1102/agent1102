// The email flows in the page: sign-in / sign-up / forgot / reset modes, resend, the return from email links, and Settings'
// change-email and change-password (with a code). Plus the callback script every email link lands on.
// run:  node test/emailflows.test.js
"use strict";
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { bootApp } = require("./app-harness");

let passed = 0, failed = 0;
async function t(name, fn) { try { await fn(); passed++; console.log("  ok   " + name); } catch (e) { failed++; console.log("  FAIL " + name + "\n       " + (e && e.message)); } }
// the sign-in steps also carry this browser's device fields (checked by their own tests below); the older tests compare everything else
const noDev = ({ deviceToken, trustDevice, ...rest }) => rest;
async function withApp(opts, fn) {
  const app = await bootApp(opts);
  try { app.w.confirm = () => true; await fn(app); assert.deepStrictEqual(app.errors.map(e => String(e && e.message || e)), [], "the page reported script errors"); }
  finally { app.close(); }
}
const ok = json => ({ status: 200, json });
const bad = (status, json) => ({ status, json: typeof json === "string" ? { error: json } : json });
const txt = el => el.textContent.replace(/\s+/g, " ").trim();
const callsTo = (app, p, method) => app.calls.filter(c => c.path === p && (!method || c.method === method));
const shown = el => el.style.display !== "none" && !el.hidden;
const fill = (app, sel, v) => { app.$(sel).value = v; };
const signedOut = (extra = {}) => ({ signedOut: true, ...extra });
// the full-screen code window: its six boxes, and typing into them like a person (each digit fires an input event; the sixth sends the code)
const digitBoxes = app => [...app.w.document.querySelectorAll("#code-dialog .code-digit")];
const dialogOpen = app => { const d = app.w.document.getElementById("code-dialog"); return !!d && !d.hidden; };
const typeDigits = (app, digits) => [...digits].forEach((ch, i) => { const b = digitBoxes(app)[i]; b.value = ch; b.dispatchEvent(new app.w.Event("input", { bubbles: true })); });
const BANNED_TEXT = "This account has been banned or suspended, so it can't be used right now. If you think this is a mistake, please contact the site owner.";
// a real-looking access token (JWT with an expiry an hour away), like the one a reset-password link carries
const b64url = o => Buffer.from(JSON.stringify(o)).toString("base64url");
const RECOVERY_TOKEN = `${b64url({ alg: "HS256" })}.${b64url({ sub: "u1", exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;
const RECOVERY = JSON.stringify({ a: RECOVERY_TOKEN, r: "RECOVERY-REFRESH" });
const SESSION = { session: { access_token: RECOVERY_TOKEN, refresh_token: "RT-NEW" }, user: { id: "u9", user_metadata: { name: "Nia" } } };

(async () => {
  console.log("sign-in screen modes");
  await t("starts as plain sign-in: no confirm box, 'Forgot password?' offered, nothing about resending yet", () => withApp(signedOut(), async app => {
    assert(shown(app.$("#auth-forgot")) && !shown(app.$("#auth-confirm-wrap")) && !shown(app.$("#auth-resend")));
    assert.strictEqual(txt(app.$("#auth-submit")), "Sign In");
    assert(shown(app.$("#auth-social")) && shown(app.$("#auth-stay-label")));
  }));
  await t("sign-up adds first and last name, phone and confirm-password; going back to sign-in removes them", () => withApp(signedOut(), async app => {
    app.$("#auth-toggle").click();
    assert(shown(app.$("#auth-name-row")) && shown(app.$("#auth-first")) && shown(app.$("#auth-last")) && shown(app.$("#auth-phone")) && shown(app.$("#auth-confirm-wrap")));
    assert(!shown(app.$("#auth-forgot")), "no 'Forgot password?' while creating an account");
    assert.strictEqual(txt(app.$("#auth-submit")), "Sign Up"); assert.strictEqual(app.$("#auth-password").autocomplete, "new-password");
    app.$("#auth-toggle").click();
    assert(!shown(app.$("#auth-name-row")) && !shown(app.$("#auth-confirm-wrap")) && shown(app.$("#auth-forgot")));
    assert.strictEqual(app.$("#auth-password").autocomplete, "current-password");
  }));
  await t("sign-up: the two passwords must match; nothing is sent until they do, and the request carries the confirmation", () => withApp(signedOut({ routes: { "/auth/signup": b => ok({ session: null, needsConfirmation: true }) } }), async app => {
    app.$("#auth-toggle").click();
    fill(app, "#auth-first", "Nia"); fill(app, "#auth-last", "Park"); fill(app, "#auth-email", "nia@x.co"); fill(app, "#auth-password", "longenough1");
    app.$("#auth-submit").click(); await app.sleep(30);
    assert(/second time/.test(txt(app.$("#auth-error"))), "asks for the confirmation"); assert.strictEqual(callsTo(app, "/auth/signup").length, 0);
    fill(app, "#auth-confirm", "different"); app.$("#auth-submit").click(); await app.sleep(30);
    assert(/don't match/.test(txt(app.$("#auth-error")))); assert.strictEqual(callsTo(app, "/auth/signup").length, 0);
    fill(app, "#auth-confirm", "longenough1"); app.$("#auth-submit").click(); await app.sleep(50);
    assert.deepStrictEqual(noDev(callsTo(app, "/auth/signup")[0].body), { email: "nia@x.co", password: "longenough1", confirmPassword: "longenough1", name: "Nia Park", firstName: "Nia", lastName: "Park", preferredName: "", phone: "" });
  }));
  await t("sign-up needs BOTH a first and a last name: with one missing nothing is sent and the message says so", () => withApp(signedOut({ routes: { "/auth/signup": () => ok({ session: null, needsConfirmation: true }) } }), async app => {
    app.$("#auth-toggle").click();
    fill(app, "#auth-first", "Nia"); fill(app, "#auth-email", "nia@x.co"); fill(app, "#auth-password", "longenough1"); fill(app, "#auth-confirm", "longenough1");
    app.$("#auth-submit").click(); await app.sleep(30);
    assert(/first name, last name/.test(txt(app.$("#auth-error"))), txt(app.$("#auth-error"))); assert.strictEqual(callsTo(app, "/auth/signup").length, 0);
  }));
  await t("after sign-up: says a confirmation email was sent, in green, offers to resend it, and opens the 6-digit code window for that address", () => withApp(signedOut({ routes: { "/auth/signup": () => ok({ session: null, needsConfirmation: true }) } }), async app => {
    app.$("#auth-toggle").click();
    fill(app, "#auth-first", "Nia"); fill(app, "#auth-last", "Park"); fill(app, "#auth-email", "nia@x.co"); fill(app, "#auth-password", "longenough1"); fill(app, "#auth-confirm", "longenough1");
    app.$("#auth-submit").click(); await app.sleep(50);
    assert(/confirmation email to nia@x\.co/.test(txt(app.$("#auth-error"))), txt(app.$("#auth-error")));
    assert(app.$("#auth-error").classList.contains("info"), "good news is green, not red");
    assert(shown(app.$("#auth-resend")));
    assert(dialogOpen(app) && digitBoxes(app).length === 6 && /nia@x\.co/.test(txt(app.w.document.getElementById("code-dialog-text"))), "the code window is open with six boxes");
  }));
  await t("signing in with an unconfirmed email shows the message and offers to resend; an ordinary wrong password does not", () => withApp(signedOut({ routes: { "/auth/login": b => b.password === "unconfirmed" ? bad(400, { error: "Please confirm your email first. Check your inbox for the link.", needsConfirmation: true }) : bad(400, "That email or password isn't right. Please try again.") } }), async app => {
    fill(app, "#auth-email", "nia@x.co"); fill(app, "#auth-password", "unconfirmed"); app.$("#auth-submit").click(); await app.sleep(40);
    assert(/confirm your email/.test(txt(app.$("#auth-error")))); assert(shown(app.$("#auth-resend")));
    fill(app, "#auth-password", "wrong"); app.$("#auth-submit").click(); await app.sleep(40);
    assert(!shown(app.$("#auth-resend")), "a wrong password is not an email problem");
  }));
  await t("resend: asks for the email first, then sends it once and holds the button for a while", () => withApp(signedOut({ routes: { "/auth/resend": () => ok({ ok: true, message: "If there's an account for that email, I've sent it a message." }) } }), async app => {
    app.$("#auth-resend").hidden = false;
    app.$("#auth-resend").click(); await app.sleep(20);
    assert(/Type your email/.test(txt(app.$("#auth-error")))); assert.strictEqual(callsTo(app, "/auth/resend").length, 0);
    fill(app, "#auth-email", "nia@x.co"); app.$("#auth-resend").click(); await app.sleep(40);
    assert.deepStrictEqual(callsTo(app, "/auth/resend")[0].body, { email: "nia@x.co" });
    assert(/I've sent it a message/.test(txt(app.$("#auth-error")))); assert(app.$("#auth-error").classList.contains("info"));
    assert.strictEqual(app.$("#auth-resend").disabled, true, "no hammering the button");
  }));

  console.log("\nForgot password");
  await t("'Forgot password?' shows just the email box and a 'Send reset link' button; 'Back to sign in' returns", () => withApp(signedOut(), async app => {
    fill(app, "#auth-email", "nia@x.co"); app.$("#auth-forgot").click();
    assert.strictEqual(txt(app.$("#auth-subtitle")), "Reset your password"); assert.strictEqual(txt(app.$("#auth-submit")), "Send reset link");
    assert(shown(app.$("#auth-email")) && !shown(app.$("#auth-password-wrap")) && !shown(app.$("#auth-confirm-wrap")) && !shown(app.$("#auth-social")) && !shown(app.$("#auth-stay-label")) && !shown(app.$("#auth-forgot")));
    assert.strictEqual(app.$("#auth-email").value, "nia@x.co", "the address they already typed is kept");
    assert.strictEqual(txt(app.$("#auth-toggle")), "Back to sign in");
    app.$("#auth-toggle").click();
    assert.strictEqual(txt(app.$("#auth-submit")), "Sign In"); assert(shown(app.$("#auth-password-wrap")) && shown(app.$("#auth-social")));
  }));
  await t("sending the link: needs an email, sends it, shows the same friendly answer in green; a limit shows in red", () => withApp(signedOut({ routes: { "/auth/forgot": b => b.email === "limited@x.co" ? bad(429, "A lot of emails have gone out lately. Please wait a few minutes and try again.") : ok({ ok: true, message: "If there's an account for that email, I've sent it a message. It can take a minute, and it may land in your spam folder." }) } }), async app => {
    app.$("#auth-forgot").click(); app.$("#auth-submit").click(); await app.sleep(20);
    assert(/Please type the email/.test(txt(app.$("#auth-error")))); assert.strictEqual(callsTo(app, "/auth/forgot").length, 0);
    fill(app, "#auth-email", "nia@x.co"); app.$("#auth-submit").click(); await app.sleep(40);
    assert.deepStrictEqual(callsTo(app, "/auth/forgot")[0].body, { email: "nia@x.co" });
    assert(/spam folder/.test(txt(app.$("#auth-error"))) && app.$("#auth-error").classList.contains("info"));
    assert.strictEqual(txt(app.$("#auth-submit")), "Send reset link", "the button is usable again");
    fill(app, "#auth-email", "limited@x.co"); app.$("#auth-submit").click(); await app.sleep(40);
    assert(/wait a few minutes/.test(txt(app.$("#auth-error")))); assert(!app.$("#auth-error").classList.contains("info"));
  }));

  console.log("\nComing back from a reset-password link");
  await t("opens on 'Choose a new password' with only the two password boxes, and tidies the address bar", () => withApp({ url: "http://localhost/?reset=1", session: { agent1102_recovery: RECOVERY } }, async app => {
    assert.strictEqual(app.w.location.search, "", "?reset=1 is removed");
    assert.strictEqual(txt(app.$("#auth-subtitle")), "Choose a new password"); assert.strictEqual(txt(app.$("#auth-submit")), "Save new password");
    assert(!shown(app.$("#auth-email")) && shown(app.$("#auth-password-wrap")) && shown(app.$("#auth-confirm-wrap")) && !shown(app.$("#auth-social")) && !shown(app.$("#auth-toggle")) && !shown(app.$("#auth-forgot")));
    assert.strictEqual(app.$("#app").style.display, "none", "even if they happened to be signed in already, the new password comes first");
    assert.strictEqual(app.$("#auth-screen").style.display, "flex");
  }));
  await t("both boxes must match and be filled; nothing is sent otherwise", () => withApp({ url: "http://localhost/?reset=1", session: { agent1102_recovery: RECOVERY } }, async app => {
    app.$("#auth-submit").click(); await app.sleep(20); assert(/type your new password/.test(txt(app.$("#auth-error"))));
    fill(app, "#auth-password", "brandnew123"); fill(app, "#auth-confirm", "brandnew124"); app.$("#auth-submit").click(); await app.sleep(20);
    assert(/don't match/.test(txt(app.$("#auth-error")))); assert.strictEqual(callsTo(app, "/auth/password").length, 0);
  }));
  await t("saving: the new password goes with the LINK's login (not a code), then they are signed in and told", () => withApp({ url: "http://localhost/?reset=1", session: { agent1102_recovery: RECOVERY }, routes: { "/auth/password": () => ok({ ok: true }) } }, async app => {
    fill(app, "#auth-password", "brandnew123"); fill(app, "#auth-confirm", "brandnew123"); app.$("#auth-submit").click(); await app.sleep(120);
    const call = callsTo(app, "/auth/password", "POST")[0];
    assert.deepStrictEqual(noDev(call.body), { password: "brandnew123", confirmPassword: "brandnew123" }, "no code: opening the link was the confirmation");
    assert.strictEqual(call.headers.Authorization, `Bearer ${RECOVERY_TOKEN}`);
    assert.strictEqual(app.w.localStorage.getItem("agent1102_token"), RECOVERY_TOKEN, "now a normal sign-in");
    assert.strictEqual(app.w.localStorage.getItem("agent1102_refresh_token"), "RECOVERY-REFRESH");
    assert.strictEqual(app.w.sessionStorage.getItem("agent1102_recovery"), null, "the one-time login is used up");
    assert.notStrictEqual(app.$("#app").style.display, "none"); assert.strictEqual(app.$("#auth-screen").style.display, "none");
    assert(/Password changed/.test(app.w.document.body.textContent));
    assert.strictEqual(txt(app.$("#auth-submit")), "Sign In", "the sign-in screen is back to normal for next time");
  }));
  await t("a link that turned out to be expired sends them to ask for a new one; a rejected password shows the reason", () => withApp({ url: "http://localhost/?reset=1", session: { agent1102_recovery: RECOVERY }, routes: { "/auth/password": b => b.password === "short" ? bad(400, "That password is too short. Please use at least 6 characters.") : bad(401, "Your session expired. Please sign in again.") } }, async app => {
    fill(app, "#auth-password", "short"); fill(app, "#auth-confirm", "short"); app.$("#auth-submit").click(); await app.sleep(40);
    assert(/too short/.test(txt(app.$("#auth-error")))); assert.strictEqual(txt(app.$("#auth-submit")), "Save new password", "can try again");
    fill(app, "#auth-password", "longenough1"); fill(app, "#auth-confirm", "longenough1"); app.$("#auth-submit").click(); await app.sleep(40);
    assert.strictEqual(txt(app.$("#auth-subtitle")), "Reset your password"); assert(/expired or was already used/.test(txt(app.$("#auth-error"))));
    assert.strictEqual(app.w.sessionStorage.getItem("agent1102_recovery"), null);
  }));
  await t("?reset=1 with no saved link login (opened twice, or in another browser) says so and offers a fresh link", () => withApp(signedOut({ url: "http://localhost/?reset=1" }), async app => {
    assert.strictEqual(txt(app.$("#auth-subtitle")), "Reset your password"); assert(/expired or was already used/.test(txt(app.$("#auth-error"))));
    assert.strictEqual(app.w.location.search, "");
  }));

  console.log("\nNotices after the other email links");
  await t("signed in after confirming the sign-up email: a toast, and the address bar is tidied", () => withApp({ url: "http://localhost/?notice=confirmed" }, async app => {
    await app.sleep(50); assert(/email is confirmed/.test(app.w.document.body.textContent)); assert.strictEqual(app.w.location.search, "");
  }));
  await t("an email change that was confirmed: a toast", () => withApp({ url: "http://localhost/?notice=email_changed" }, async app => { await app.sleep(50); assert(/email address was changed/.test(app.w.document.body.textContent)); }));
  await t("the first of the two links for a secure email change says to open the other one (signed out: a green message)", () => withApp(signedOut({ url: "http://localhost/?notice=email_pending" }), async app => {
    assert(/OTHER address/.test(txt(app.$("#auth-error")))); assert(app.$("#auth-error").classList.contains("info"));
  }));
  await t("an old or used link: a red message, and the resend option is there", () => withApp(signedOut({ url: "http://localhost/?notice=link_invalid" }), async app => {
    assert(/expired or was already used/.test(txt(app.$("#auth-error")))); assert(!app.$("#auth-error").classList.contains("info")); assert(shown(app.$("#auth-resend")));
  }));
  await t("an unknown notice does nothing (nobody can put their own words on the page through the address)", () => withApp(signedOut({ url: "http://localhost/?notice=<b>hi</b>" }), async app => { assert.strictEqual(txt(app.$("#auth-error")), ""); }));
  await t("the Discord/GitHub failure message still works", () => withApp(signedOut({ url: "http://localhost/?error=oauth_failed" }), async app => { assert(/That sign-in didn't work/.test(txt(app.$("#auth-error")))); }));

  console.log("\nSettings: change email");
  const openProfile = async app => { app.$("#settings-btn").click(); await app.sleep(30); };
  await t("adding an email sends a confirmation link and shows 'waiting for confirmation', without changing the main email", () => withApp({ routes: { "/profile": () => ok({ profile: { name: "Sam", email: "sam@x.co" } }), "/auth/email/change": b => ok({ pendingEmail: b.email, currentEmail: "sam@x.co" }) } }, async app => {
    await openProfile(app);
    assert(!shown(app.$("#profile-email-pending")));
    app.$("#save-email").click(); await app.sleep(20);
    assert(/Type the email address you want to add/.test(txt(app.$("#profile-msg")))); assert.strictEqual(callsTo(app, "/auth/email/change").length, 0);
    fill(app, "#profile-email", "new@x.co"); app.$("#save-email").click(); await app.sleep(40);
    assert.deepStrictEqual(callsTo(app, "/auth/email/change")[0].body, { email: "new@x.co" });
    assert(shown(app.$("#profile-email-pending")) && txt(app.$("#profile-email-pending-address")) === "new@x.co");
    assert.strictEqual(txt(app.$("#profile-email-current")), "sam@x.co", "still the old one until the link is opened");
    assert(/confirmation link to new@x\.co/.test(txt(app.$("#profile-msg")))); assert(app.$("#profile-msg").classList.contains("ok"));
    assert.strictEqual(app.$("#profile-email").value, "");
  }));
  await t("an address that can't be added shows the server's reason, and nothing is shown as waiting", () => withApp({ routes: { "/profile": () => ok({ profile: { name: "Sam", email: "sam@x.co" } }), "/auth/email/change": b => b.email === "taken@x.co" ? bad(400, "That email address is already used by another account.") : bad(503, "I couldn't confirm that address, so I didn't add it. The site owner needs to turn on email confirmation in Supabase.") } }, async app => {
    await openProfile(app);
    fill(app, "#profile-email", "taken@x.co"); app.$("#save-email").click(); await app.sleep(40);
    assert(/used by another account/.test(txt(app.$("#profile-msg")))); assert(app.$("#profile-msg").classList.contains("err"));
    fill(app, "#profile-email", "instant@x.co"); app.$("#save-email").click(); await app.sleep(40);
    assert(/turn on email confirmation/.test(txt(app.$("#profile-msg")))); assert(!shown(app.$("#profile-email-pending")));
    assert.strictEqual(txt(app.$("#profile-email-current")), "sam@x.co", "the main email isn't touched");
  }));
  const emailRoutes = {
    "/auth/emails": () => ok({ available: true, emails: [{ email: "sam@x.co", primary: true, verified: true }, { email: "work@x.co", primary: false, verified: true }, { email: "new@x.co", primary: false, verified: false }] }),
    "/auth/email/change": () => ok({ pendingEmail: "later@x.co" }),
  };
  await t("Settings lists the account's emails: main, confirmed and waiting; extras can be removed (the main one can't), and the list follows", () => withApp({ routes: emailRoutes }, async app => {
    await openProfile(app);
    const items = [...app.w.document.querySelectorAll("#email-list .email-item")];
    assert.deepStrictEqual(items.map(li => [txt(li.querySelector(".email-addr")), txt(li.querySelector(".email-tag"))]), [["sam@x.co", "Main"], ["work@x.co", "Confirmed"], ["new@x.co", "Waiting for confirmation"]]);
    assert(items[2].querySelector(".email-tag").classList.contains("waiting"));
    assert.deepStrictEqual(items.map(li => !!li.querySelector(".email-remove")), [false, true, true], "no Remove on the main email");
    // removing one
    emailRoutes["/auth/emails"] = (b, opts) => opts && opts.method === "DELETE" ? ok({ emails: [{ email: "sam@x.co", primary: true, verified: true }, { email: "new@x.co", primary: false, verified: false }] }) : ok({ available: true, emails: [] });
    items[1].querySelector(".email-remove").click(); await app.sleep(50);
    assert.deepStrictEqual(callsTo(app, "/auth/emails", "DELETE")[0].body, { email: "work@x.co" });
    assert.deepStrictEqual([...app.w.document.querySelectorAll("#email-list .email-addr")].map(txt), ["sam@x.co", "new@x.co"]);
    assert(/work@x\.co was removed/.test(txt(app.$("#profile-msg")))); assert(app.$("#profile-msg").classList.contains("ok"));
    // the list can't hold HTML from an address
    emailRoutes["/auth/emails"] = () => ok({ available: true, emails: [{ email: "<img src=x onerror=alert(1)>@x.co", primary: true, verified: true }] });
    app.$("#save-email").click(); fill(app, "#profile-email", "later@x.co"); app.$("#save-email").click(); await app.sleep(60);
    assert.strictEqual(app.w.document.querySelectorAll("#email-list img").length, 0, "shown as text, never as markup");
  }));
  await t("a change still waiting is shown when Settings opens after a page reload", () => withApp({ routes: { "/profile": () => ok({ profile: { name: "Sam", email: "sam@x.co", pendingEmail: "later@x.co" } }) } }, async app => {
    await openProfile(app);
    assert(shown(app.$("#profile-email-pending")) && txt(app.$("#profile-email-pending-address")) === "later@x.co");
  }));

  await t("'Make main' is offered only on confirmed extra emails; it asks for a code sent to the CURRENT main email, and only then switches", () => {
    const list = main => [{ email: "sam@x.co", primary: main === "sam@x.co", verified: true }, { email: "work@x.co", primary: main === "work@x.co", verified: true }, { email: "wait@x.co", primary: false, verified: false }];
    let sentCount = 0;
    const routes = {
      "/profile": () => ok({ profile: { name: "Sam", email: "sam@x.co" } }),
      "/auth/emails": () => ok({ available: true, emails: list("sam@x.co") }),
      "/auth/emails/main/code": () => { sentCount++; return ok({ ok: true, sentTo: "s**@x.co" }); },
      "/auth/emails/main": b => b.code === "123456" ? ok({ ok: true, main: b.email, emails: list(b.email) }) : bad(400, { error: "That code isn't right, or it has expired. Please try again.", badCode: true }),
    };
    return withApp({ routes }, async app => {
      await openProfile(app);
      const mains = [...app.w.document.querySelectorAll("#email-list .email-item")].map(li => !!li.querySelector(".email-make-main"));
      assert.deepStrictEqual(mains, [false, true, false], "not on the main email, not on one still waiting");
      app.w.document.querySelector(".email-make-main").click(); await app.sleep(60);
      assert(dialogOpen(app), "the code window opens"); assert.strictEqual(sentCount, 1);
      assert(/s\*\*@x\.co/.test(app.$("#code-dialog").textContent), "the window says where the code went (masked)");
      assert(/sign-in codes and password resets will go to work@x\.co/.test(app.$("#code-dialog").textContent), "and what is about to change");
      typeDigits(app, "000000"); await app.sleep(60);
      assert(dialogOpen(app), "a wrong code keeps the window open for another try"); assert.strictEqual(callsTo(app, "/auth/emails/main").length, 1);
      typeDigits(app, "123456"); await app.sleep(80);
      assert(!dialogOpen(app));
      assert.deepStrictEqual(callsTo(app, "/auth/emails/main").at(-1).body, { email: "work@x.co", code: "123456" });
      assert.deepStrictEqual([...app.w.document.querySelectorAll("#email-list .email-item")].map(li => [txt(li.querySelector(".email-addr")), txt(li.querySelector(".email-tag"))]).slice(0, 2), [["sam@x.co", "Confirmed"], ["work@x.co", "Main"]]);
      assert.strictEqual(txt(app.$("#profile-email-current")), "work@x.co", "the main email shown at the top follows");
      assert(/work@x\.co is now your main email/.test(txt(app.$("#profile-msg")))); assert(app.$("#profile-msg").classList.contains("ok"));
    });
  });
  await t("if the code can't be sent, nothing opens and the reason shows; closing the window changes nothing", () => withApp({ routes: {
    "/auth/emails": () => ok({ available: true, emails: [{ email: "sam@x.co", primary: true, verified: true }, { email: "work@x.co", primary: false, verified: true }] }),
    "/auth/emails/main/code": () => bad(429, { error: "I just sent a code. Please wait a minute before asking for another." }),
  } }, async app => {
    await openProfile(app); app.w.document.querySelector(".email-make-main").click(); await app.sleep(60);
    assert(!dialogOpen(app)); assert(/Please wait a minute/.test(txt(app.$("#profile-msg")))); assert(app.$("#profile-msg").classList.contains("err"));
    assert.strictEqual(callsTo(app, "/auth/emails/main").length, 0);
  }));

  console.log("\nSettings: the password boxes appear when 'Change password' is pressed");
  await t("at first only a Change password button shows; pressing it reveals the three boxes and Save / Cancel", () => withApp({}, async app => {
    await openProfile(app);
    const open = app.$("#show-password-form"), form = app.$("#password-form");
    assert.strictEqual(txt(open), "Change password"); assert(shown(open) && form.hidden, "boxes hidden at first");
    assert.strictEqual(open.getAttribute("aria-expanded"), "false");
    assert(form.contains(app.$("#profile-password-current")) && form.contains(app.$("#profile-password")) && form.contains(app.$("#profile-password-confirm")) && form.contains(app.$("#save-password")) && form.contains(app.$("#cancel-password")));
    open.click(); await app.sleep(10);
    assert(!form.hidden && !shown(open), "boxes shown, button gone"); assert.strictEqual(open.getAttribute("aria-expanded"), "true");
    assert.strictEqual(app.w.document.activeElement, app.$("#profile-password-current"), "the first box is ready to type in");
    assert.strictEqual(txt(app.$("#save-password")), "Save new password");
  }));
  await t("Cancel hides the boxes again and forgets what was typed; closing and reopening Settings starts hidden too", () => withApp({}, async app => {
    await openProfile(app); app.$("#show-password-form").click();
    fill(app, "#profile-password", "newpassword1"); fill(app, "#profile-password-confirm", "newpassword1"); fill(app, "#profile-password-current", "oldpassword1");
    app.$("#cancel-password").click(); await app.sleep(10);
    assert(app.$("#password-form").hidden && shown(app.$("#show-password-form")));
    for (const id of ["#profile-password", "#profile-password-confirm", "#profile-password-current"]) assert.strictEqual(app.$(id).value, "", id);
    assert.strictEqual(callsTo(app, "/auth/password").length + callsTo(app, "/auth/password/code").length, 0, "nothing was sent");
    app.$("#show-password-form").click(); app.w.document.dispatchEvent(new app.w.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await app.sleep(20);
    await openProfile(app);
    assert(app.$("#password-form").hidden, "hidden again after reopening");
  }));

  console.log("\nthe Access revoked page");
  const revokedShown = app => app.$("#revoked-screen").style.display !== "none";
  const SUSPENDED = { status: "suspended", until: new Date(Date.now() + 3 * 864e5).toISOString(), since: new Date().toISOString(), reason: "Spamming other users" };
  const fillSignIn = async app => { fill(app, "#auth-email", "nia@x.co"); fill(app, "#auth-password", "longenough1"); app.$("#auth-submit").click(); await app.sleep(60); };
  await t("it isn't there until needed", () => withApp(signedOut(), async app => { assert(!revokedShown(app)); }));
  await t("password right, then the emailed code, THEN the page says suspended, for how long, and why; nothing is saved", () => withApp(signedOut({ routes: {
    "/auth/login": () => ok({ needsDeviceVerification: true, email: "nia@x.co" }), "/auth/verify-code": () => ok({ revoked: SUSPENDED }) } }), async app => {
    await fillSignIn(app);
    assert(dialogOpen(app) && !revokedShown(app), "the code is asked for first and nothing is revealed yet");
    typeDigits(app, "123456"); await app.sleep(80);
    assert(!dialogOpen(app)); assert(revokedShown(app));
    assert.strictEqual(txt(app.$("#revoked-title")), "Access revoked"); assert.strictEqual(txt(app.$("#revoked-headline")), "Your account has been suspended.");
    assert.strictEqual(txt(app.$("#revoked-kind")), "Suspended"); assert(/^3 days, until .+ \(3 days left\)$/.test(txt(app.$("#revoked-duration"))), txt(app.$("#revoked-duration")));
    assert.strictEqual(txt(app.$("#revoked-reason")), "Spamming other users");
    assert.strictEqual(app.w.localStorage.getItem("agent1102_token"), null, "no session was kept");
  }));
  await t("a ban says banned and permanent; with no reason it says none was given; the reason is shown as text, never as markup", () => withApp(signedOut({ routes: {
    "/auth/login": () => ok({ revoked: { status: "banned", until: null, reason: "<img src=x onerror=alert(1)> **bold**" } }) } }), async app => {
    await fillSignIn(app);
    assert(revokedShown(app)); assert.strictEqual(txt(app.$("#revoked-headline")), "Your account has been banned."); assert.strictEqual(txt(app.$("#revoked-kind")), "Banned");
    assert(/Permanent/.test(txt(app.$("#revoked-duration")))); assert.strictEqual(txt(app.$("#revoked-reason")), "<img src=x onerror=alert(1)> **bold**");
    assert.strictEqual(app.w.document.querySelectorAll("#revoked-screen img").length, 0);
    app.w.agent1102Revoked.show({ status: "banned", until: null, reason: "" });
    assert.strictEqual(txt(app.$("#revoked-reason")), "No reason was given.");
  }));
  await t("already signed in when it happens: the next answer from the server signs them out and shows the page with the same details", () => withApp({ routes: { "/some/api": () => bad(403, { error: BANNED_TEXT, code: "user_banned", revoked: SUSPENDED }) } }, async app => {
    await app.w.fetch("/some/api"); await app.sleep(60);
    assert(revokedShown(app)); assert.strictEqual(txt(app.$("#revoked-reason")), "Spamming other users");
    assert.strictEqual(app.w.localStorage.getItem("agent1102_token"), null);
    assert.strictEqual(txt(app.$("#auth-error")), "", "the plain banned message isn't shown as well");
  }));
  await t("'Back to sign in' closes the page and lands on the sign-in form", () => withApp(signedOut({ routes: { "/auth/login": () => ok({ revoked: SUSPENDED }) } }), async app => {
    await fillSignIn(app); assert(revokedShown(app));
    app.$("#revoked-back").click(); await app.sleep(10);
    assert(!revokedShown(app)); assert(shown(app.$("#auth-screen")));
  }));
  await t("an account Supabase itself banned (no details known) still gets the plain banned message, as before", () => withApp(signedOut({ routes: { "/auth/login": () => bad(403, { error: BANNED_TEXT, code: "user_banned" }) } }), async app => {
    await fillSignIn(app); assert(!revokedShown(app)); assert.strictEqual(txt(app.$("#auth-error")), BANNED_TEXT);
  }));

  console.log("\nSettings: change password with an emailed 6-digit code (full-screen window)");
  const pwRoutes = (over = {}) => ({ "/auth/password/code": () => ok({ ok: true, sentTo: "s**@x.co" }), "/auth/password": () => ok({ ok: true }), ...over });
  const readyToChange = async app => { await openProfile(app); app.$("#show-password-form").click(); fill(app, "#profile-password", "newpassword1"); fill(app, "#profile-password-confirm", "newpassword1"); };
  await t("it needs both boxes to match; nothing is emailed until they do; then the code window opens with six boxes and the masked address", () => withApp({ routes: pwRoutes() }, async app => {
    await openProfile(app);
    assert(!dialogOpen(app));
    app.$("#save-password").click(); await app.sleep(20); assert(/new password first/.test(txt(app.$("#profile-msg"))));
    fill(app, "#profile-password", "newpassword1"); app.$("#save-password").click(); await app.sleep(20); assert(/second time/.test(txt(app.$("#profile-msg"))));
    fill(app, "#profile-password-confirm", "different"); app.$("#save-password").click(); await app.sleep(20); assert(/don't match/.test(txt(app.$("#profile-msg"))));
    assert.strictEqual(callsTo(app, "/auth/password/code").length, 0, "no email was sent");
    assert(!dialogOpen(app));
    fill(app, "#profile-password-confirm", "newpassword1"); app.$("#save-password").click(); await app.sleep(40);
    assert.strictEqual(callsTo(app, "/auth/password/code").length, 1);
    assert(dialogOpen(app) && digitBoxes(app).length === 6);
    assert(/s\*\*@x\.co/.test(txt(app.w.document.getElementById("code-dialog-text"))), "masked address shown");
    assert.strictEqual(callsTo(app, "/auth/password").length, 0, "the password is NOT changed yet");
  }));
  await t("typing the sixth digit sends the code with both passwords; success closes the window, empties the boxes and says so", () => withApp({ routes: pwRoutes() }, async app => {
    await readyToChange(app); app.$("#save-password").click(); await app.sleep(40);
    typeDigits(app, "12345"); await app.sleep(20);
    assert.strictEqual(callsTo(app, "/auth/password").length, 0, "five digits are not sent");
    typeDigits(app, "123456"); await app.sleep(40);
    assert.deepStrictEqual(noDev(callsTo(app, "/auth/password")[0].body), { password: "newpassword1", confirmPassword: "newpassword1", code: "123456" });
    for (const id of ["#profile-password", "#profile-password-confirm"]) assert.strictEqual(app.$(id).value, "", id + " cleared");
    assert(!dialogOpen(app)); assert(/Password changed/.test(txt(app.$("#profile-msg")))); assert(app.$("#profile-msg").classList.contains("ok"));
    assert(app.w.agent1102CodeDialog.verifiedThisSession(), "remembered for this session");
    assert(app.$("#password-form").hidden && shown(app.$("#show-password-form")), "back to just the Change password button");
  }));
  await t("a wrong code keeps the window open with the reason, shakes, empties the boxes and keeps what was typed; 'Send a new code' asks for another", () => withApp({ routes: pwRoutes({ "/auth/password": () => bad(400, { error: "That code isn't right, or it has expired. Check your newest email, or ask for a new code.", badCode: true }) }) }, async app => {
    app.w.agent1102CodeDialog.cooldownMs = 0;
    await readyToChange(app); app.$("#save-password").click(); await app.sleep(40);
    typeDigits(app, "000000"); await app.sleep(40);
    assert(dialogOpen(app), "still open");
    assert(/isn't right/.test(txt(app.w.document.getElementById("code-dialog-error"))));
    assert(app.w.document.getElementById("code-boxes").classList.contains("error") && app.w.document.getElementById("code-boxes").classList.contains("shake"));
    assert(digitBoxes(app).every(b => b.value === ""), "boxes emptied for the next try");
    assert.strictEqual(app.w.document.activeElement, digitBoxes(app)[0], "cursor back in the first box");
    assert.strictEqual(app.$("#profile-password").value, "newpassword1", "nothing they typed is lost");
    assert(!app.w.agent1102CodeDialog.verifiedThisSession(), "a wrong code is not remembered");
    app.w.document.getElementById("code-dialog-resend").click(); await app.sleep(40);
    assert.strictEqual(callsTo(app, "/auth/password/code").length, 2);
    assert(/sent a new code/.test(txt(app.w.document.getElementById("code-dialog-info"))));
  }));
  await t("a problem that is not the code (a weak password) closes the window and shows the reason in Settings", () => withApp({ routes: pwRoutes({ "/auth/password": () => bad(400, "Your password needs at least 8 characters.") }) }, async app => {
    await readyToChange(app); app.$("#save-password").click(); await app.sleep(40);
    typeDigits(app, "123456"); await app.sleep(40);
    assert(!dialogOpen(app)); assert(/at least 8 characters/.test(txt(app.$("#profile-msg")))); assert(app.$("#profile-msg").classList.contains("err"));
    assert(!app.w.agent1102CodeDialog.verifiedThisSession());
  }));
  await t("closing the window (X, Cancel or Escape) changes nothing and keeps the typed passwords", () => withApp({ routes: pwRoutes() }, async app => {
    for (const how of ["#code-dialog-close", "#code-dialog-cancel", "escape"]) {
      await readyToChange(app); app.$("#save-password").click(); await app.sleep(40);
      assert(dialogOpen(app), how);
      if (how === "escape") app.w.document.getElementById("code-dialog").dispatchEvent(new app.w.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); else app.w.document.querySelector(how).click();
      await app.sleep(10);
      assert(!dialogOpen(app), how + " closes it");
      assert(/wasn't changed/.test(txt(app.$("#profile-msg")))); assert.strictEqual(app.$("#profile-password").value, "newpassword1");
    }
    assert.strictEqual(callsTo(app, "/auth/password").length, 0);
  }));
  const sessionState = { free: false }; // true = Supabase accepts a change with no code (the session is recent enough)
  await t("once per session: after one accepted code the next change asks for none; if Supabase wants a fresh code the window opens again; signing out forgets it", () => withApp({ routes: pwRoutes({
    "/auth/password": b => b.code || sessionState.free ? ok({ ok: true }) : bad(400, { error: "Please confirm it's you with a new code first.", needsCode: true }),
  }) }, async app => {
    const state = sessionState;
    await readyToChange(app); app.$("#save-password").click(); await app.sleep(40);
    typeDigits(app, "123456"); await app.sleep(40);
    assert(/Password changed/.test(txt(app.$("#profile-msg"))));
    // second change in the same session: no email, no window; the request carries no code
    fill(app, "#profile-password", "another-pass2"); fill(app, "#profile-password-confirm", "another-pass2");
    state.free = true; app.$("#save-password").click(); await app.sleep(40);
    assert(!dialogOpen(app), "no window the second time"); assert.strictEqual(callsTo(app, "/auth/password/code").length, 1, "no second email");
    assert.deepStrictEqual(noDev(callsTo(app, "/auth/password")[1].body), { password: "another-pass2", confirmPassword: "another-pass2" });
    assert(/Password changed/.test(txt(app.$("#profile-msg"))));
    // Supabase insists on a fresh code: the window opens after all
    state.free = false; fill(app, "#profile-password", "third-pass3"); fill(app, "#profile-password-confirm", "third-pass3");
    app.$("#save-password").click(); await app.sleep(40);
    assert(dialogOpen(app), "opened because Supabase asked"); assert.strictEqual(callsTo(app, "/auth/password/code").length, 2);
    // signing out closes it and forgets the confirmation
    app.w.agent1102CodeDialog.markVerified(); app.w.showAuth();
    assert(!dialogOpen(app)); assert(!app.w.agent1102CodeDialog.verifiedThisSession(), "the next person to sign in is asked again");
  }));
  await t("closing Settings drops a half-finished password change: boxes emptied", () => withApp({ routes: pwRoutes() }, async app => {
    await readyToChange(app); app.$("#settings-close").click();
    await openProfile(app);
    for (const id of ["#profile-password", "#profile-password-confirm"]) assert.strictEqual(app.$(id).value, "", id);
  }));

  console.log("\nsign-up and reset codes (full-screen window on the sign-in screen)");
  const signUp = async app => { app.$("#auth-toggle").click(); fill(app, "#auth-first", "Nia"); fill(app, "#auth-last", "Park"); fill(app, "#auth-email", "nia@x.co"); fill(app, "#auth-password", "longenough1"); fill(app, "#auth-confirm", "longenough1"); app.$("#auth-submit").click(); await app.sleep(50); };
  await t("sign-up code: six digits go to the server with the address and 'signup'; success signs them in and closes the window", () => withApp(signedOut({ routes: {
    "/auth/signup": () => ok({ session: null, needsConfirmation: true }), "/auth/verify-code": () => ok(SESSION) } }), async app => {
    await signUp(app); typeDigits(app, "654321"); await app.sleep(60);
    assert.deepStrictEqual(noDev(callsTo(app, "/auth/verify-code")[0].body), { email: "nia@x.co", code: "654321", type: "signup" });
    assert(!dialogOpen(app)); assert.strictEqual(app.w.localStorage.getItem("agent1102_token"), RECOVERY_TOKEN); assert.strictEqual(app.w.localStorage.getItem("agent1102_refresh_token"), "RT-NEW");
  }));
  await t("sign-up code: a wrong code stays open with the reason; 'Send a new code' re-sends the confirmation email; closing leaves the resend button", () => withApp(signedOut({ routes: {
    "/auth/signup": () => ok({ session: null, needsConfirmation: true }), "/auth/resend": () => ok({ message: "Sent." }),
    "/auth/verify-code": () => bad(400, "That code isn't right, or it has expired. Check your newest email, or ask for a new code.") } }), async app => {
    app.w.agent1102CodeDialog.cooldownMs = 0;
    await signUp(app); typeDigits(app, "000000"); await app.sleep(60);
    assert(dialogOpen(app) && /isn't right/.test(txt(app.w.document.getElementById("code-dialog-error"))));
    assert.strictEqual(app.w.localStorage.getItem("agent1102_token"), null, "not signed in");
    app.w.document.getElementById("code-dialog-resend").click(); await app.sleep(40);
    assert.deepStrictEqual(callsTo(app, "/auth/resend")[0].body, { email: "nia@x.co" });
    app.w.document.getElementById("code-dialog-cancel").click(); await app.sleep(10);
    assert(!dialogOpen(app) && shown(app.$("#auth-resend")), "back on the sign-in screen with the resend button");
  }));
  console.log("\nnew-device sign-in code");
  const signIn = async app => { fill(app, "#auth-email", "nia@x.co"); fill(app, "#auth-password", "longenough1"); app.$("#auth-submit").click(); await app.sleep(50); };
  await t("every sign-in step carries this browser's secret: made once (43 URL-safe characters), kept, and the same each time", () => withApp(signedOut({ routes: { "/auth/login": () => ok({ needsDeviceVerification: true, email: "nia@x.co" }), "/auth/signup": () => ok({ session: null, needsConfirmation: true }) } }), async app => {
    await signIn(app);
    const first = callsTo(app, "/auth/login")[0].body;
    assert(/^[A-Za-z0-9_-]{43}$/.test(first.deviceToken), first.deviceToken);
    assert.strictEqual(first.trustDevice, true, "'Stay signed in' is ticked by default, so the browser is remembered");
    assert.strictEqual(app.w.localStorage.getItem("agent1102_device"), first.deviceToken, "kept in this browser");
    app.w.document.getElementById("code-dialog-cancel").click(); await app.sleep(10);
    await signIn(app);
    assert.strictEqual(callsTo(app, "/auth/login")[1].body.deviceToken, first.deviceToken, "the same secret the second time");
  }));
  await t("unticking 'Stay signed in' (a shared computer) tells the server not to remember the browser", () => withApp(signedOut({ routes: { "/auth/login": () => ok({ needsDeviceVerification: true, email: "nia@x.co" }) } }), async app => {
    app.$("#auth-stay").checked = false;
    await signIn(app);
    assert.strictEqual(callsTo(app, "/auth/login")[0].body.trustDevice, false);
  }));
  await t("a new device: the password was right but no session came back, so the code window opens for the account's address, in green", () => withApp(signedOut({ routes: { "/auth/login": () => ok({ needsDeviceVerification: true, email: "Nia@X.co" }) } }), async app => {
    await signIn(app);
    assert(dialogOpen(app), "the code window is open");
    assert(/Confirm it's you/.test(txt(app.w.document.getElementById("code-dialog-title"))), txt(app.w.document.getElementById("code-dialog-title")));
    assert(/Nia@X\.co/.test(txt(app.w.document.getElementById("code-dialog")) ), "shows where the code went (the account's own spelling)");
    assert(/don't recognise this device/.test(txt(app.$("#auth-error"))) && app.$("#auth-error").classList.contains("info"));
    assert.strictEqual(app.w.localStorage.getItem("agent1102_token"), null, "not signed in yet");
    assert(!shown(app.$("#auth-resend")), "the sign-up 'resend' button isn't offered here");
  }));
  await t("new-device code: six digits go to the server as type 'login' with the address and this browser's secret; success signs them in", () => withApp(signedOut({ routes: {
    "/auth/login": () => ok({ needsDeviceVerification: true, email: "nia@x.co" }), "/auth/verify-code": () => ok(SESSION) } }), async app => {
    await signIn(app); typeDigits(app, "135790"); await app.sleep(60);
    const body = callsTo(app, "/auth/verify-code")[0].body;
    assert.deepStrictEqual(noDev(body), { email: "nia@x.co", code: "135790", type: "login" });
    assert.strictEqual(body.deviceToken, callsTo(app, "/auth/login")[0].body.deviceToken, "the same secret the sign-in used, so the server can remember it");
    assert.strictEqual(body.trustDevice, true);
    assert(!dialogOpen(app)); assert.strictEqual(app.w.localStorage.getItem("agent1102_token"), RECOVERY_TOKEN);
  }));
  await t("new-device code: a wrong code stays open; 'Send a new code' asks for a sign-in code again (type 'login')", () => withApp(signedOut({ routes: {
    "/auth/login": () => ok({ needsDeviceVerification: true, email: "nia@x.co" }), "/auth/resend": () => ok({ ok: true }),
    "/auth/verify-code": () => bad(400, "That code isn't right, or it has expired. Check your newest email, or ask for a new code.") } }), async app => {
    app.w.agent1102CodeDialog.cooldownMs = 0;
    await signIn(app); typeDigits(app, "000000"); await app.sleep(60);
    assert(dialogOpen(app) && /isn't right/.test(txt(app.w.document.getElementById("code-dialog-error"))));
    assert.strictEqual(app.w.localStorage.getItem("agent1102_token"), null);
    app.w.document.getElementById("code-dialog-resend").click(); await app.sleep(40);
    assert.deepStrictEqual(callsTo(app, "/auth/resend")[0].body, { email: "nia@x.co", type: "login" });
  }));
  await t("a trusted device signs straight in with no code window", () => withApp(signedOut({ routes: { "/auth/login": () => ok(SESSION) } }), async app => {
    await signIn(app);
    assert(!dialogOpen(app)); assert.strictEqual(app.w.localStorage.getItem("agent1102_token"), RECOVERY_TOKEN);
  }));
  await t("sign-up on a project where Supabase signs new accounts in at once: the server still asks for a code, and it is checked as 'login'", () => withApp(signedOut({ routes: {
    "/auth/signup": () => ok({ session: null, needsConfirmation: true, needsDeviceVerification: true, verifyType: "login", email: "nia@x.co" }), "/auth/verify-code": () => ok(SESSION) } }), async app => {
    await signUp(app);
    assert(dialogOpen(app), "the code window opens");
    assert(/confirm your email/.test(txt(app.$("#auth-error"))), txt(app.$("#auth-error")));
    typeDigits(app, "246810"); await app.sleep(60);
    assert.strictEqual(callsTo(app, "/auth/verify-code")[0].body.type, "login");
    assert.strictEqual(app.w.localStorage.getItem("agent1102_token"), RECOVERY_TOKEN);
  }));

  await t("sign-up code for a banned account: the window closes and the banned message shows", () => withApp(signedOut({ routes: {
    "/auth/signup": () => ok({ session: null, needsConfirmation: true }), "/auth/verify-code": () => bad(403, { error: BANNED_TEXT, code: "user_banned" }) } }), async app => {
    await signUp(app); typeDigits(app, "123456"); await app.sleep(60);
    assert(!dialogOpen(app)); assert.strictEqual(txt(app.$("#auth-error")), BANNED_TEXT); assert.strictEqual(app.w.localStorage.getItem("agent1102_token"), null);
  }));
  await t("'Resend confirmation email' also opens the code window", () => withApp(signedOut({ routes: { "/auth/resend": () => ok({ message: "Sent." }) } }), async app => {
    fill(app, "#auth-email", "nia@x.co"); app.$("#auth-resend").hidden = false; app.$("#auth-resend").click(); await app.sleep(60);
    assert(dialogOpen(app) && /nia@x\.co/.test(txt(app.w.document.getElementById("code-dialog-text"))));
  }));
  await t("forgot password: the window opens; the right code moves on to choosing a new password (same as the link does)", () => withApp(signedOut({ routes: {
    "/auth/forgot": () => ok({ message: "If there's an account for that email, I've sent it a message." }), "/auth/verify-code": () => ok(SESSION) } }), async app => {
    app.$("#auth-forgot").click(); fill(app, "#auth-email", "nia@x.co"); app.$("#auth-submit").click(); await app.sleep(50);
    assert(dialogOpen(app)); typeDigits(app, "111222"); await app.sleep(60);
    assert.deepStrictEqual(noDev(callsTo(app, "/auth/verify-code")[0].body), { email: "nia@x.co", code: "111222", type: "recovery" });
    assert(!dialogOpen(app)); assert.deepStrictEqual(JSON.parse(app.w.sessionStorage.getItem("agent1102_recovery")), { a: RECOVERY_TOKEN, r: "RT-NEW" });
    assert(shown(app.$("#auth-confirm-wrap")), "the new-password screen"); assert.strictEqual(app.w.localStorage.getItem("agent1102_token"), null, "not a normal sign-in yet");
    assert(/Code accepted/.test(txt(app.$("#auth-error"))));
  }));
  await t("forgot password with a rate-limit error: no window", () => withApp(signedOut({ routes: { "/auth/forgot": () => bad(429, "Too many emails. Please wait.") } }), async app => {
    app.$("#auth-forgot").click(); fill(app, "#auth-email", "nia@x.co"); app.$("#auth-submit").click(); await app.sleep(50);
    assert(!dialogOpen(app)); assert(/Too many/.test(txt(app.$("#auth-error"))));
  }));

  console.log("\nbanned or suspended accounts");
  await t("signing in: a banned account gets the banned message (not 'wrong password') and nothing is saved", () => withApp(signedOut({ routes: { "/auth/login": () => bad(403, { error: BANNED_TEXT, code: "user_banned" }) } }), async app => {
    fill(app, "#auth-email", "nia@x.co"); fill(app, "#auth-password", "longenough1"); app.$("#auth-submit").click(); await app.sleep(50);
    assert.strictEqual(txt(app.$("#auth-error")), BANNED_TEXT); assert(!shown(app.$("#auth-resend")));
    assert.strictEqual(app.w.localStorage.getItem("agent1102_token"), null);
  }));
  await t("banned while signed in: the next answer from the server signs them out at once, with the message, and the saved login is gone", () => withApp({ routes: { "/some/api": () => bad(403, { error: BANNED_TEXT, code: "user_banned" }) } }, async app => {
    assert(app.w.localStorage.getItem("agent1102_token"), "starts signed in");
    await app.w.fetch("/some/api"); await app.sleep(40);
    assert(shown(app.$("#auth-screen")) || app.$("#auth-screen").style.display !== "none", "the sign-in screen is showing");
    assert.strictEqual(txt(app.$("#auth-error")), BANNED_TEXT);
    assert.strictEqual(app.w.localStorage.getItem("agent1102_token"), null); assert.strictEqual(app.w.localStorage.getItem("agent1102_refresh_token"), null);
    assert.strictEqual(app.$("#app").style.display, "none");
  }));
  await t("any other 403 (not a ban) leaves them signed in", () => withApp({ routes: { "/some/api": () => bad(403, { error: "Not allowed." }) } }, async app => {
    await app.w.fetch("/some/api"); await app.sleep(40);
    assert(app.w.localStorage.getItem("agent1102_token")); assert(!/banned/.test(txt(app.$("#auth-error"))));
  }));
  await t("an idle tab checks in: coming back to the tab asks the server whether the account is still allowed (and a ban answer signs out)", () => withApp({ routes: { "/auth/session": () => bad(403, { error: BANNED_TEXT, code: "user_banned" }) } }, async app => {
    app.w.document.dispatchEvent(new app.w.Event("visibilitychange")); await app.sleep(60);
    assert.strictEqual(callsTo(app, "/auth/session").length, 1);
    assert.strictEqual(callsTo(app, "/auth/session")[0].headers.Authorization.startsWith("Bearer "), true);
    assert.strictEqual(txt(app.$("#auth-error")), BANNED_TEXT); assert.strictEqual(app.w.localStorage.getItem("agent1102_token"), null);
  }));
  await t("signed out, nothing is checked", () => withApp(signedOut(), async app => {
    app.w.document.dispatchEvent(new app.w.Event("visibilitychange")); await app.sleep(30);
    assert.strictEqual(callsTo(app, "/auth/session").length, 0);
  }));
  await t("Discord / GitHub sign-in for a banned account: the callback sends them to the banned notice, which shows the message with no resend button", () => withApp(signedOut({ url: "http://localhost/?notice=banned" }), async app => {
    assert.strictEqual(txt(app.$("#auth-error")), BANNED_TEXT); assert(!shown(app.$("#auth-resend")));
  }));

  console.log("\nthe callback page every email link lands on (public/js/oauth-callback.js)");
  const SCRIPT = fs.readFileSync(path.join(__dirname, "..", "public", "js", "oauth-callback.js"), "utf8");
  function landOn(hash) {
    const local = {}, sess = {}; let replaced = null, hrefSet = false;
    const store = o => ({ setItem: (k, v) => { o[k] = String(v); }, getItem: k => (k in o ? o[k] : null) });
    const win = { location: { hash, replace: u => { replaced = u; }, set href(v) { hrefSet = true; } } };
    vm.runInNewContext(SCRIPT, { window: win, localStorage: store(local), sessionStorage: store(sess), URLSearchParams, Date });
    return { to: replaced, local, sess, hrefSet };
  }
  await t("Discord/GitHub: login saved, back to the app, tab marked active so 'Stay signed in' can't sign it straight out", () => {
    const r = landOn("#access_token=AT&refresh_token=RT&token_type=bearer");
    assert.strictEqual(r.to, "/"); assert.deepStrictEqual([r.local.agent1102_token, r.local.agent1102_refresh_token], ["AT", "RT"]);
    assert.strictEqual(r.sess.agent1102_tab_alive, "1"); assert(Number(r.local.agent1102_last_seen) > 0);
  });
  await t("reset-password link: its login is kept for THIS tab only (never in localStorage) and the app opens the new-password screen", () => {
    const r = landOn("#access_token=AT&refresh_token=RT&type=recovery");
    assert.strictEqual(r.to, "/?reset=1"); assert.deepStrictEqual(JSON.parse(r.sess.agent1102_recovery), { a: "AT", r: "RT" });
    assert.deepStrictEqual(r.local, {}, "no normal sign-in is created by the link alone");
  });
  await t("confirm-sign-up link signs them in; confirmed-email-change link signs them in; each says what happened", () => {
    const a = landOn("#access_token=AT&refresh_token=RT&type=signup"), b = landOn("#access_token=AT2&refresh_token=RT2&type=email_change");
    assert.deepStrictEqual([a.to, a.local.agent1102_token], ["/?notice=confirmed", "AT"]); assert.deepStrictEqual([b.to, b.local.agent1102_token], ["/?notice=email_changed", "AT2"]);
  });
  await t("the first link of a secure email change carries no login, only a message: say to open the other one", () => {
    const r = landOn("#message=Confirmation+link+accepted.+Please+proceed+to+confirm+link+sent+to+the+other+email");
    assert.strictEqual(r.to, "/?notice=email_pending"); assert.deepStrictEqual(r.local, {});
  });
  await t("an expired or already-used link says so; a refused Discord/GitHub sign-in keeps its own message; an empty visit is a failed sign-in", () => {
    assert.strictEqual(landOn("#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired").to, "/?notice=link_invalid");
    assert.strictEqual(landOn("#error=access_denied&error_description=The+user+denied+access").to, "/?error=oauth_failed");
    assert.strictEqual(landOn("").to, "/?error=oauth_failed");
  });
  await t("a Discord/GitHub sign-in refused because the account is banned goes to the banned notice", () => {
    assert.strictEqual(landOn("#error=access_denied&error_code=user_banned&error_description=User+is+banned").to, "/?notice=banned");
    assert.strictEqual(landOn("#error=server_error&error_description=User%20is%20banned").to, "/?notice=banned");
  });
  await t("it uses replace(), so the address that holds the login tokens is not left in the back-button history", () => {
    for (const h of ["#access_token=AT&type=recovery", "#access_token=AT", "#error=x", ""]) { const r = landOn(h); assert(r.to && !r.hrefSet, h); }
  });

  console.log(`\n${passed} passed${failed ? `, ${failed} failed` : ""}`);
  process.exit(failed ? 1 : 0);
})();
