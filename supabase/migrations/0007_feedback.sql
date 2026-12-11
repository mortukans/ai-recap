-- AI Recap — in-app feedback ("Ziņot par problēmu" / "Ieteikt funkciju" in Settings).
-- Written only by the `feedback` Edge Function (service role); not client-readable. The message is what
-- the user typed; contact email is optional and only present when the user chose to give it.
create table if not exists public.feedback (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  kind text not null check (kind in ('bug', 'feature')),
  message text not null,
  contact_email text,
  app_version text,
  build_number text,
  platform text,
  os_version text,
  device_model text,
  app_language text,
  plan text,
  status text not null default 'new',            -- new | read | done (for the owner's own triage)
  created_at timestamptz not null default now()
);

alter table public.feedback enable row level security;
-- No client policies: only the service role (Edge Function) inserts; only the owner reads (dashboard).

create index if not exists feedback_created_idx on public.feedback (created_at desc);
create index if not exists feedback_user_idx on public.feedback (user_id, created_at desc);
