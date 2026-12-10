-- More than one email on an account (Settings -> Profile -> Emails).
--
-- Run it in the Supabase dashboard: SQL Editor -> New query -> paste -> Run. Safe to run again.
--
-- How it works: the account's PRIMARY email is Supabase's own account email (Authentication -> Users). That is where every email the app sends
-- goes. The other addresses live in this table. An address can be used to sign in only after it has been verified with a code emailed to it,
-- and a verified address belongs to exactly one account.
--
-- ONE THING TO CHECK in Supabase: Authentication -> Emails -> Templates. The email that carries the verification code for a NEW address is
-- the "Confirm signup" template, so it must show the code: put {{ .Token }} in it (the same thing the sign-up code window already needs).
-- Sign-ups must also be switched on (Authentication -> Sign In / Providers -> "Allow new users to sign up").

create extension if not exists pgcrypto;

create table if not exists public.user_emails (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users(id) on delete cascade,
  email       text not null check (email = lower(email)),
  verified    boolean not null default false,
  is_primary  boolean not null default false,
  added_at    timestamptz not null default now(),
  verified_at timestamptz
);

-- the same address is listed once per account
create unique index if not exists user_emails_user_email_uidx on public.user_emails (user_id, email);
-- a VERIFIED address belongs to one account only (unverified ones may be waiting on several accounts at once; only the first to confirm keeps it)
create unique index if not exists user_emails_verified_email_uidx on public.user_emails (email) where verified;
-- one primary address per account
create unique index if not exists user_emails_one_primary_uidx on public.user_emails (user_id) where is_primary;
create index if not exists user_emails_email_idx on public.user_emails (email);

-- Same lock as every other table: only the server (service key) can read or write it.
alter table public.user_emails enable row level security;

-- Every existing account's own email becomes its verified, primary one. (The server also does this by itself the first time someone opens
-- Settings, so running this is only a head start.)
insert into public.user_emails (user_id, email, verified, is_primary, verified_at)
select u.id, lower(u.email), true, true, now()
from auth.users u
where u.email is not null and u.email <> ''
on conflict do nothing;
