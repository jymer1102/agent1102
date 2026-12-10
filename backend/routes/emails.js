// More than one email on an account (/auth/emails*). See lib/emails.js for how it works and supabase/emails.sql for the table.
//   GET    /auth/emails            the account's emails: which are verified, which is the primary one
//   POST   /auth/emails/add        { email }          email a code to a new address (also used to send it again)
//   POST   /auth/emails/verify     { email, code }    the code from that email: the address is now verified and can be used to sign in
//   POST   /auth/emails/primary    { id }             make a verified address the primary one (where the app sends its emails)
//   DELETE /auth/emails/:id                           remove an address (not the primary one)
"use strict";

module.exports = function registerEmails(ctx) {
  const { app, needUser, L, emails, MSG } = ctx;
  const { EmailError } = require("../lib/emails");

  // answers for an EmailError in plain words, and anything else as a generic problem
  const run = async (res, work) => {
    try { res.json(await work()); }
    catch (e) {
      if (e instanceof EmailError) return res.status(e.status).json({ error: e.message, ...e.extra });
      console.error("Emails route failed:", e && e.message ? e.message : e);
      res.status(500).json({ error: MSG.generic });
    }
  };
  const text = v => (typeof v === "string" ? v : "");

  app.get("/auth/emails", needUser, (req, res) => run(res, async () => ({ emails: await emails.list(req.user), max: emails.MAX_EMAILS })));

  app.post("/auth/emails/add", needUser, L.emailPerson, L.emailAddr, (req, res) => run(res, async () => {
    const r = await emails.startAdd(req.user, text((req.body || {}).email));
    return { ok: true, email: r.email, emails: await emails.list(req.user) };
  }));

  app.post("/auth/emails/verify", needUser, L.codeTries, (req, res) => run(res, async () => ({ ok: true, emails: await emails.confirm(req.user, text((req.body || {}).email), text((req.body || {}).code)) })));

  app.post("/auth/emails/primary", needUser, L.emailPerson, (req, res) => run(res, async () => ({ ok: true, ...(await emails.makePrimary(req.user, text((req.body || {}).id))) })));

  app.delete("/auth/emails/:id", needUser, (req, res) => run(res, async () => ({ ok: true, emails: await emails.remove(req.user, String(req.params.id)) })));
};
