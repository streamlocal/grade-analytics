alter table public.user_settings
  add column distribution_preferences jsonb,
  add column distribution_reset_at timestamptz,
  add column canvas_reminder jsonb;

create table public.distribution_history (
  user_id uuid not null references auth.users(id) on delete cascade,
  course_id text not null,
  period text not null default '',
  observed_at timestamptz not null check (isfinite(observed_at)),
  grade double precision not null check (grade > '-Infinity' and grade < 'Infinity'),
  average double precision not null check (average > '-Infinity' and average < 'Infinity'),
  primary key (user_id, observed_at, course_id, period)
);
alter table public.distribution_history enable row level security;
revoke all on public.distribution_history from anon, authenticated;
grant select, insert on public.distribution_history to authenticated;
grant select, delete on public.distribution_history to service_role;
create policy "read own distribution history" on public.distribution_history
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "insert own distribution history" on public.distribution_history
  for insert to authenticated with check ((select auth.uid()) = user_id);

create function public.sync_grade_distributions(
  p_user_id uuid,
  p_points jsonb default '[]',
  p_preferences jsonb default '{}',
  p_legacy_preferences jsonb default null
) returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  settings public.user_settings;
  saved_points jsonb;
begin
  if p_user_id is null or p_user_id is distinct from auth.uid() then
    raise exception 'Sign in to this account to sync distributions' using errcode = '42501';
  end if;
  if jsonb_typeof(p_points) is distinct from 'array' or jsonb_array_length(p_points) > 1000
     or jsonb_typeof(p_preferences) is distinct from 'object' or pg_column_size(p_preferences) > 32768
     or (p_legacy_preferences is not null and
         (jsonb_typeof(p_legacy_preferences) <> 'object' or pg_column_size(p_legacy_preferences) > 32768)) then
    raise exception 'Invalid distribution sync data' using errcode = '22023';
  end if;

  if p_points <> '[]' or p_preferences <> '{}' or p_legacy_preferences is not null then
    insert into public.user_settings(user_id) values (p_user_id) on conflict do nothing;
    select * into settings from public.user_settings where user_id = p_user_id for update;
    if p_preferences <> '{}' or (p_legacy_preferences is not null and
        settings.distribution_preferences is null and settings.distribution_reset_at is null) then
      update public.user_settings set distribution_preferences =
        coalesce(distribution_preferences,
          case when distribution_reset_at is null then p_legacy_preferences end, '{}'::jsonb) || p_preferences
      where user_id = p_user_id
      returning * into settings;
    end if;

    insert into public.distribution_history(user_id, course_id, period, observed_at, grade, average)
      select p_user_id, p.id, coalesce(p.period, ''), p.t, p.grade, p.average
      from jsonb_to_recordset(p_points) as p(id text, period text, t timestamptz, grade float8, average float8)
      where settings.distribution_reset_at is null or p.t > settings.distribution_reset_at
      on conflict do nothing;
  else
    select * into settings from public.user_settings where user_id = p_user_id;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', h.course_id, 'period', nullif(h.period, ''), 't', h.observed_at,
    'grade', h.grade, 'average', h.average
  ) order by h.observed_at), '[]') into saved_points
  from (
    select course_id, period, observed_at, grade, average
    from public.distribution_history where user_id = p_user_id
    order by observed_at desc, course_id desc, period desc limit 2000
  ) h;
  return jsonb_build_object('history', saved_points, 'preferences', settings.distribution_preferences);
end;
$$;
revoke all on function public.sync_grade_distributions(uuid, jsonb, jsonb, jsonb) from public, anon;
grant execute on function public.sync_grade_distributions(uuid, jsonb, jsonb, jsonb) to authenticated;

create function public.import_legacy_canvas_reminder(p_user_id uuid, p_reminder jsonb) returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  reminder jsonb;
begin
  if p_user_id is null or p_user_id is distinct from auth.uid() then
    raise exception 'Sign in to this account to sync reminders' using errcode = '42501';
  end if;
  if jsonb_typeof(p_reminder) is distinct from 'object' or pg_column_size(p_reminder) > 4096 then
    raise exception 'Invalid Canvas reminder' using errcode = '22023';
  end if;
  insert into public.user_settings (user_id, canvas_reminder) values (p_user_id, p_reminder)
    on conflict (user_id) do update set canvas_reminder = excluded.canvas_reminder
    where user_settings.canvas_reminder is null and user_settings.distribution_reset_at is null
    returning canvas_reminder into reminder;
  if not found then
    select canvas_reminder into reminder from public.user_settings where user_id = p_user_id;
  end if;
  return reminder;
end;
$$;
revoke all on function public.import_legacy_canvas_reminder(uuid, jsonb) from public, anon;
grant execute on function public.import_legacy_canvas_reminder(uuid, jsonb) to authenticated;

create function public.reset_grade_account_settings(p_user_id uuid) returns void
language plpgsql security invoker set search_path = ''
as $$
begin
  insert into public.user_settings(user_id, distribution_reset_at) values (p_user_id, clock_timestamp())
    on conflict (user_id) do update set distribution_reset_at = clock_timestamp(),
    distribution_preferences = null, canvas_reminder = null, daily_sync = true, appearance = 'current';
  delete from public.distribution_history where user_id = p_user_id;
end;
$$;
revoke all on function public.reset_grade_account_settings(uuid) from public, anon, authenticated;
grant execute on function public.reset_grade_account_settings(uuid) to service_role;
