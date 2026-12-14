-- Numbers for the weekly owner report (tools/report/weekly.mjs). Service role only. Days are Riga time.
create or replace function public.weekly_stats(p_from date, p_to date) returns jsonb
language sql stable security definer set search_path = public as $$
with ev as (select * from analytics_events where (occurred_at at time zone 'Europe/Riga')::date between p_from and p_to),
us as (select * from usage_events where (occurred_at at time zone 'Europe/Riga')::date between p_from and p_to),
er as (select * from error_events where (occurred_at at time zone 'Europe/Riga')::date between p_from and p_to),
daily as (select (occurred_at at time zone 'Europe/Riga')::date as day, count(distinct user_id) as users,
                 count(*) filter (where event = 'recording_started') as recordings
          from ev group by 1)
select jsonb_build_object(
  'users_total', (select count(*) from profiles),
  'users_new', (select count(*) from profiles where (created_at at time zone 'Europe/Riga')::date between p_from and p_to),
  'active_week', (select count(distinct user_id) from ev),
  'returning', (select count(*) from (select user_id from ev group by user_id
                 having count(distinct (occurred_at at time zone 'Europe/Riga')::date) >= 2) x),
  'events', coalesce((select jsonb_object_agg(event, n) from (select event, count(*) n from ev group by event) e), '{}'::jsonb),
  'recording_minutes', (select round(coalesce(sum(recording_seconds), 0) / 60.0) from us),
  'transcription_minutes', (select round(coalesce(sum(transcription_seconds), 0) / 60.0) from us),
  'ai_cost_usd', (select round(coalesce(sum(estimated_cost_micros), 0) / 1e6, 2) from us),
  'unlimited_active', (select count(*) from entitlements where unlimited_active and (unlimited_expires_at is null or unlimited_expires_at > now())),
  'byok_lifetime', (select count(*) from entitlements where byok_lifetime),
  'ad_rewards', (select count(*) from ad_rewards where (created_at at time zone 'Europe/Riga')::date between p_from and p_to),
  'errors', (select count(*) from er),
  'crashes', (select count(*) from er where fatal),
  'top_errors', coalesce((select jsonb_agg(jsonb_build_object('name', name, 'n', n)) from
                 (select coalesce(name, 'error') as name, count(*) n from er group by 1 order by 2 desc limit 3) t), '[]'::jsonb),
  'feedback', (select count(*) from feedback where (created_at at time zone 'Europe/Riga')::date between p_from and p_to),
  'daily', coalesce((select jsonb_agg(jsonb_build_object('day', day, 'players', users, 'count', recordings) order by day) from daily), '[]'::jsonb)
) $$;
revoke all on function public.weekly_stats(date, date) from public, anon, authenticated;
grant execute on function public.weekly_stats(date, date) to service_role;
