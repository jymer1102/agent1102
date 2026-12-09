-- Trusted devices for agent1102: the browsers a person has already confirmed with an emailed code.
-- Signing in from a browser that is NOT in this list (or sitting unused for 90 days) asks for a code sent to the account's email.
-- Run this in the Supabase dashboard: SQL Editor -> New query -> paste -> Run. Safe to run again.
-- (Until you run it, sign-in works as before with no new-device check, and the server log says the table is missing.)
--
-- The browser keeps a long random secret; only a one-way fingerprint of it (mixed with the account id) is stored here,
-- so a copy of this table can't be used to pretend to be a trusted browser.

create table if not exists public.trusted_devices (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references auth.users(id) on delete cascade,
  token_hash    text not null,                         -- sha256 of "<user id>:<browser secret>"
  label         text not null default '' check (char_length(label) <= 120),  -- e.g. "Chrome on Windows", just to recognise it
  created_at    timestamptz not null default now(),
  last_used_at  timestamptz not null default now(),
  unique (user_id, token_hash)
);
create index if not exists trusted_devices_user_idx on public.trusted_devices (user_id, last_used_at desc);

-- Row Level Security ON with NO policies = nobody can read or write this table from a browser.
-- Only the server (service_role key) can touch it.
alter table public.trusted_devices enable row level security;
