-- Per-person AI settings for agent1102: the written preferences from Settings -> AI, and the person's own AI key
-- (Groq, OpenAI, Claude, Gemini, Mistral, DeepSeek, OpenRouter, Meta, or any OpenAI-compatible service).
-- Run this in the Supabase dashboard: SQL Editor -> New query -> paste -> Run.
-- It is safe to run again: run it once more after updating the app, so people can use keys from AIs other than Groq.
-- (Until you do, the chat keeps working normally with the shared key; Groq keys people already saved keep working, and
--  the Settings -> AI page says what is missing if someone tries to save a key for a different AI.)

create table if not exists public.user_settings (
  user_id         uuid primary key references auth.users(id) on delete cascade,
  talk_style      text not null default '' check (char_length(talk_style) <= 1500),  -- "how should the AI talk to me"
  about_me        text not null default '' check (char_length(about_me) <= 1500),    -- "what should the AI know about me"
  ai_provider     text,                                                              -- which AI the key is for: groq, openai, anthropic, gemini, mistral, deepseek, openrouter, meta or custom
  ai_key_enc      text,                                                              -- the person's own key, ENCRYPTED by the server (never stored in plain text)
  ai_key_last4    text,                                                              -- last 4 characters, so the page can show which key is in use
  ai_model        text check (char_length(ai_model) <= 100),                        -- a model name the person typed (empty = the AI's default model)
  ai_base_url     text check (char_length(ai_base_url) <= 200),                     -- only for "custom": the address of the OpenAI-compatible service
  groq_key_enc    text,                                                              -- OLDER columns from the Groq-only version. Kept so existing installs keep working;
  groq_key_last4  text,                                                              --   new keys are saved in the ai_ columns above.
  updated_at      timestamptz not null default now()
);

-- for installs that already have the table from before the any-AI update
alter table public.user_settings add column if not exists ai_provider text;
alter table public.user_settings add column if not exists ai_key_enc text;
alter table public.user_settings add column if not exists ai_key_last4 text;
alter table public.user_settings add column if not exists ai_model text check (char_length(ai_model) <= 100);
alter table public.user_settings add column if not exists ai_base_url text check (char_length(ai_base_url) <= 200);

-- carry over the Groq keys people saved before: same encrypted value, now labelled as a Groq key
update public.user_settings
set ai_provider = 'groq', ai_key_enc = groq_key_enc, ai_key_last4 = groq_key_last4
where groq_key_enc is not null and ai_key_enc is null;

-- Row Level Security ON with NO policies = nobody can read or write this table from a browser.
-- Only the server (service_role key, always filtering by the verified user id) can touch it.
alter table public.user_settings enable row level security;
