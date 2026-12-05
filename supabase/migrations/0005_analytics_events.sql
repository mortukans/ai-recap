-- AI Recap — anonymous product analytics (funnel events). NO user content, NO PII:
-- only a whitelisted event name, a few scalar props (plan choice, product id, failure bucket,
-- duration), app/device metadata, and the anonymous account id. Mirrors `error_events` (0003):
-- written exclusively by the `log-event` Edge Function via the service role; not client-readable.

create table if not exists public.analytics_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,  -- anonymous account, or null if none yet
  session_id text,                           -- random per-launch id (NOT identity); stitches a funnel
  event text not null,                       -- whitelisted event name (see log-event)
  props jsonb not null default '{}'::jsonb,   -- small, scalar-only; NEVER content/keys/PII
  app_version text,
  build_number text,
  platform text,
  os_version text,
  device_model text,
  occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

alter table public.analytics_events enable row level security;
-- No client policies at all: only the service role (in the Edge Function) inserts; nobody selects.

create index if not exists analytics_events_event_idx on public.analytics_events (event, occurred_at desc);
create index if not exists analytics_events_occurred_idx on public.analytics_events (occurred_at desc);
create index if not exists analytics_events_session_idx on public.analytics_events (session_id, occurred_at);

-- Housekeeping: drop analytics older than 180 days (call from a scheduled task or manually).
create or replace function public.prune_analytics_events()
returns void language sql security definer set search_path = public as $$
  delete from public.analytics_events where occurred_at < now() - interval '180 days';
$$;

-- ---------------------------------------------------------------------------------------------------
-- Read helper (service-role / SQL editor only). A 30-day funnel: one row per step with the count of
-- distinct anonymous accounts that reached it.
-- security_invoker=on makes the view honour the querying role's RLS: the base table has NO select
-- policy, so anon/authenticated get zero rows even if a default grant exists — only the service role
-- (which bypasses RLS) sees data. We also revoke the client grants explicitly, belt and braces.
create or replace view public.analytics_funnel_30d
  with (security_invoker = on) as
  select event, count(distinct user_id) as users, count(*) as events
  from public.analytics_events
  where occurred_at > now() - interval '30 days'
  group by event
  order by users desc;

revoke all on public.analytics_funnel_30d from anon, authenticated;
