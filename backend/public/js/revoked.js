// The "Access revoked" page: shown to someone whose account was suspended or banned, AFTER they have signed in the normal way
// (password, then the emailed code). It says which it is, for how long, and the reason the admin wrote.
// The server sends { status: "suspended" | "banned", until: ISO date | null, reason, since } (lib/suspensions.js).
window.agent1102Revoked = (() => {
  const screen = document.getElementById("revoked-screen");
  const $ = id => document.getElementById(id);

  // 90 minutes -> "1 hour 30 minutes" is more than anyone needs: the biggest unit, rounded ("3 days", "12 hours", "45 minutes")
  function span(ms) {
    const mins = Math.max(1, Math.round(ms / 60000));
    if (mins >= 2 * 24 * 60) return `${Math.round(mins / (24 * 60))} days`;
    if (mins >= 24 * 60) return "1 day";
    if (mins >= 120) return `${Math.round(mins / 60)} hours`;
    if (mins >= 60) return "1 hour";
    return `${mins} minute${mins === 1 ? "" : "s"}`;
  }

  // what the page says, as plain text (kept apart from the DOM so it can be checked on its own)
  function describe(r, now = Date.now()) {
    const banned = !r || r.status === "banned" || !r.until;
    const reason = r && typeof r.reason === "string" && r.reason.trim() ? r.reason.trim() : "";
    let duration = "Permanent. There is no end date.";
    if (!banned) {
      const until = new Date(r.until), ends = until.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
      const since = r.since ? Date.parse(r.since) : NaN;
      const total = Number.isFinite(since) ? Date.parse(r.until) - since : NaN;
      const left = Date.parse(r.until) - now;
      duration = (Number.isFinite(total) && total > 0 ? `${span(total)}, ` : "") + `until ${ends}` + (left > 0 ? ` (${span(left)} left)` : "");
    }
    return {
      status: banned ? "banned" : "suspended",
      headline: banned ? "Your account has been banned." : "Your account has been suspended.",
      kind: banned ? "Banned" : "Suspended",
      duration,
      reason: reason || "No reason was given.",
    };
  }

  function show(r) {
    const d = describe(r);
    $("revoked-headline").textContent = d.headline;
    $("revoked-kind").textContent = d.kind;
    $("revoked-duration").textContent = d.duration;
    $("revoked-reason").textContent = d.reason;
    screen.dataset.status = d.status;
    screen.style.display = "flex";
    $("revoked-back").focus();
  }
  function hide() { screen.style.display = "none"; }

  $("revoked-back").addEventListener("click", () => { hide(); const e = document.getElementById("auth-email"); if (e) e.focus(); });
  return { show, hide, describe };
})();
