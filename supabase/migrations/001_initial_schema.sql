-- OpenKeys Supabase Schema & RLS Migration
-- Run this in Supabase Dashboard -> SQL Editor

-- 1. Profiles table (maps username -> email for username+password login & stores role)
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null,
  email text not null,
  display_name text,
  role text not null default 'user' check (role in ('user', 'admin')),
  created_at timestamptz not null default now()
);

create unique index if not exists profiles_username_lower_idx
  on public.profiles (lower(username));

alter table public.profiles enable row level security;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin'
  );
$$;

-- Profiles RLS: users can read own profile (and admins can read all); users can update own display_name only
create policy "profiles_select_own_or_admin"
  on public.profiles for select
  using (auth.uid() = id or public.is_admin());

create policy "profiles_update_own"
  on public.profiles for update
  using (auth.uid() = id)
  with check (
    auth.uid() = id
    and role = (select p.role from public.profiles p where p.id = auth.uid())
  );

-- Auto-create profile on signup
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_username text;
begin
  v_username := nullif(trim(coalesce(new.raw_user_meta_data->>'username', '')), '');
  if v_username is null then
    v_username := split_part(new.email, '@', 1);
  end if;

  insert into public.profiles (id, username, email, display_name)
  values (
    new.id,
    v_username,
    new.email,
    coalesce(nullif(trim(coalesce(new.raw_user_meta_data->>'display_name', '')), ''), v_username)
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- RPCs for username login & availability check
create or replace function public.get_email_by_username(p_username text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select email from public.profiles
  where lower(username) = lower(trim(p_username))
  limit 1;
$$;

create or replace function public.is_username_available(p_username text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select not exists (
    select 1 from public.profiles
    where lower(username) = lower(trim(p_username))
  );
$$;

grant execute on function public.get_email_by_username(text) to anon, authenticated;
grant execute on function public.is_username_available(text) to anon, authenticated;

-- 2. App-wide configuration (e.g. require_score_approval)
create table if not exists public.app_config (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.app_config enable row level security;

create policy "app_config_select_all"
  on public.app_config for select
  using (true);

create policy "app_config_admin_write"
  on public.app_config for all
  using (public.is_admin())
  with check (public.is_admin());

insert into public.app_config (key, value)
values ('require_score_approval', 'true'::jsonb)
on conflict (key) do nothing;

-- 3. Scores (personal + community/curated library)
create table if not exists public.scores (
  id text primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  owner_username text,
  title text not null,
  composer text,
  difficulty int not null default 1,
  tags text[] not null default '{}',
  visibility text not null default 'private'
    check (visibility in ('private', 'pending', 'public', 'curated', 'rejected')),
  rejection_reason text,
  source_format text,
  source_text text,
  score_json jsonb not null,
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create index if not exists scores_owner_idx on public.scores (owner_id, updated_at desc);
create index if not exists scores_visibility_idx on public.scores (visibility, updated_at desc) where deleted_at is null;

alter table public.scores enable row level security;

-- Enforce approval workflow on insert/update
create or replace function public.enforce_score_visibility()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_require_approval boolean;
begin
  new.updated_at := now();

  if public.is_admin() then
    return new;
  end if;

  -- Non-admins cannot set curated or approved public directly when approval is required
  if new.visibility = 'curated' then
    new.visibility := 'pending';
  end if;

  if new.visibility = 'public' then
    select coalesce((value)::boolean, true) into v_require_approval
    from public.app_config
    where key = 'require_score_approval';

    if coalesce(v_require_approval, true) then
      -- Only keep 'public' if it was already 'public' and content wasn't changed? Safer: require re-approval on publish
      if tg_op = 'INSERT' or old.visibility <> 'public' then
        new.visibility := 'pending';
      end if;
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_enforce_score_visibility on public.scores;
create trigger trg_enforce_score_visibility
  before insert or update on public.scores
  for each row execute function public.enforce_score_visibility();

create policy "scores_select"
  on public.scores for select
  using (
    (deleted_at is null and visibility in ('public', 'curated'))
    or auth.uid() = owner_id
    or public.is_admin()
  );

create policy "scores_insert_own"
  on public.scores for insert
  with check (auth.uid() = owner_id);

create policy "scores_update_own_or_admin"
  on public.scores for update
  using (auth.uid() = owner_id or public.is_admin())
  with check (auth.uid() = owner_id or public.is_admin());

create policy "scores_delete_own_or_admin"
  on public.scores for delete
  using (auth.uid() = owner_id or public.is_admin());

-- 4. User settings
create table if not exists public.user_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  settings jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.user_settings enable row level security;

create policy "user_settings_own"
  on public.user_settings for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- 5. Practice sessions (client-generated UUID id for idempotent upsert)
create table if not exists public.practice_sessions (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  score_id text not null,
  score_title text not null,
  started_at bigint not null,
  duration_sec real not null,
  mode text not null,
  hands text not null,
  tempo_factor real not null,
  source text not null,
  accuracy real not null,
  timing real not null,
  dynamics real,
  stars int not null,
  notes_played int not null,
  skills jsonb
);

create index if not exists practice_sessions_user_idx on public.practice_sessions (user_id, started_at desc);

alter table public.practice_sessions enable row level security;

create policy "practice_sessions_own"
  on public.practice_sessions for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- 6. Measure stats
create table if not exists public.measure_stats (
  user_id uuid not null references auth.users(id) on delete cascade,
  score_id text not null,
  measure int not null,
  attempts int not null,
  mastery real not null,
  last_accuracy real not null,
  updated_at bigint not null,
  primary key (user_id, score_id, measure)
);

alter table public.measure_stats enable row level security;

create policy "measure_stats_own"
  on public.measure_stats for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- 7. Reviews (spaced repetition)
create table if not exists public.reviews (
  user_id uuid not null references auth.users(id) on delete cascade,
  id text not null,
  score_id text not null,
  score_title text not null,
  start_measure int not null,
  end_measure int not null,
  tempo_factor real not null,
  easiness real not null,
  interval real not null,
  repetitions int not null,
  due bigint not null,
  created_at bigint not null,
  deleted_at timestamptz,
  primary key (user_id, id)
);

alter table public.reviews enable row level security;

create policy "reviews_own"
  on public.reviews for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- 8. Lessons
create table if not exists public.lessons (
  user_id uuid not null references auth.users(id) on delete cascade,
  lesson_id text not null,
  stars int not null,
  completed_at bigint,
  primary key (user_id, lesson_id)
);

alter table public.lessons enable row level security;

create policy "lessons_own"
  on public.lessons for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- 9. Daily practice time
create table if not exists public.daily_practice (
  user_id uuid not null references auth.users(id) on delete cascade,
  date text not null,
  seconds real not null,
  primary key (user_id, date)
);

alter table public.daily_practice enable row level security;

create policy "daily_practice_own"
  on public.daily_practice for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- 10. Explicit table privileges for anon & authenticated (RLS still enforces row-level access)
grant usage on schema public to anon, authenticated;
grant select on public.app_config, public.scores to anon, authenticated;
grant select, update on public.profiles to authenticated;
grant insert, update, delete on public.app_config, public.scores to authenticated;
grant select, insert, update, delete on
  public.user_settings,
  public.practice_sessions,
  public.measure_stats,
  public.reviews,
  public.lessons,
  public.daily_practice
to authenticated;

