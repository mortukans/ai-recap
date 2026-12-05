// POST /log-event — anonymous product-analytics sink (funnel events).
// Body: { session_id?, app_version?, build_number?, platform?, os_version?, device_model?,
//         events: [ { event, props?, occurred_at? }, ... ] }   (single `event` object also accepted)
// Stores NO user content — only a whitelisted event name + scalar props + device/app metadata.
// verify_jwt is off so events can be sent even before an anonymous session exists; the Supabase
// gateway still requires the anon apikey. We resolve the user id from the JWT when one is present.
import { createClient } from 'npm:@supabase/supabase-js@2';

// The ONLY event names we accept. Anything else is dropped (keeps the table clean + injection-proof).
const ALLOWED_EVENTS = new Set<string>([
  'app_open',
  'onboarding_complete',
  'recording_started',
  'recap_started',
  'transcript_succeeded',
  'transcript_failed',
  'recap_succeeded',
  'recap_failed',
  'paywall_viewed',
  'purchase_succeeded',
  'purchase_cancelled',
  'ad_offered',
  'ad_completed',
  'ad_failed',
]);

const MAX = { meta: 80, event: 64, propKey: 40, propStr: 120, propKeys: 12, batch: 50, props: 2000 };

function clip(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  return s.length === 0 ? null : s.slice(0, max);
}

// Props must be flat and scalar (string/number/boolean). Strings are clipped; everything else is
// dropped. This is the guard that keeps content/PII out even if a caller is careless.
function sanitizeProps(input: unknown): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
  let n = 0;
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (n >= MAX.propKeys) break;
    const key = clip(k, MAX.propKey);
    if (!key) continue;
    if (typeof v === 'number' && Number.isFinite(v)) out[key] = v;
    else if (typeof v === 'boolean') out[key] = v;
    else if (typeof v === 'string') {
      const s = clip(v, MAX.propStr);
      if (s) out[key] = s;
    } else continue;
    n += 1;
  }
  return out;
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });

  let body: Record<string, unknown> = {};
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return new Response('Bad request', { status: 400 });
  }

  // Best-effort: attribute to the anonymous account when a valid token is present. Never required.
  let userId: string | null = null;
  const authHeader = req.headers.get('authorization');
  if (authHeader) {
    try {
      const anon = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
        global: { headers: { Authorization: authHeader } },
        auth: { persistSession: false },
      });
      const { data } = await anon.auth.getUser();
      userId = data.user?.id ?? null;
    } catch {
      /* anonymous event is fine */
    }
  }

  const envelope = {
    user_id: userId,
    session_id: clip(body.session_id, MAX.meta),
    app_version: clip(body.app_version, MAX.meta),
    build_number: clip(body.build_number, MAX.meta),
    platform: clip(body.platform, MAX.meta),
    os_version: clip(body.os_version, MAX.meta),
    device_model: clip(body.device_model, MAX.meta),
  };

  // Accept a batch (`events: [...]`) or a single top-level `event`.
  const rawList = Array.isArray(body.events)
    ? (body.events as unknown[])
    : body.event
      ? [{ event: body.event, props: body.props, occurred_at: body.occurred_at }]
      : [];

  const rows = rawList
    .slice(0, MAX.batch)
    .map((e) => (e && typeof e === 'object' ? (e as Record<string, unknown>) : {}))
    .map((e) => ({ name: clip(e.event, MAX.event), props: sanitizeProps(e.props), occurred: clip(e.occurred_at, 40) }))
    .filter((e) => e.name && ALLOWED_EVENTS.has(e.name))
    .map((e) => ({
      ...envelope,
      event: e.name,
      props: e.props,
      occurred_at: e.occurred && !Number.isNaN(Date.parse(e.occurred)) ? e.occurred : new Date().toISOString(),
    }));

  if (rows.length === 0) return new Response(null, { status: 204 }); // nothing valid; don't error the client

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false },
  });
  const { error } = await admin.from('analytics_events').insert(rows);
  if (error) return new Response(error.message, { status: 500 });

  return new Response(null, { status: 204 });
});
