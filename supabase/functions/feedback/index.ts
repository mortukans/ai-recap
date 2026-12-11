// POST /feedback — in-app "Report an issue" / "Request a feature".
// Body: { kind: 'bug'|'feature', message, contact_email?, app_version?, build_number?, platform?,
//         os_version?, device_model?, app_language?, plan? }
// Requires the anonymous session (verify_jwt on). Stored in public.feedback (service role only).
// Anti-abuse: max 20 messages per user per 24 h.
import { createClient } from 'npm:@supabase/supabase-js@2';

const MAX = { message: 4000, email: 200, meta: 80 };
const PER_DAY = 20;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function clip(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  return s.length === 0 ? null : s.slice(0, max);
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return json(400, { error: 'bad_request' });
  }

  const anon = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: req.headers.get('authorization') ?? '' } },
    auth: { persistSession: false },
  });
  const { data: who } = await anon.auth.getUser();
  const userId = who.user?.id;
  if (!userId) return json(401, { error: 'unauthorized' });

  const kind = body.kind === 'feature' ? 'feature' : body.kind === 'bug' ? 'bug' : null;
  const message = clip(body.message, MAX.message);
  if (!kind || !message) return json(400, { error: 'missing_fields' });
  const email = clip(body.contact_email, MAX.email);

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false },
  });
  const since = new Date(Date.now() - 86_400_000).toISOString();
  const { count } = await admin.from('feedback').select('id', { count: 'exact', head: true }).eq('user_id', userId).gte('created_at', since);
  if ((count ?? 0) >= PER_DAY) return json(429, { error: 'too_many' });

  const { error } = await admin.from('feedback').insert({
    user_id: userId,
    kind,
    message,
    contact_email: email && EMAIL.test(email) ? email : null,
    app_version: clip(body.app_version, MAX.meta),
    build_number: clip(body.build_number, MAX.meta),
    platform: clip(body.platform, MAX.meta),
    os_version: clip(body.os_version, MAX.meta),
    device_model: clip(body.device_model, MAX.meta),
    app_language: clip(body.app_language, MAX.meta),
    plan: clip(body.plan, MAX.meta),
  });
  if (error) return json(500, { error: 'insert_failed' });
  return json(200, { ok: true });
});
