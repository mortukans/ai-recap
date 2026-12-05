-- AI Recap — rewarded-ad bonus recap credits (product change 2026-12-05).
-- A Free user who hits the weekly cap can watch a rewarded video ad to earn ONE extra recap.
-- Each earned reward grants a bonus credit; starting a recap spends the weekly allowance first and
-- then a bonus credit. Credits are granted server-side by the `reward-grant` Edge Function.
--
-- COST SAFETY: `grant_bonus_credit` caps grants per day (defence-in-depth until AdMob server-side
-- verification lands), and the per-request fair-use ceiling in the AI functions is the hard limit.

create table if not exists public.bonus_credits (
  user_id uuid primary key references auth.users(id) on delete cascade,
  credits int not null default 0,               -- unspent earned recaps
  granted_total int not null default 0,          -- lifetime grants (abuse signal)
  granted_today int not null default 0,          -- grants on `granted_day`
  granted_day date,
  updated_at timestamptz not null default now()
);

alter table public.bonus_credits enable row level security;
-- The client may READ its own balance (to show "N bonus recaps left"); only the service role writes.
create policy bonus_credits_select_own on public.bonus_credits for select using (auth.uid() = user_id);

-- Grant one bonus credit for a (verified) rewarded-ad view. Caps daily grants to bound cost.
-- Returns the new credit balance, or -1 when the daily grant cap is already reached.
create or replace function public.grant_bonus_credit(max_per_day int default 50)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  today date := (now() at time zone 'utc')::date;
  bal int;
  gtoday int;
begin
  if uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;

  insert into public.bonus_credits (user_id, credits, granted_today, granted_day)
  values (uid, 0, 0, today)
  on conflict (user_id) do nothing;

  select credits, case when granted_day = today then granted_today else 0 end
  into bal, gtoday
  from public.bonus_credits
  where user_id = uid
  for update;

  if max_per_day is not null and gtoday >= max_per_day then
    return -1;
  end if;

  update public.bonus_credits
  set credits = credits + 1,
      granted_total = granted_total + 1,
      granted_today = gtoday + 1,
      granted_day = today,
      updated_at = now()
  where user_id = uid;

  return bal + 1;
end;
$$;

revoke all on function public.grant_bonus_credit(int) from public;
grant execute on function public.grant_bonus_credit(int) to authenticated;

-- Replace consume_weekly_quota (0004): when the weekly cap is reached, spend a bonus credit if the
-- user has one. Behaviour is IDENTICAL to 0004 for users with no bonus credits (coalesce → -1).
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
  bonus int;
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
    -- Weekly allowance exhausted: spend one earned (ad) bonus credit if available.
    select credits into bonus from public.bonus_credits where user_id = uid for update;
    if coalesce(bonus, 0) > 0 then
      update public.bonus_credits set credits = credits - 1, updated_at = now() where user_id = uid;
      update public.daily_quota set recaps_started = recaps_started + 1 where user_id = uid and day = today;
      return started + 1; -- allowed via bonus
    end if;
    return -1; -- no bonus: blocked (same as 0004)
  end if;

  update public.daily_quota
  set recaps_started = recaps_started + 1
  where user_id = uid and day = today;

  return started + 1;
end;
$$;

revoke all on function public.consume_weekly_quota(int) from public;
grant execute on function public.consume_weekly_quota(int) to authenticated;
