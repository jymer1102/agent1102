// Account changes that go through the emails Supabase sends.
//   POST /auth/forgot          "Forgot password?": Supabase emails a link; the link brings the person back to choose a new one
//   POST /auth/resend          send the sign-up confirmation email again (type "login": the new-device sign-in code again)
//   POST /auth/email/change    Supabase emails a confirmation link to the NEW address (and the old one, if "Secure email change" is on);
//                              the address only changes once the link is opened
//   POST /auth/verify-code     the emailed code (6 digits unless EMAIL_CODE_LENGTH says otherwise) from a sign-up, reset or new-device sign-in email (when the email template includes the code): signs the person in,
//                              and remembers the browser (deviceToken) so it isn't asked again
//   POST /auth/password/code   Supabase emails a 6-digit code to the person's current address
//   POST /auth/password        set the new password, with that code (or straight after opening a reset-password link). If Supabase is set to
//                              "Require current password when updating", the old password goes along too (currentPassword)
// Everything signed-in is done with the PERSON'S OWN token (lib/gotrue.js), so Supabase decides what is allowed and what must be
// confirmed. The service key is never used to change an email or password.
"use strict";
const { asUser, looksLikeEmail, maskEmail } = require("../lib/gotrue");
const { norm } = require("../lib/emails");

module.exports = function (ctx) {
  const { app, supabase, supabaseAdmin, auth, restriction, emails, needUser, MSG, fail, friendlyAuthError, L, siteUrl, devices, sendLoginCode } = ctx;

  // How many digits the emailed codes have: 6 unless EMAIL_CODE_LENGTH says otherwise (6 to 10). How many digits Supabase puts in
  // the email is its own setting: Authentication -> Sign In / Providers -> Email -> "Email OTP Length". The two have to match, or a
  // code can never be typed in (new Supabase projects send 8 digits by default). The page asks for this number (GET /auth/config)
  // and draws that many boxes.
  const CODE_LENGTH = (() => { const n = Number(process.env.EMAIL_CODE_LENGTH); return Number.isInteger(n) && n >= 6 && n <= 10 ? n : 6; })();
  const CODE_RE = new RegExp(`^\\d{${CODE_LENGTH}}$`);
  const CODE_SHAPE = `The code is ${CODE_LENGTH} digits. Please type the ${CODE_LENGTH}-digit code from the email.`;
  app.get("/auth/config", (req, res) => { res.set("Cache-Control", "no-store"); res.json({ codeLength: CODE_LENGTH }); });
  const CODE_WRONG = "That code isn't right, or it has expired. Check your newest email, or ask for a new code.";

  const callback = () => `${siteUrl()}/auth/callback`;
  // The same answer whether or not an account exists, so this can't be used to find out who has one
  const LINK_SENT = "If there's an account for that email, I've sent it a message. It can take a minute, and it may land in your spam folder.";

  // a failed call to Supabase, as a plain-words answer and the right status
  function sendProblem(res, error, fallback, { showReason = false } = {}) {
    // always say in the log what Supabase actually answered (never the password or the code), so "it just says it couldn't" can be traced
    console.warn(`Account change refused by Supabase: status ${error.status}, code ${error.code || "(none)"}, message: ${String(error.message || "").slice(0, 200)}`);
    const status = error.status === 401 || error.status === 403 ? 401 : error.status === 429 ? 429 : error.status >= 500 || error.status === 0 ? 503 : 400;
    const message = status === 401 ? MSG.session
      : status === 503 ? "I couldn't reach the account service just now. Please try again in a moment."
      : friendlyAuthError(error, fallback);
    // showReason: when there is no plain-words version of Supabase's answer, say what it was (only used on the signed-in password change, where the person is looking at their own account)
    const reason = showReason && status === 400 && message === fallback && error.message ? String(error.message).replace(/\s+/g, " ").trim().slice(0, 200) : "";
    // badCode: the problem is the code itself (wrong, or expired), so the code window stays open for another try.
    // needsCode: Supabase wants a fresh code first.
    // needsCurrentPassword: the project is set to "Require current password when updating", so Supabase also wants the old password
    const needsCurrentPassword = error.code === "current_password_required" || error.code === "current_password_mismatch" || /current password/i.test(error.message || "");
    const badCode = error.code === "reauthentication_not_valid" || error.code === "otp_expired" || /nonce|token has expired or is invalid|otp.*expired/i.test(error.message || "");
    return res.status(status).json({ error: reason ? `I couldn't change your password. Supabase said: ${reason}` : message, ...(error.code === "reauthentication_needed" ? { needsCode: true } : {}), ...(needsCurrentPassword ? { needsCurrentPassword: true } : {}), ...(badCode ? { badCode: true } : {}) });
  }

  const tokenOf = req => auth.bearer(req);

  // ---------- not signed in: reset link, and resending the sign-up email ----------
  app.post("/auth/forgot", L.emailIp, L.emailAddr, async (req, res) => {
    const email = typeof (req.body || {}).email === "string" ? req.body.email.trim() : "";
    if (!looksLikeEmail(email)) return res.status(400).json({ error: "Please type the email address you signed up with." });
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(await emails.resolveLoginEmail(email), { redirectTo: callback() }); // (an extra email resets its account's password: the message goes to the main email)
      if (error && (error.status === 429 || /rate limit/i.test(error.message || "") || /rate_limit/.test(error.code || ""))) {
        return res.status(429).json({ error: "A lot of emails have gone out lately. Please wait a few minutes and try again." });
      }
      if (error) console.warn("Reset email not sent:", error.code || "", error.message); // still the same reply: no hints about who has an account
    } catch (e) { console.error("Reset email failed:", e.message); }
    res.json({ ok: true, message: LINK_SENT });
  });

  app.post("/auth/resend", L.emailIp, L.emailAddr, async (req, res) => {
    const email = typeof (req.body || {}).email === "string" ? req.body.email.trim() : "";
    if (!looksLikeEmail(email)) return res.status(400).json({ error: "Please type the email address you signed up with." });
    try {
      const target = await emails.resolveLoginEmail(email);
      const { error } = (req.body || {}).type === "login"
        ? { error: await sendLoginCode(target) } // the new-device code (nothing is sent for an address with no account)
        : await supabase.auth.resend({ type: "signup", email: target, options: { emailRedirectTo: callback() } });
      if (error && (error.status === 429 || /rate limit|for security purposes/i.test(error.message || ""))) {
        return res.status(429).json({ error: "I just sent one. Please wait a minute before asking for another." });
      }
      if (error) console.warn("Confirmation email not resent:", error.code || "", error.message);
    } catch (e) { console.error("Resend failed:", e.message); }
    res.json({ ok: true, message: LINK_SENT });
  });

  // The code from a sign-up confirmation or a "forgot password" email. It works when the email template shows the code
  // ({{ .Token }}); the link in the same email keeps working too. Success signs the person in (a reset code lets them choose a new password).
  app.post("/auth/verify-code", L.codeIp, L.codeEmail, async (req, res) => {
    const body = req.body || {};
    const email = typeof body.email === "string" ? body.email.trim() : "";
    if (!looksLikeEmail(email)) return res.status(400).json({ error: "Please type the email address the code was sent to." });
    const token = typeof body.code === "string" ? body.code.replace(/\s+/g, "") : "";
    if (!CODE_RE.test(token)) return res.status(400).json({ error: CODE_SHAPE });
    const type = body.type === "recovery" ? "recovery" : body.type === "signup" ? "signup" : body.type === "login" ? "login" : "";
    if (!type) return res.status(400).json({ error: MSG.badRequest });
    try {
      // a new-device sign-in code is Supabase's "email" one-time code
      const { data, error } = await supabase.auth.verifyOtp({ email: await emails.resolveLoginEmail(email), token, type: type === "login" ? "email" : type });
      if (error) {
        if (String(error.code || "").toLowerCase() === "user_banned" || /\bbanned\b/i.test(String(error.message || ""))) return res.status(403).json({ error: MSG.banned, code: "user_banned" });
        if (error.status === 429) return res.status(429).json({ error: "Too many attempts. Please wait a minute and try again." });
        if (!error.status || error.status >= 500) return res.status(503).json({ error: "I couldn't reach the account service just now. Please try again in a moment." });
        return res.status(400).json({ error: CODE_WRONG });
      }
      if (!data || !data.session) return res.status(400).json({ error: CODE_WRONG });
      // The code was right, so a suspended or banned person is now told what happened and why (the "Access revoked" page). No session
      // is handed out: the one Supabase just made is ended.
      const revoked = await restriction(data.user);
      if (revoked) {
        Promise.resolve().then(() => supabaseAdmin.auth.admin.signOut(data.session.access_token, "global")).catch(() => {});
        return res.json({ revoked });
      }
      // The code came from this person's mailbox, so this browser is now confirmed (unless they said it's a shared computer)
      if (devices.enabled && body.trustDevice !== false) await devices.trust(data.user.id, body.deviceToken, req.headers["user-agent"]);
      res.json({ session: data.session, user: data.user });
    } catch (e) {
      console.error("Code check failed:", e && e.message ? e.message : e);
      res.status(500).json({ error: MSG.generic });
    }
  });

  // ---------- signed in: the emails on the account ----------
  // An account can have several emails and sign in with any CONFIRMED one (lib/emails.js). Adding one sends it a confirmation email (Supabase's own);
  // until its link is opened it is only "waiting" and can't sign in. The main email (where codes and resets go) stays as it is.
  const NEEDS_SQL = "Several emails per account aren't set up on this server yet. The site owner needs to run supabase/schema.sql once.";
  const listFor = async user => { const rows = await emails.reconcile(user); return rows === null ? null : emails.present(rows); };

  app.get("/auth/emails", needUser, async (req, res) => {
    let list;
    try { list = await listFor(req.user); } catch (e) { return fail(res, 500, MSG.generic, e); }
    auth.invalidate(req.user.id); // (the main email may just have been put back)
    if (list === null) return res.json({ emails: [{ email: req.user.email || "", primary: true, verified: true }], available: false });
    res.json({ emails: list, available: true });
  });

  app.post("/auth/email/change", needUser, L.emailPerson, async (req, res) => {
    const email = typeof (req.body || {}).email === "string" ? req.body.email.trim() : "";
    if (!looksLikeEmail(email)) return res.status(400).json({ error: "That email address doesn't look right." });
    if (norm(email) === norm(req.user.email)) return res.status(400).json({ error: "That's already your email address." });

    let rows;
    try { rows = await emails.reconcile(req.user); } catch (e) { return fail(res, 500, MSG.generic, e); }
    if (rows === null) return res.status(503).json({ error: NEEDS_SQL });
    const mine = rows.find(r => r.email === norm(email));
    if (mine) return res.status(400).json({ error: mine.verified_at ? "That email is already on your account." : "I already sent a confirmation to that address. Open the link in it, or remove it below and add it again." });
    const claimed = await emails.claim(req.user.id, email);
    if (claimed.error === "taken") return res.status(400).json({ error: "That email address is already used by another account." });
    if (claimed.error) return res.status(500).json({ error: MSG.generic });

    const r = await asUser(tokenOf(req), "PUT", "/user", { body: { email }, query: { redirect_to: callback() } });
    if (!r.ok) { await emails.release(req.user.id, email); return sendProblem(res, r.error, "I couldn't start that. Please check the address and try again."); }
    auth.invalidate(req.user.id);

    const u = r.data || {};
    // If the project doesn't ask the new address to confirm (Supabase's "Confirm email" is off), the address changed at once and nobody has
    // proved it is theirs. It can't be added unconfirmed: put the original back.
    if (u.email && norm(u.email) === norm(email) && !u.new_email) {
      await supabaseAdmin.auth.admin.updateUserById(req.user.id, { email: req.user.email, email_confirm: true }).catch(() => {});
      await emails.release(req.user.id, email);
      auth.invalidate(req.user.id);
      console.warn("Adding an email needs Supabase's 'Confirm email' setting turned on (Authentication -> Sign In / Providers -> Email).");
      return res.status(503).json({ error: "I couldn't confirm that address, so I didn't add it. The site owner needs to turn on email confirmation in Supabase." });
    }
    res.json({ pendingEmail: u.new_email || email, currentEmail: req.user.email || "" });
  });

  // ---- choose which confirmed email is the MAIN one (where sign-in codes and password resets are sent) ----
  // It changes where the account's codes go, so it is confirmed with a code sent to the CURRENT main email: only whoever can read that inbox
  // can move it. (A new address needs no second confirmation: it was confirmed when it was added.)
  app.post("/auth/emails/main/code", needUser, L.emailPerson, async (req, res) => {
    const err = await sendLoginCode(req.user.email).catch(e => e);
    if (err) {
      console.warn(`Main-email code not sent: status ${err.status}, code ${err.code || "(none)"}`);
      if (err.status === 429 || /rate limit|for security purposes/i.test(err.message || "")) return res.status(429).json({ error: "I just sent a code. Please wait a minute before asking for another." });
      return res.status(503).json({ error: "I couldn't email you a code right now. Please try again in a moment." });
    }
    res.json({ ok: true, sentTo: maskEmail(req.user.email) });
  });

  app.post("/auth/emails/main", needUser, L.codeTries, async (req, res) => {
    const email = norm((req.body || {}).email);
    const code = String((req.body || {}).code || "").replace(/\s+/g, "");
    if (!CODE_RE.test(code)) return res.status(400).json({ error: CODE_SHAPE, badCode: true });
    let rows;
    try { rows = await emails.reconcile(req.user); } catch (e) { return fail(res, 500, MSG.generic, e); }
    if (rows === null) return res.status(503).json({ error: NEEDS_SQL });
    const target = rows.find(r => r.email === email);
    if (!target || !target.verified_at) return res.status(400).json({ error: "Only a confirmed email on your account can be the main one." });
    if (target.is_primary) return res.status(400).json({ error: "That is already your main email." });

    // the code that went to the current main email (the session this makes is thrown away straight away)
    const { data, error } = await supabase.auth.verifyOtp({ email: req.user.email, token: code, type: "email" });
    if (data && data.session) Promise.resolve().then(() => supabaseAdmin.auth.admin.signOut(data.session.access_token, "local")).catch(() => {});
    if (error || !data || !data.user || data.user.id !== req.user.id) return res.status(400).json({ error: "That code isn't right, or it has expired. Please try again.", badCode: true });

    // Supabase's email is the one codes and resets go to; it was confirmed already, so no new confirmation is asked for
    const { error: upErr } = await supabaseAdmin.auth.admin.updateUserById(req.user.id, { email: target.email, email_confirm: true });
    if (upErr) return fail(res, 500, "I couldn't change your main email. Please try again.", upErr);
    const setErr = await emails.setPrimary(req.user.id, target.email);
    if (setErr) console.warn("Main email changed, but the list will be settled on its next look:", setErr.message);
    auth.invalidate(req.user.id);
    Promise.resolve(ctx.profiles.ensure({ ...req.user, email: target.email }, {})).catch(() => {}); // the profile shows the new main email
    let list;
    try { list = emails.present(await emails.listFor(req.user.id)); } catch (_) { list = null; }
    res.json({ ok: true, main: target.email, emails: list });
  });

  app.delete("/auth/emails", needUser, L.emailPerson, async (req, res) => {
    const email = norm((req.body || {}).email);
    let rows;
    try { rows = await emails.reconcile(req.user); } catch (e) { return fail(res, 500, MSG.generic, e); }
    if (rows === null) return res.status(503).json({ error: NEEDS_SQL });
    const row = rows.find(r => r.email === email);
    if (!row) return res.status(404).json({ error: "That email isn't on your account." });
    if (row.is_primary) return res.status(400).json({ error: "That is your main email, so it can't be removed." });
    await emails.release(req.user.id, email);
    res.json({ emails: emails.present(await emails.listFor(req.user.id)) });
  });

  // ---------- signed in (or just opened a reset link): password ----------
  app.post("/auth/password/code", needUser, L.emailPerson, async (req, res) => {
    const r = await asUser(tokenOf(req), "GET", "/reauthenticate");
    if (!r.ok) return sendProblem(res, r.error, "I couldn't send that code. Please try again in a moment.");
    res.json({ ok: true, sentTo: maskEmail(req.user.email) });
  });

  app.post("/auth/password", needUser, L.codeTries, async (req, res) => {
    const { password, confirmPassword, code, currentPassword } = req.body || {};
    if (typeof password !== "string" || !password) return res.status(400).json({ error: "Please type your new password." });
    if (password.length > 128) return res.status(400).json({ error: "That password is too long." });
    if (confirmPassword != null && confirmPassword !== password) return res.status(400).json({ error: "The two passwords don't match. Please type them again." });
    if (code != null && typeof code !== "string") return res.status(400).json({ error: CODE_SHAPE });
    if (currentPassword != null && (typeof currentPassword !== "string" || currentPassword.length > 128)) return res.status(400).json({ error: "That current password doesn't look right." });
    const nonce = String(code || "").replace(/\s+/g, "");
    if (nonce && !CODE_RE.test(nonce)) return res.status(400).json({ error: CODE_SHAPE });

    const r = await asUser(tokenOf(req), "PUT", "/user", { body: { password, ...(nonce ? { nonce } : {}), ...(currentPassword ? { current_password: currentPassword } : {}) } });
    if (!r.ok) return sendProblem(res, r.error, "I couldn't change your password. Please try again.", { showReason: true });
    auth.invalidate(req.user.id);
    // Devices confirmed under the old password are forgotten, and the one changing it now is confirmed (a thief who knew the old
    // password has to confirm by email again).
    if (devices.enabled) {
      await devices.revokeAll(req.user.id);
      if ((req.body || {}).trustDevice !== false) await devices.trust(req.user.id, (req.body || {}).deviceToken, req.headers["user-agent"]);
    }
    // a new password should end every OTHER signed-in session (a thief's, or an old phone); this one stays
    Promise.resolve().then(() => supabaseAdmin.auth.admin.signOut(tokenOf(req), "others")).catch(e => console.warn("Signing out other sessions failed:", e.message));
    res.json({ ok: true });
  });
};
