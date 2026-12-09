// Game high scores and the profile that shows them (POST /trex-score, /pacman-score, GET /profile).
// (The code below is moved unchanged from the old single-file server.js; shared things arrive through `ctx`.)

module.exports = function registerScores(ctx) {
const { app, supabaseAdmin, auth, MSG, fail, needUser, L, profiles } = ctx;
const { splitName } = require("../lib/profiles");

// The username stored next to each score comes from the user's profile
async function getUsername(userId) {
  const { data: p } = await supabaseAdmin.from("profiles").select("name, email").eq("id", userId).maybeSingle();
  if (p?.name) return p.name;
  // no profile row (or no name on it): fall back to what they signed up with
  const { data: a } = await supabaseAdmin.auth.admin.getUserById(userId);
  const u = a?.user;
  return u?.user_metadata?.name || p?.email?.split("@")[0] || u?.email?.split("@")[0] || "Player";
}

// Each game has its own table (trex_highscores / pacman_highscores) with one row per user:
// user_id, username, high_score, updated_at.
const MAX_SCORE = 10000000; // far above any real game; stops absurd numbers from being stored
function highScoreRoute(table, label) {
  return async (req, res) => {
    const { score, token } = req.body || {};
    if (!token || score == null) return res.status(400).json({ error: "Your score couldn't be saved. Please sign in and try again." });
    if (!Number.isInteger(score) || score < 0) return res.status(400).json({ error: "Scores must be a whole number, 0 or higher." });
    if (score > MAX_SCORE) return res.status(400).json({ error: "That score doesn't look valid." });

    const user = await auth.verify(token);
    if (!user) return res.status(401).json({ error: MSG.session });
    const userId = user.id;

    // Only ever RAISE the stored score. Reading first and then writing left a gap: two requests at the same moment
    // (say 100 and 200) could finish in the wrong order and leave the lower score. So the write itself carries the
    // condition: insert if there is no row yet, otherwise update only where the stored score is lower.
    const username = await getUsername(userId);
    const stamp = new Date().toISOString();
    const { error: insertError } = await supabaseAdmin.from(table).insert({ user_id: userId, username, high_score: score, updated_at: stamp });
    if (insertError) {
      if (insertError.code !== "23505") return fail(res, 500, MSG.generic, insertError); // 23505 = this person already has a row
      const { data: raised, error: updateError } = await supabaseAdmin.from(table)
        .update({ username, high_score: score, updated_at: stamp })
        .eq("user_id", userId).lt("high_score", score).select("user_id");
      if (updateError) return fail(res, 500, MSG.generic, updateError);
      if (!raised || !raised.length) return res.json({ message: "Not a new high score, no update needed" });
    }
    res.json({ message: `${label} high score saved!` });
  };
}

app.post("/trex-score", L.scores, highScoreRoute("trex_highscores", "T-Rex"));
app.post("/pacman-score", L.scores, highScoreRoute("pacman_highscores", "Pac-Man"));

// Get profile (for displaying scores)
app.get("/profile", needUser, async (req, res) => {
  const userId = req.user.id;

  const [profileRes, trexRes, pacmanRes] = await Promise.all([
    supabaseAdmin.from("profiles").select("*").eq("id", userId).maybeSingle(), // ("*" so it keeps working before the preferred_name column exists)
    supabaseAdmin.from("trex_highscores").select("high_score").eq("user_id", userId).maybeSingle(),
    supabaseAdmin.from("pacman_highscores").select("high_score").eq("user_id", userId).maybeSingle(),
  ]);

  if (profileRes.error) return fail(res, 500, MSG.generic, profileRes.error);
  // The sign-in account is the source of truth for the email: it changes when the confirmation link in the email is opened,
  // so the saved copy in profiles can be behind. Report the real one, and any change still waiting for its link.
  const liveEmail = req.user.email || "";
  if (liveEmail && profileRes.data && profileRes.data.email !== liveEmail) {
    supabaseAdmin.from("profiles").update({ email: liveEmail, updated_at: new Date().toISOString() }).eq("id", userId).then(() => {}, () => {});
  }
  profiles.ensureOnce(req.user); // a missing or half-empty profile row is completed in the background
  const row = profileRes.data || {};
  const meta = req.user.user_metadata || {};
  const parts = meta.first_name || meta.last_name ? { first: meta.first_name || "", last: meta.last_name || "" } : splitName(meta.name || row.name || "");
  res.json({
    profile: {
      name: row.name ?? null, first_name: parts.first, last_name: parts.last, email: row.email ?? null, phone: row.phone ?? null, avatar_url: row.avatar_url ?? null,
      // what the AI calls this person: the account's own copy is the one the chat uses, so it wins
      preferred_name: (req.user.user_metadata && req.user.user_metadata.preferred_name) || row.preferred_name || "",
      ...(liveEmail ? { email: liveEmail } : {}),
      pendingEmail: req.user.new_email || null,
      trex_high_score: trexRes.data?.high_score ?? 0,
      pacman_high_score: pacmanRes.data?.high_score ?? 0,
    }
  });
});

};
