create function public.set_activity_seen(p_event_ids uuid[], p_seen boolean)
returns void
language plpgsql security invoker set search_path = ''
as $$
declare
  owner_id uuid := auth.uid();
begin
  if owner_id is null then
    raise exception 'Sign in to update activity' using errcode = '42501';
  end if;
  if p_event_ids is null or cardinality(p_event_ids) > 1000 or p_seen is null then
    raise exception 'Invalid activity update' using errcode = '22023';
  end if;

  if p_seen then
    update public.activity_events
    set new_value = coalesce(new_value, '{}'::jsonb) || jsonb_build_object('acknowledged_at', statement_timestamp())
    where user_id = owner_id and id = any(p_event_ids)
      and new_value->>'acknowledged_at' is null;
  else
    update public.activity_events
    set new_value = nullif(new_value - 'acknowledged_at', '{}'::jsonb)
    where user_id = owner_id and id = any(p_event_ids)
      and new_value ? 'acknowledged_at';
  end if;
end;
$$;

revoke all on function public.set_activity_seen(uuid[], boolean) from public, anon;
grant execute on function public.set_activity_seen(uuid[], boolean) to authenticated;
