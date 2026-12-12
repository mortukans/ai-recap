-- AI Recap — AdMob server-side verification (SSV) for rewarded ads.
-- Google calls the `admob-ssv` Edge Function with a signed reward; it is verified there and stored here.
-- The app then calls `reward-grant`, which CLAIMS a verified, unclaimed reward for the calling user —
-- the client can no longer grant itself a credit by saying "I watched an ad".
create table if not exists public.ad_rewards (
  transaction_id text primary key,            -- Google's unique id: makes the callback idempotent
  user_id uuid not null references auth.users(id) on delete cascade,
  ad_unit text,
  reward_amount int,
  created_at timestamptz not null default now(),
  claimed_at timestamptz
);
alter table public.ad_rewards enable row level security;   -- no client policies: service role only
create index if not exists ad_rewards_user_idx on public.ad_rewards (user_id, created_at desc);

-- The old path let any signed-in client grant itself credits via RPC. Close it.
revoke execute on function public.grant_bonus_credit(int) from authenticated;

-- Claim one verified reward (from the last 30 min) for the caller and grant one bonus credit.
-- Returns the new balance, -1 when the daily cap is reached, -2 when no verified reward is waiting.
create or replace function public.claim_ad_reward()
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  tx text;
begin
  if uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  select transaction_id into tx
  from public.ad_rewards
  where user_id = uid and claimed_at is null and created_at > now() - interval '30 minutes'
  order by created_at
  limit 1
  for update skip locked;
  if tx is null then
    return -2;
  end if;
  update public.ad_rewards set claimed_at = now() where transaction_id = tx;
  return public.grant_bonus_credit(50);
end;
$$;
revoke all on function public.claim_ad_reward() from public;
grant execute on function public.claim_ad_reward() to authenticated;
