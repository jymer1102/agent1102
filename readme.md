<div align="center">

# agent1102

![README Banner](backend/public/images/favicon/favicon.png)

An intelligent web space designed to serve as an interactive AI companion experience with some different uses.

</div>

## Setup notes

**Extra emails (Settings → Profile → Emails).** Run `supabase/emails.sql` once in the Supabase SQL Editor. In Supabase → Authentication → Emails → Templates, the **Confirm signup** template must show the code (`{{ .Token }}`), because that is the email a new address is verified with. Sign-ups must be switched on. Until the SQL has run, Settings says so and sign-in keeps working as before.

**Embedding the site on another page.** Any website may show the site in an `<iframe>`; signing in is still required inside it. Discord and GitHub sign-in can't open inside someone else's frame, so there only email sign-in is offered (with a link to open the site in its own tab).

```html
<iframe src="https://YOUR-SITE" style="width:100%;height:700px;border:0" allow="fullscreen; clipboard-write; microphone"></iframe>
```

To limit who may embed it, set `EMBED_ORIGINS` on the server: `none` (only the site itself) or a comma-separated list such as `https://example.com,https://other.org`. Leave it empty to allow everyone. Some browsers (Safari especially) block sign-in storage inside third-party frames; people who hit that can open the site in its own tab.

**Suspensions.** An admin can type a message when suspending or banning someone. That person still signs in with their password and emailed code, and then sees an "Access revoked" page saying whether they are suspended or banned, for how long, and why. Suspensions are stored on the account (`app_metadata.suspension`) rather than as a Supabase ban, because Supabase refuses a banned person's password before the app could ask for the code. Suspensions made by the older version still work; lifting one clears both kinds.

**Quizzes.** `/quiz 25 the French Revolution` or `/quiz the French Revolution, 25 questions` makes exactly that many (up to `QUIZ_MAX_QUESTIONS`, default 50, at most 100). Without a number, the quiz asks how many.
