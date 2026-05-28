-- Supabase: profiles table for unique usernames
-- Run this in your Supabase project's SQL Editor.

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Case-insensitive uniqueness for @username
create unique index if not exists profiles_username_lower_unique
  on public.profiles (lower(username));

-- Keep usernames predictable for the UI and URL-friendly
alter table public.profiles
  drop constraint if exists profiles_username_format,
  add constraint profiles_username_format
    check (username ~ '^[a-z0-9_]{3,20}$');

alter table public.profiles enable row level security;

drop policy if exists "profiles_select_own" on public.profiles;
drop policy if exists "profiles_insert_own" on public.profiles;
drop policy if exists "profiles_update_own" on public.profiles;

create policy "profiles_select_own"
on public.profiles
for select
using (auth.uid() = id);

create policy "profiles_insert_own"
on public.profiles
for insert
with check (auth.uid() = id);

create policy "profiles_update_own"
on public.profiles
for update
using (auth.uid() = id)
with check (auth.uid() = id);
