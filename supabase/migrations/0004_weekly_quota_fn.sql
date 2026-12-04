-- AI Recap — Free-plan quota moves from per-day to per-WEEK (product change 2026-12-04).
-- Free now allows 5 recaps per week instead of 5 per day. We keep the per-day `daily_quota`
-- table (starts are still recorded per day, which keeps the row small and the index hot) but
-- enforce the cap against the SUM over the current ISO week (Monday 00:00 UTC).
--
-- Returns the number of recaps started this week AFTER this call, or -1 when the weekly cap is
-- already reached (nothing is incremented in that case). Unlimited users pass max_per_week = NULL
-- and always succeed. Mirrors consume_daily_quota (0002), which is left in place for rollback.
create or replace function public.consume_weekly_quota(max_per_week int)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  today date := (now() at time zone 'utc')::date;
  week_start date := (date_trunc('week', now() at time zone 'utc'))::date; -- ISO week: Monday
  started int;
begin
  if uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;

  insert into public.daily_quota (user_id, day, recaps_started)
  values (uid, today, 0)
  on conflict (user_id, day) do nothing;

  -- Lock today's row so concurrent starts for this user serialize before we read the week's sum.
  perform 1 from public.daily_quota
  where user_id = uid and day = today
  for update;

  select coalesce(sum(recaps_started), 0) into started
  from public.daily_quota
  where user_id = uid and day >= week_start;

  if max_per_week is not null and started >= max_per_week then
    return -1;
  end if;

  update public.daily_quota
  set recaps_started = recaps_started + 1
  where user_id = uid and day = today;

  return started + 1;
end;
$$;

revoke all on function public.consume_weekly_quota(int) from public;
grant execute on function public.consume_weekly_quota(int) to authenticated;
