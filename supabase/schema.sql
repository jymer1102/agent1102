-- agent1102 database tables (everything except long-term memory, which lives in memory.sql).
--
-- IMPORTANT: this file was written by reading what server.js saves and loads. It was NOT exported from your live
-- Supabase project, so compare it with your Table Editor before relying on it. It is safe to run on a project that
-- already has these tables: "create table if not exists" leaves existing tables alone, "add column if not exists"
-- only fills in missing columns, and turning on Row Level Security does not affect the server (see below).
--
-- Run it in the Supabase dashboard: SQL Editor -> New query -> paste -> Run.
--
-- Storage buckets are not in SQL: the server creates the public "chat-uploads" and "chat-backgrounds" buckets by itself,
-- and the "avatars" bucket (public) holds profile pictures.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- profiles
create table if not exists public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  name        text,
  email       text,
  phone       text,
  avatar_url  text,
  updated_at  timestamptz not null default now()
);
alter table public.profiles add column if not exists name text;
alter table public.profiles add column if not exists email text;
alter table public.profiles add column if not exists phone text;
alter table public.profiles add column if not exists avatar_url text;
alter table public.profiles add column if not exists updated_at timestamptz not null default now();
-- what the AI calls the person (sign-up and Settings -> Profile), and their best scores (kept up to date by the triggers further down)
alter table public.profiles add column if not exists preferred_name text;
alter table public.profiles add column if not exists trex_high_score integer not null default 0;
alter table public.profiles add column if not exists pacman_high_score integer not null default 0;

-- ---------------------------------------------------------------- saved chats
-- Each row says who wrote it: user_id is the exact account (and is what every lookup uses); author is that person's name,
-- so the Table Editor shows who a chat belongs to without looking the id up. (username holds the same name and is kept for
-- older code; email and phone are the account's contact details at the time of saving.)
-- The page makes a chat's id from the clock (a number of milliseconds), so two people could in theory pick the same
-- id. The primary key is (user_id, id) so that never matters: each person's chats are their own. (The server also
-- refuses to save over a chat id that belongs to someone else.)
create table if not exists public.chats (
  id          text not null,
  user_id     uuid not null references auth.users(id) on delete cascade,
  author      text,
  username    text,
  email       text,
  phone       text,
  title       text,
  history     jsonb not null default '[]'::jsonb,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (user_id, id)
);
-- for projects whose chats table was made before these columns existed (what chats.sql was meant to do)
alter table public.chats add column if not exists author text;
alter table public.chats add column if not exists username text;
alter table public.chats add column if not exists email text;
alter table public.chats add column if not exists phone text;
alter table public.chats add column if not exists updated_at timestamptz not null default now();
create index if not exists chats_user_created_idx on public.chats (user_id, created_at desc);
-- fill in the author of chats saved before this column existed: the saved name, else the profile's name, else the start of the email
update public.chats c
set author = coalesce(
  nullif(c.username, ''),
  (select nullif(p.name, '') from public.profiles p where p.id = c.user_id),
  (select nullif(split_part(u.email, '@', 1), '') from auth.users u where u.id = c.user_id)
)
where c.author is null or c.author = '';

-- OPTIONAL, only if your existing chats table has "id" alone as its primary key (check in the Table Editor):
-- this makes it match the table above. Not needed for safety, because the server now checks chat ownership.
--   alter table public.chats drop constraint chats_pkey;
--   alter table public.chats add primary key (user_id, id);

-- ---------------------------------------------------------------- game high scores (one row per person)
create table if not exists public.trex_highscores (
  user_id     uuid primary key references auth.users(id) on delete cascade,
  username    text,
  high_score  integer not null default 0 check (high_score >= 0),
  updated_at  timestamptz not null default now()
);
create table if not exists public.pacman_highscores (
  user_id     uuid primary key references auth.users(id) on delete cascade,
  username    text,
  high_score  integer not null default 0 check (high_score >= 0),
  updated_at  timestamptz not null default now()
);

-- for score tables that were made by hand: make sure every column the server writes is there
alter table public.trex_highscores   add column if not exists username   text;
alter table public.trex_highscores   add column if not exists high_score integer not null default 0;
alter table public.trex_highscores   add column if not exists updated_at timestamptz not null default now();
alter table public.pacman_highscores add column if not exists username   text;
alter table public.pacman_highscores add column if not exists high_score integer not null default 0;
alter table public.pacman_highscores add column if not exists updated_at timestamptz not null default now();

-- ---------------------------------------------------------------- locking the tables to the server
-- Row Level Security ON with NO policies = nobody can read or write these tables from a browser or with the public
-- (anon) key. Only the server can, because it uses the service_role key, which bypasses RLS, and it always filters
-- by the verified user. Nothing in the web page talks to Supabase directly, so nothing is lost by this.
-- Without it, anyone holding your project's public key could read or change every table through Supabase's API.
alter table public.profiles          enable row level security;
alter table public.chats             enable row level security;
alter table public.trex_highscores   enable row level security;
alter table public.pacman_highscores enable row level security;

-- ================================================================ profiles: complete rows, scores, phone numbers
-- (added December 2026. Safe to run again.)

-- ---------------------------------------------------------------- 1. every account gets a complete profile row
-- Older code saved a phone number as a row holding ONLY { id, phone }, so some rows have a number and no name or email.
-- This makes a row for every account that has none, and fills in what is missing from the account itself (auth.users).
-- auth.users keeps a phone number as digits only ("13145550123"); the profile shows it with a "+" ("+13145550123").
insert into public.profiles (id, email, name, phone)
select u.id,
       u.email,
       nullif(coalesce(u.raw_user_meta_data->>'name', u.raw_user_meta_data->>'full_name'), ''),
       case when coalesce(regexp_replace(u.phone, '\D', '', 'g'), '') <> '' then '+' || regexp_replace(u.phone, '\D', '', 'g') end
from auth.users u
where not exists (select 1 from public.profiles p where p.id = u.id);

update public.profiles p
set email = coalesce(nullif(p.email, ''), u.email),
    name  = coalesce(nullif(p.name, ''), nullif(coalesce(u.raw_user_meta_data->>'name', u.raw_user_meta_data->>'full_name'), '')),
    phone = coalesce(
              case when coalesce(regexp_replace(u.phone, '\D', '', 'g'), '') <> '' then '+' || regexp_replace(u.phone, '\D', '', 'g') end,
              nullif(p.phone, '')),
    preferred_name = coalesce(nullif(p.preferred_name, ''), nullif(left(u.raw_user_meta_data->>'preferred_name', 40), '')),
    updated_at = now()
from auth.users u
where u.id = p.id
  and (   coalesce(p.email, '') = '' or coalesce(p.name, '') = '' or coalesce(p.phone, '') = ''
       or (coalesce(regexp_replace(u.phone, '\D', '', 'g'), '') <> '' and p.phone is distinct from '+' || regexp_replace(u.phone, '\D', '', 'g'))
       or (coalesce(p.preferred_name, '') = '' and coalesce(u.raw_user_meta_data->>'preferred_name', '') <> ''));

-- ---------------------------------------------------------------- 2. high scores show on the profile
-- The server writes a score to trex_highscores / pacman_highscores. These triggers copy it onto the person's profile row
-- (making the row if it is missing), so both scores are visible in Table Editor -> profiles.
create or replace function public.copy_game_score_to_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email, name, phone)
  select u.id, u.email,
         nullif(coalesce(u.raw_user_meta_data->>'name', u.raw_user_meta_data->>'full_name'), ''),
         case when coalesce(regexp_replace(u.phone, '\D', '', 'g'), '') <> '' then '+' || regexp_replace(u.phone, '\D', '', 'g') end
  from auth.users u
  where u.id = new.user_id
  on conflict (id) do nothing;

  if tg_table_name = 'trex_highscores' then
    update public.profiles set trex_high_score = new.high_score, updated_at = now() where id = new.user_id;
  else
    update public.profiles set pacman_high_score = new.high_score, updated_at = now() where id = new.user_id;
  end if;
  return new;
end;
$$;
-- only the triggers use it: nobody can call it through the API
revoke all on function public.copy_game_score_to_profile() from public, anon, authenticated;

drop trigger if exists trex_score_to_profile on public.trex_highscores;
create trigger trex_score_to_profile
  after insert or update of high_score on public.trex_highscores
  for each row execute function public.copy_game_score_to_profile();

drop trigger if exists pacman_score_to_profile on public.pacman_highscores;
create trigger pacman_score_to_profile
  after insert or update of high_score on public.pacman_highscores
  for each row execute function public.copy_game_score_to_profile();

-- scores that were saved before today
update public.profiles p set trex_high_score = t.high_score
from public.trex_highscores t where t.user_id = p.id and p.trex_high_score is distinct from t.high_score;
update public.profiles p set pacman_high_score = g.high_score
from public.pacman_highscores g where g.user_id = p.id and p.pacman_high_score is distinct from g.high_score;

-- ---------------------------------------------------------------- 3. CHECK, do not run blindly: profile rows that are still empty
-- After the steps above, a row with a phone number and no email AND no name belongs to an account that has neither in
-- Authentication -> Users either. That is what a phone-only sign-up looks like. The app only signs people up with an email, so these
-- were made some other way: see the note about turning off the Phone provider in Authentication -> Providers.
--   select p.id, p.phone, u.created_at, u.last_sign_in_at
--   from public.profiles p join auth.users u on u.id = p.id
--   where coalesce(p.email, '') = '' and coalesce(p.name, '') = ''
--   order by u.created_at desc;
-- And to see whether something else of yours (a trigger on auth.users, say) is making profile rows:
--   select event_object_table, trigger_name, action_statement from information_schema.triggers where event_object_schema in ('auth', 'public');

-- ================================================================ chat backgrounds
-- (added December 2026. Safe to run again.)
-- The picture behind someone's chat. The file itself is in the public "chat-backgrounds" Storage bucket (the server creates it);
-- this table has one row per person saying whose it is and where it lives. The person's name is kept up to date by the server when
-- they change it. Row Level Security is on with no policies, like the other tables: only the server (service_role) can use it.
create table if not exists public.chat_backgrounds (
  user_id      uuid primary key references auth.users(id) on delete cascade,
  username     text,
  image_url    text not null,
  content_type text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
-- for a table that was made by hand: make sure every column the server writes is there
alter table public.chat_backgrounds add column if not exists username     text;
alter table public.chat_backgrounds add column if not exists image_url    text;
alter table public.chat_backgrounds add column if not exists content_type text;
alter table public.chat_backgrounds add column if not exists created_at   timestamptz not null default now();
alter table public.chat_backgrounds add column if not exists updated_at   timestamptz not null default now();
alter table public.chat_backgrounds enable row level security;

-- ---------------------------------------------------------------- the background shows on the profile
-- profiles.chat_background_url is the same address as chat_backgrounds.image_url, so both are visible in Table Editor -> profiles.
-- The server writes it, and this trigger keeps it right whenever the table changes (including edits made by hand in the dashboard).
alter table public.profiles add column if not exists chat_background_url text;

create or replace function public.copy_chat_background_to_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    update public.profiles set chat_background_url = null, updated_at = now() where id = old.user_id;
    return old;
  end if;

  insert into public.profiles (id, email, name, phone)
  select u.id, u.email,
         nullif(coalesce(u.raw_user_meta_data->>'name', u.raw_user_meta_data->>'full_name'), ''),
         case when coalesce(regexp_replace(u.phone, '\D', '', 'g'), '') <> '' then '+' || regexp_replace(u.phone, '\D', '', 'g') end
  from auth.users u
  where u.id = new.user_id
  on conflict (id) do nothing;

  update public.profiles set chat_background_url = new.image_url, updated_at = now() where id = new.user_id;
  return new;
end;
$$;
-- only the trigger uses it: nobody can call it through the API
revoke all on function public.copy_chat_background_to_profile() from public, anon, authenticated;

drop trigger if exists chat_background_to_profile on public.chat_backgrounds;
create trigger chat_background_to_profile
  after insert or update of image_url or delete on public.chat_backgrounds
  for each row execute function public.copy_chat_background_to_profile();

-- backgrounds saved before this trigger existed
update public.profiles p set chat_background_url = b.image_url
from public.chat_backgrounds b where b.user_id = p.id and p.chat_background_url is distinct from b.image_url;

-- ================================================================ several emails per account
-- (added December 2026. Safe to run again.)
-- Supabase Auth keeps ONE email per account. This table is the app's list of every email an account can sign in with:
--   - its main email (is_primary = true: the one Supabase has, where sign-in codes and resets are sent), and
--   - extra emails the person added in Settings. An extra email has verified_at = null until the confirmation email Supabase sent to it
--     is opened; only a VERIFIED email can be used to sign in. (The same address can never belong to two accounts.)
-- The server keeps it up to date (routes/authemail.js, lib/emails.js). Row Level Security is on with no policies: only the server can use it.
create table if not exists public.account_emails (
  email        text primary key check (email = lower(email)),
  user_id      uuid not null references auth.users(id) on delete cascade,
  verified_at  timestamptz,
  is_primary   boolean not null default false,
  created_at   timestamptz not null default now()
);
create index if not exists account_emails_user_idx on public.account_emails (user_id);
create unique index if not exists account_emails_one_primary on public.account_emails (user_id) where is_primary;
alter table public.account_emails enable row level security;

-- every account's current email is its main one
insert into public.account_emails (email, user_id, verified_at, is_primary)
select lower(u.email), u.id, u.email_confirmed_at, true
from auth.users u
where coalesce(u.email, '') <> ''
on conflict (email) do nothing;
