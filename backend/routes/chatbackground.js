// Chat backgrounds (GET / POST / DELETE /chat-background).
//
// The picture behind someone's chat. It is stored exactly as uploaded (except HEIC photos, which become JPEG so every browser can
// show them) in the public "chat-backgrounds" Supabase Storage bucket. One row per person in the chat_backgrounds table says whose
// it is (user_id + username) and where it lives (image_url), and the same address is copied onto that person's profiles row
// (profiles.chat_background_url). The table and the column come from supabase/schema.sql.
const express = require("express");
const { MAX_BYTES, EXT, UPLOAD_TYPES, sniffImage, svgProblem, heicToJpeg } = require("../lib/chatbackground");

module.exports = function registerChatBackground(ctx) {
const { app, supabaseAdmin, needUser, L, MSG, fail, profiles } = ctx;

const BUCKET = "chat-backgrounds";
const TABLE = "chat_backgrounds";
const NOT_SET_UP = "Chat backgrounds aren't set up on this server yet. The site owner needs to run supabase/schema.sql once.";
const NOT_A_PICTURE = "I can't use that file. Choose a JPG, PNG, GIF, WEBP, SVG, AVIF, BMP or HEIC picture.";

const tableMissing = e => !!e && (["42P01", "PGRST205"].includes(String(e.code || "")) || /relation .* does not exist|schema cache|could not find the table/i.test(String(e.message || "")));

// Create the bucket on startup if it isn't there yet (no manual dashboard step), like the chat-uploads bucket.
(async () => {
  try {
    const { error } = await supabaseAdmin.storage.createBucket(BUCKET, {
      public: true,
      fileSizeLimit: MAX_BYTES,
      allowedMimeTypes: Object.keys(EXT), // the bucket itself also refuses anything that isn't one of these pictures
    });
    if (error && !/already exists|duplicate/i.test(error.message)) {
      console.warn(`WARNING: couldn't create the "${BUCKET}" storage bucket (chat backgrounds need it): ${error.message}`);
    }
  } catch (err) {
    console.warn("WARNING: chat background bucket check failed:", err && err.message ? err.message : err);
  }
})();

// Delete a person's stored background files (all of them, or all except `keep`).
async function removeChatBackgrounds(userId, keep) {
  const { data: files } = await supabaseAdmin.storage.from(BUCKET).list(userId, { limit: 100 });
  const stale = (files || []).map(f => `${userId}/${f.name}`).filter(p => p !== keep);
  if (stale.length) await supabaseAdmin.storage.from(BUCKET).remove(stale);
}

// The name shown beside the picture in the table: the account's name, else the start of the email (like saved chats do).
function usernameFor(user) {
  const m = user.user_metadata || {};
  for (const v of [m.name, m.full_name, String(user.email || "").split("@")[0]]) if (typeof v === "string" && v.trim()) return v.trim();
  return null;
}

// What the page asks for when it opens: this person's current background (or none).
app.get("/chat-background", needUser, async (req, res) => {
  const { data, error } = await supabaseAdmin.from(TABLE).select("image_url, content_type, updated_at").eq("user_id", req.user.id).maybeSingle();
  if (error) {
    if (tableMissing(error)) return res.json({ background: null }); // not set up yet: same as having no background
    return fail(res, 500, MSG.generic, error);
  }
  res.json({ background: data ? { image_url: data.image_url, content_type: data.content_type || null, updated_at: data.updated_at || null } : null });
});

// The page POSTs the picture itself as the body (Content-Type: image/...). The sign-in is checked BEFORE the body is read.
app.post("/chat-background", needUser, L.chatBackground, express.raw({ type: UPLOAD_TYPES, limit: MAX_BYTES }), async (req, res) => {
  const user = req.user, userId = user.id;
  if (!Buffer.isBuffer(req.body) || req.body.length === 0) return res.status(400).json({ error: "Choose a picture to use as your chat background." });

  // go by what the file really is, not by what the browser said
  let type = sniffImage(req.body), bytes = req.body;
  if (!type) return res.status(400).json({ error: NOT_A_PICTURE });
  if (type === "image/svg+xml") {
    const problem = svgProblem(bytes.toString("utf8"));
    if (problem) return res.status(400).json({ error: `That SVG can't be used because it contains ${problem}. Choose a plain picture.` });
  }
  if (type === "image/heic") {
    try { bytes = await heicToJpeg(bytes); type = "image/jpeg"; }
    catch (e) { return fail(res, 422, "I couldn't read that HEIC photo. Try saving it as a JPG or PNG and choosing that instead.", e); }
  }

  // A new filename per upload means the CDN / browser never serves a stale picture.
  const filePath = `${userId}/background-${Date.now()}.${EXT[type]}`;
  const { error: uploadErr } = await supabaseAdmin.storage.from(BUCKET).upload(filePath, bytes, { contentType: type, cacheControl: "31536000", upsert: false });
  if (uploadErr) return fail(res, 500, MSG.generic, uploadErr);
  const image_url = supabaseAdmin.storage.from(BUCKET).getPublicUrl(filePath).data.publicUrl;

  const { error: dbErr } = await supabaseAdmin.from(TABLE).upsert(
    { user_id: userId, username: usernameFor(user), image_url, content_type: type, updated_at: new Date().toISOString() },
    { onConflict: "user_id" }
  );
  if (dbErr) {
    await supabaseAdmin.storage.from(BUCKET).remove([filePath]); // no picture left behind that nothing points to
    return tableMissing(dbErr) ? res.status(503).json({ error: NOT_SET_UP }) : fail(res, 500, MSG.generic, dbErr);
  }

  // show it on the profile too (the database also does this itself, see supabase/schema.sql); the saved background stands either way
  const profileErr = await profiles.ensure(user, { chat_background_url: image_url }).catch(e => e);
  if (profileErr) console.warn("Could not copy the chat background onto the profile:", profileErr.message || profileErr);

  // Only one background per person is kept, so storage doesn't grow with every change.
  removeChatBackgrounds(userId, filePath).catch(err => console.warn("Chat background cleanup failed:", err.message));
  res.json({ success: true, background: { image_url, content_type: type } });
});

// Remove the picture (the image button's window: "Remove image"). Safe to call when there is none.
app.delete("/chat-background", needUser, async (req, res) => {
  const user = req.user, userId = user.id;
  const { error } = await supabaseAdmin.from(TABLE).delete().eq("user_id", userId);
  if (error && !tableMissing(error)) return fail(res, 500, MSG.generic, error);
  await removeChatBackgrounds(userId).catch(err => console.warn("Chat background cleanup failed:", err.message));
  const profileErr = await profiles.ensure(user, { chat_background_url: null }).catch(e => e); // (the database also does this itself, see supabase/schema.sql)
  if (profileErr) console.warn("Could not clear the chat background on the profile:", profileErr.message || profileErr);
  res.json({ success: true, background: null });
});

// used by routes/auth.js when an account is deleted (Storage isn't reached by the database's cascade)
Object.assign(ctx, { CHAT_BG_MAX_BYTES: MAX_BYTES, removeChatBackgrounds });

};
