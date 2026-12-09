// Sign-up, sign-in, OAuth, sessions, account changes, profile pictures and account deletion (/auth/*).
// (The code below is moved unchanged from the old single-file server.js; shared things arrive through `ctx`.)
const express = require("express");
const { toE164, isPhoneTaken } = require("../lib/phone");
const { cleanPreferredName, MAX_PREFERRED, cleanNamePart, joinName, splitName, MAX_NAME_PART } = require("../lib/profiles");

module.exports = function registerAuth(ctx) {
const { app, supabase, supabaseAdmin, auth, restriction, emails, needUser, MSG, fail, friendlyAuthError, L, siteUrl, devices, profiles } = ctx;

// --- BANNED OR SUSPENDED ---
// Supabase answers a banned person's sign-in / refresh with error code "user_banned" (its message is "User is banned").
const isBanError = e => !!e && (String(e.code || "").toLowerCase() === "user_banned" || /\bbanned\b/i.test(String(e.message || "")));
const bannedReply = (res, revoked) => res.status(403).json({ error: MSG.banned, code: "user_banned", ...(revoked ? { revoked } : {}) });

// --- PHONE NUMBERS ---
// Sign-up passes the phone to Supabase as user_metadata, which does NOT fill the account's real phone column (auth.users.phone).
// So the server writes it there itself, in E.164 form, with the admin API. (The number is saved but not marked "confirmed": nobody
// has proved it is theirs. Supabase Auth allows a number on one account only; several accounts may share a number here, so when
// another account already has it the number just stays in the profile, which is fine and says nothing to the person.)
async function saveAuthPhone(userId, e164) {
  try {
    const { error } = await supabaseAdmin.auth.admin.updateUserById(userId, { phone: e164 });
    if (error) {
      if (!isPhoneTaken(error)) console.warn(`Could not save the phone number to auth.users for ${userId}: ${error.message}`); // (a shared number is normal)
      return false;
    }
    return true;
  } catch (e) { console.warn("Could not save the phone number to auth.users:", e && e.message ? e.message : e); return false; }
}
const phoneTried = new Set(); // accounts already tried since the server started, so a number Supabase refuses isn't retried on every sign-in
// For accounts made before this existed: the number typed at sign-up is in user_metadata but not in auth.users.phone. Done in the
// background at sign-in and session refresh, so nobody waits for it.
function syncAuthPhone(user) {
  if (!user || !user.id || user.phone || phoneTried.has(user.id)) return;
  const e164 = toE164(user.user_metadata && user.user_metadata.phone);
  if (!e164) return;
  phoneTried.add(user.id);
  if (phoneTried.size > 5000) phoneTried.delete(phoneTried.values().next().value);
  // (profiles.ensure writes the WHOLE row: name, email and phone together. It used to write just { id, phone }, which made rows with a phone number and nothing else.)
  // (the number goes into the profile even when Supabase Auth refuses it, e.g. because another account already has it: the profile is the app's own record)
  saveAuthPhone(user.id, e164).then(() => profiles.ensure(user, { phone: e164 })).catch(() => {});
}


// --- NEW-DEVICE EMAIL CHECK ---
// A correct password from a browser the account hasn't confirmed yet (lib/devices.js) is not enough: the session Supabase just made
// is thrown away and a code is emailed instead. Typing the code (POST /auth/verify-code, type "login") signs the person in and
// remembers the browser. The email is Supabase's "magic link" one, so its template must show the code ({{ .Token }}).
// runs a rate limiter by hand (only when an email is really about to be sent); false = it already answered 429
const passes = (limiter, req, res) => new Promise(resolve => { limiter(req, res, () => resolve(true)); res.once("finish", () => resolve(false)); });
async function sendLoginCode(email) {
  const { error } = await supabase.auth.signInWithOtp({ email, options: { shouldCreateUser: false, emailRedirectTo: `${siteUrl()}/auth/callback` } });
  return error || null;
}
// Ends the session Supabase just made (only this one: the person's other devices stay signed in) and emails the code. Always answers.
async function requireDeviceCode(req, res, data, extra = {}) {
  Promise.resolve().then(() => supabaseAdmin.auth.admin.signOut(data.session.access_token, "local")).catch(() => {});
  if (!(await passes(L.emailAddr, req, res))) return;
  const err = await sendLoginCode(data.user.email).catch(e => e);
  if (err) {
    console.warn(`Sign-in code not sent: status ${err.status}, code ${err.code || "(none)"}, message: ${String(err.message || "").slice(0, 200)}`);
    if (err.status === 429 || /rate limit|for security purposes/i.test(err.message || "")) return res.status(429).json({ error: "I just sent a code. Please wait a minute before asking for another." });
    return res.status(503).json({ error: "I couldn't email you a code right now. Please try again in a moment." });
  }
  res.json({ needsDeviceVerification: true, email: data.user.email, ...extra });
}

// --- AUTH ---
app.post("/auth/refresh", L.refresh, async (req, res) => {
  const { refresh_token } = req.body;
  if (!refresh_token) return res.status(401).json({ error: MSG.session });
  const { data, error } = await supabase.auth.refreshSession({ refresh_token });
  if (error && isBanError(error)) return bannedReply(res); // a banned person can't get a new token: tell the page why, not just "session expired"
  if (error) {
    // 401 = Supabase rejected the token (expired, already used, revoked): the saved login is dead and the
    // user has to sign in again. Anything else (network blip, Supabase 5xx, rate limit) is temporary, so
    // answer 503 and the client keeps the saved login and retries later instead of signing the user out.
    const rejected = error.status >= 400 && error.status < 500 && error.status !== 429;
    if (!rejected) console.error("Session refresh failed:", error.message);
    return res.status(rejected ? 401 : 503).json({ error: rejected ? MSG.session : "I couldn't refresh your session right now. Please try again in a moment." });
  }
  const refreshed = data.session && data.session.user;
  const revokedNow = await restriction(refreshed); // suspended / banned (the app's own record, or Supabase's)
  if (revokedNow) {
    Promise.resolve().then(() => supabaseAdmin.auth.admin.signOut(data.session.access_token, "global")).catch(() => {});
    return bannedReply(res, revokedNow);
  }
  syncAuthPhone(refreshed);
  profiles.ensureOnce(refreshed); // an account with no (or half a) profile row gets a complete one
  emails.reconcile(refreshed).catch(() => {}); // an extra email that was just confirmed is noticed (lib/emails.js)
  res.json({ session: data.session });
});

// The page asks this now and then while someone is signed in. All it needs is the answer: the ban check in server.js runs before
// any route, so a banned person gets a 403 "user_banned" here and the page signs them out.
app.get("/auth/session", needUser, (req, res) => res.json({ ok: true }));

const MAX_NAME = 60;
// The NAME and the PREFERRED NAME (what the AI calls the person) are changed here: either one, or both. Email and password changes are not
// instant any more: they go through the emails Supabase sends (a confirmation link for a new email address, a 6-digit code for a new
// password). See routes/authemail.js.
app.post("/auth/update", async (req, res) => {
  const token = req.headers.authorization?.split(" ")[1];
  const body = req.body || {};
  if (body.email != null || body.password != null) {
    return res.status(400).json({ error: "To change your email or password, use the confirmation emails in Settings." });
  }
  const hasParts = body.firstName != null || body.lastName != null;
  const hasName = hasParts || body.name != null, hasPreferred = body.preferredName != null;
  if ((hasParts && (typeof body.firstName !== "string" || typeof body.lastName !== "string")) || (!hasParts && body.name != null && typeof body.name !== "string") || (hasPreferred && typeof body.preferredName !== "string")) return res.status(400).json({ error: "Those details don't look right. Please check them and try again." });
  if (!hasName && !hasPreferred) return res.status(400).json({ error: "Please type your first and last name." });
  let first = "", last = "", name = "";
  if (hasParts) { // the two boxes in Settings: both are needed
    if (body.firstName.trim().length > MAX_NAME_PART || body.lastName.trim().length > MAX_NAME_PART) return res.status(400).json({ error: `Each name can be up to ${MAX_NAME_PART} characters.` });
    first = cleanNamePart(body.firstName); last = cleanNamePart(body.lastName);
    if (!first || !last) return res.status(400).json({ error: "Please type your first and last name." });
    name = joinName(first, last);
  } else if (body.name != null) { // one box (an older page): split it so first and last stay in step
    name = body.name.trim();
    if (!name) return res.status(400).json({ error: "Please type your first and last name." });
    if (name.length > MAX_NAME) return res.status(400).json({ error: `Names can be up to ${MAX_NAME} characters.` });
    ({ first, last } = splitName(name));
  }
  // an empty preferred name is allowed: it clears it (the AI then uses no name)
  if (hasPreferred && body.preferredName.trim().length > MAX_PREFERRED) return res.status(400).json({ error: `Your preferred name can be up to ${MAX_PREFERRED} characters.` });
  const preferred = hasPreferred ? cleanPreferredName(body.preferredName) : undefined;
  const { data: userData, error: authErr } = await supabase.auth.getUser(token);
  if (authErr || !userData.user) {
    return res.status(401).json({ error: MSG.session });
  }
  const user = userData.user;
  try {
    // user_metadata is where Supabase keeps it; the helper re-reads it first so a change made at the same moment isn't lost
    await ctx.userMeta.patch(user.id, { ...(hasName ? { name, first_name: first, last_name: last } : {}), ...(hasPreferred ? { preferred_name: preferred } : {}) });
  } catch (e) {
    return fail(res, 500, "I couldn't save those changes. Please try again.", e);
  }

  // keep the profiles table in sync (a complete row: name, email, phone, preferred name)
  await profiles.ensure(user, { ...(hasName ? { name } : {}), ...(hasPreferred ? { preferred_name: preferred } : {}) }).catch(() => {});
  if (hasName) {
    // keep the username on the score tables and the chat background in sync too
    await Promise.all(["trex_highscores", "pacman_highscores", "chat_backgrounds"].map(table =>
      supabaseAdmin.from(table).update({ username: name }).eq("user_id", user.id)
    ));
    // and the identity columns on saved chats: the name and the author (each separately and ignoring errors, so a column that
    // hasn't been added yet doesn't stop the other)
    await Promise.all(["username", "author"].map(col =>
      supabaseAdmin.from("chats").update({ [col]: name }).eq("user_id", user.id).then(() => {}, () => {})
    ));
  }

  res.json({ success: true, ...(hasName ? { name, firstName: first, lastName: last } : {}), ...(hasPreferred ? { preferredName: preferred } : {}) });
});

// --- AVATARS ---
// Profile pictures live in the public "avatars" Supabase Storage bucket, stored exactly as
// uploaded (no resizing or re-encoding). The public URL is saved in profiles.avatar_url, which
// is what every device reads after signing in.
const AVATAR_BUCKET = "avatars";
const AVATAR_MAX_BYTES = 10 * 1024 * 1024; // keep in sync with the bucket's file_size_limit
const AVATAR_TYPES = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

// Don't trust the Content-Type header, check the file's real magic bytes.
function sniffImageType(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.length > 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  return null;
}

// Delete a user's stored avatar files (all of them, or all except `keep`).
async function removeUserAvatars(userId, keep) {
  const { data: files } = await supabaseAdmin.storage.from(AVATAR_BUCKET).list(userId, { limit: 100 });
  const stale = (files || []).map(f => `${userId}/${f.name}`).filter(p => p !== keep);
  if (stale.length) await supabaseAdmin.storage.from(AVATAR_BUCKET).remove(stale);
}

// The client POSTs the raw image file as the body (Content-Type: image/jpeg | png | webp).
app.post("/auth/avatar",
  express.raw({ type: Object.keys(AVATAR_TYPES), limit: AVATAR_MAX_BYTES }),
  async (req, res) => {
    const token = req.headers.authorization?.split(" ")[1];
    if (!token) return res.status(401).json({ error: MSG.signIn });
    const { data: userData, error: authErr } = await supabase.auth.getUser(token);
    if (authErr || !userData.user) {
      return res.status(401).json({ error: MSG.session });
    }
    const userId = userData.user.id;

    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      return res.status(400).json({ error: "Choose a JPG, PNG or WEBP picture to upload." });
    }
    const contentType = sniffImageType(req.body);
    if (!contentType) return res.status(400).json({ error: "Profile pictures must be JPG, PNG or WEBP images." });

    // A new filename per upload means the CDN/browser never serves a stale picture.
    const filePath = `${userId}/avatar-${Date.now()}.${AVATAR_TYPES[contentType]}`;
    const { error: uploadErr } = await supabaseAdmin.storage
      .from(AVATAR_BUCKET)
      .upload(filePath, req.body, { contentType, cacheControl: "31536000", upsert: false });
    if (uploadErr) return fail(res, 500, MSG.generic, uploadErr);

    const avatar_url = supabaseAdmin.storage.from(AVATAR_BUCKET).getPublicUrl(filePath).data.publicUrl;
    const dbErr = await profiles.ensure(userData.user, { avatar_url }); // (a complete row, not just the picture)
    if (dbErr) {
      await supabaseAdmin.storage.from(AVATAR_BUCKET).remove([filePath]);
      return fail(res, 500, MSG.generic, dbErr);
    }

    // Only one picture per user is kept, so storage doesn't grow with every change.
    removeUserAvatars(userId, filePath).catch(err => console.warn("Avatar cleanup failed:", err.message));
    res.json({ success: true, avatar_url });
  }
);

// The small x on the profile picture: remove it, and the person goes back to the default icon.
app.delete("/auth/avatar", needUser, async (req, res) => {
  const userId = req.user.id;
  const { error } = await supabaseAdmin.from("profiles").update({ avatar_url: null, updated_at: new Date().toISOString() }).eq("id", userId);
  if (error) return fail(res, 500, MSG.generic, error);
  await removeUserAvatars(userId).catch(err => console.warn("Avatar cleanup failed:", err.message)); // no file left behind
  res.json({ success: true });
});

app.delete("/auth/delete", async (req, res) => {
  const token = req.headers.authorization?.split(" ")[1];
  const { data: userData, error: authErr } = await supabase.auth.getUser(token);
  if (authErr || !userData.user) return res.status(401).json({ error: MSG.signIn });
  const userId = userData.user.id;
  // Delete the account FIRST: the tables reference it with "on delete cascade", so one step removes the chats, memories,
  // scores and profile together. Before, a failure on the last step left a person with their data wiped but their account alive.
  let { error } = await supabaseAdmin.auth.admin.deleteUser(userId);
  if (error) {
    // a project whose tables were made without the cascade: clear the rows by hand, then try once more
    await supabaseAdmin.from("chats").delete().eq("user_id", userId);
    await supabaseAdmin.from("user_memories").delete().eq("user_id", userId).then(() => {}, () => {}); // ignore if memory.sql was never run
    await supabaseAdmin.from("chat_backgrounds").delete().eq("user_id", userId).then(() => {}, () => {}); // ignore if schema.sql was never run
    await supabaseAdmin.from("profiles").delete().eq("id", userId);
    ({ error } = await supabaseAdmin.auth.admin.deleteUser(userId));
  }
  if (error) return fail(res, 500, MSG.generic, error);
  auth.invalidate(userId); // the old token must stop working now, not when its cached copy expires
  await removeUserAvatars(userId).catch(err => console.warn("Avatar cleanup failed:", err.message)); // pictures are in Storage, which the cascade doesn't reach
  if (ctx.removeChatBackgrounds) await ctx.removeChatBackgrounds(userId).catch(err => console.warn("Chat background cleanup failed:", err.message)); // (same for the chat background)
  res.json({ success: true });
});

app.get("/auth/oauth/:provider", async (req, res) => {
  const { provider } = req.params;
  if (!/^[a-z0-9_]{1,30}$/.test(provider)) return res.status(400).json({ error: "I couldn't start that sign-in. Please try again." });
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider,
    options: { redirectTo: `${siteUrl()}/auth/callback` }
  });
  if (error) return fail(res, 400, "I couldn't start that sign-in. Please try again.", error);
  res.redirect(data.url);
});

app.get("/auth/callback", (req, res) => {
  // the tokens arrive in the address after the #; public/js/oauth-callback.js saves them and goes back to the page
  res.send('<!doctype html><meta charset="utf-8"><title>Signing you in</title><p>Signing you in...</p><script src="/js/oauth-callback.js"></script>');
});

app.post("/auth/signup", L.signupIp, L.signupEmail, async (req, res) => {
  const { email, password } = req.body;
  // name and phone are stored on the account (and travel inside every sign-in token), so keep them plain and short
  // (two boxes: first and last name. An older page that sends one `name` is split instead.)
  let first, last, name;
  if (typeof req.body.firstName === "string" || typeof req.body.lastName === "string") {
    first = cleanNamePart(req.body.firstName); last = cleanNamePart(req.body.lastName);
    name = joinName(first, last) || undefined;
  } else if (typeof req.body.name === "string") {
    name = req.body.name.trim().slice(0, 60) || undefined;
    ({ first, last } = splitName(name || ""));
  }
  // what the AI calls the person: optional, short, one line
  if (typeof req.body.preferredName === "string" && req.body.preferredName.trim().length > MAX_PREFERRED) return res.status(400).json({ error: `Your preferred name can be up to ${MAX_PREFERRED} characters.` });
  const preferredName = typeof req.body.preferredName === "string" ? cleanPreferredName(req.body.preferredName) || undefined : undefined;
  const phoneText = typeof req.body.phone === "string" ? req.body.phone.trim() : "";
  // A phone number is optional, but one that is typed must be usable: Supabase only accepts international (E.164) numbers.
  const phone = phoneText ? toE164(phoneText) : undefined;
  if (phoneText && !phone) return res.status(400).json({ error: "That phone number doesn't look right. Include your country code (like +1 555 123 4567), or leave it blank." });
  if (!email || !password) return res.status(400).json({ error: "Email and password are required." });
  if (typeof email !== "string" || typeof password !== "string" || email.length > 254 || password.length > 128) return res.status(400).json({ error: "Please check your email and password and try again." });
  if (req.body.confirmPassword != null && req.body.confirmPassword !== password) return res.status(400).json({ error: "The two passwords don't match. Please type them again." });
  // an address that is already an extra email of someone's account can't start another one (the reply looks like any new sign-up: nothing says who has an account)
  if (typeof email === "string" && await emails.isExtraEmail(email)) return res.json({ user: { email }, session: null, needsConfirmation: true });
  try {
    const { data, error } = await supabase.auth.signUp({
      email, password,
      // the link in the confirmation email comes back to the app (which signs the person in), not to a blank page
      options: { data: { name, first_name: first || undefined, last_name: last || undefined, phone, preferred_name: preferredName }, emailRedirectTo: `${siteUrl()}/auth/callback` }
    });
    if (error) {
      console.log(`SIGNUP ERROR MESSAGE: ${error.message} (status ${error.status})`);
      return res.status(400).json({ error: friendlyAuthError(error, "I couldn't create your account. Please check your details and try again.") });
    }
    // If "Confirm email" is enabled in Supabase's Auth settings (the default for
    // new projects), signUp succeeds but issues no session until the user clicks
    // the confirmation link in their email — data.session is null in that case.
    // Tell the client explicitly instead of letting it crash on session.access_token.
    // An address that already has an account comes back looking like a new user but with no identities (so nobody can use
    // sign-up to find out who has an account). Only a genuinely new account gets its phone number saved.
    const isNew = data.user && data.user.id && !(Array.isArray(data.user.identities) && data.user.identities.length === 0);
    if (isNew) {
      if (phone) await saveAuthPhone(data.user.id, phone);
      // every new account gets a complete profile row (name, email, phone, preferred name), with or without a phone number
      await profiles.ensure({ ...data.user, email: data.user.email || email, user_metadata: { ...(data.user.user_metadata || {}), name, first_name: first, last_name: last, phone, preferred_name: preferredName } }, { name, preferred_name: preferredName, ...(phone ? { phone } : {}) }).catch(() => {});
    }
    if (!data.session) {
      return res.json({ user: data.user, session: null, needsConfirmation: true });
    }
    // Supabase signed the new account in at once: "Confirm email" is off in its settings. The address has still not been proven, so
    // the same emailed code is asked for here (and the browser is remembered once it is typed).
    if (devices.enabled) {
      await requireDeviceCode(req, res, data, { needsConfirmation: true, verifyType: "login", user: { email: data.user.email }, session: null });
      return;
    }
    res.json({ user: data.user, session: data.session });
  } catch (err) {
    console.error("Signup failed:", err);
    res.status(500).json({ error: "I couldn't create your account right now. Please try again in a moment." });
  }
});

app.post("/auth/login", L.loginIp, L.loginEmail, async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) return res.status(400).json({ error: "Email and password are required." });
  try {
    // an extra (confirmed) email of an account signs in as that account: the password is checked against its main email
    const { data, error } = await supabase.auth.signInWithPassword({ email: await emails.resolveLoginEmail(email), password });
    if (error && isBanError(error)) return bannedReply(res);
    if (error) {
      console.log(`LOGIN ERROR MESSAGE: ${error.message} (status ${error.status})`);
      const unconfirmed = error.code === "email_not_confirmed" || /email not confirmed/i.test(error.message || "");
      return res.status(400).json({ error: friendlyAuthError(error, "I couldn't sign you in. Please check your details and try again."), ...(unconfirmed ? { needsConfirmation: true } : {}) });
    }
    // A suspended or banned account signs in like any other: the password was right, so the emailed code is asked for as well (every
    // time, even from a browser it knows: what the page shows next is private). Only AFTER the code is typed (/auth/verify-code) does
    // the "Access revoked" page say what happened and why. With the email check switched off, it is shown straight away.
    const revoked = await restriction(data.user);
    if (revoked) {
      if (devices.enabled) return requireDeviceCode(req, res, data);
      Promise.resolve().then(() => supabaseAdmin.auth.admin.signOut(data.session.access_token, "global")).catch(() => {});
      return res.json({ revoked });
    }
    syncAuthPhone(data.user);
    profiles.ensureOnce(data.user);
    emails.reconcile(data.user).catch(() => {});
    if (devices.enabled) {
      let known = false;
      try { known = await devices.isTrusted(data.user.id, req.body.deviceToken); }
      catch (e) { console.warn("Device check failed, asking for a code instead:", e && e.message); }
      if (!known) return requireDeviceCode(req, res, data);
    }
    res.json({ user: data.user, session: data.session });
  } catch (err) {
    console.error("Login failed:", err);
    res.status(500).json({ error: "I couldn't sign you in right now. Please try again in a moment." });
  }
});

// handed to the files that register after this one
Object.assign(ctx, { AVATAR_MAX_BYTES, sendLoginCode, passes });
};
