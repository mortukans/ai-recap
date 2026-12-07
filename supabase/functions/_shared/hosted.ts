// Shared helpers for the hosted-AI Edge Functions (Free + Unlimited, Arch §11 / §16).
// - resolve the caller from their Supabase JWT
// - call OpenRouter with OUR key (never shipped to the client)
// - meter usage into `usage_events`
// Hosted AI is available to every signed-in user now (Free included); cost is bounded by the weekly
// recap quota and the fair-use guards below. `requireUnlimited` is kept for any Unlimited-only feature.
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';

export const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const ATTRIBUTION = { 'HTTP-Referer': 'https://airecap.lv', 'X-Title': 'AI Recap (hosted)' };

/**
 * Recap/summary models, hidden from the client so they change without an app release.
 * `fast`/`balanced`/`best` are the Unlimited tiers; `google`/`openai`/`anthropic` are the Free choice.
 */
export const LLM_TIERS: Record<string, string> = {
  fast: 'google/gemini-2.5-flash-lite',
  balanced: 'google/gemini-2.5-flash-lite',
  best: 'anthropic/claude-sonnet-4',
  google: 'google/gemini-2.5-flash-lite',
  openai: 'openai/gpt-4o-mini',
  anthropic: 'anthropic/claude-3.5-haiku',
};

/**
 * Transcription models per Free choice. Google (Gemini) runs on the chat-audio endpoint; OpenAI uses
 * Whisper via the /audio/transcriptions endpoint (callOpenRouterSTT) — cheap + accurate. Claude can't do
 * speech-to-text, so it isn't offered for transcription at all. 'google' is the default for every plan.
 */
export const TRANSCRIPTION_MODELS: Record<string, string> = {
  google: 'google/gemini-2.5-flash-lite',
  openai: 'openai/whisper-1',
  microsoft: 'microsoft/mai-transcribe-2.5',
  anthropic: 'google/gemini-2.5-flash-lite',
};
/** Transcription choices that go through the dedicated speech-to-text endpoint (not chat-audio). */
export const STT_CHOICES = new Set(['openai', 'microsoft']);
/** Back-compat default (Gemini). */
export const TRANSCRIPTION_MODEL = TRANSCRIPTION_MODELS.google;

export function admin(): SupabaseClient {
  return createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false },
  });
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** Returns the caller's user id, or a 401 Response. */
export async function requireUser(req: Request): Promise<{ userId: string } | Response> {
  const authHeader = req.headers.get('authorization');
  if (!authHeader) return new Response('Unauthorized', { status: 401 });
  const anon = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false },
  });
  const { data, error } = await anon.auth.getUser();
  if (error || !data.user) return new Response('Unauthorized', { status: 401 });
  return { userId: data.user.id };
}

/** Hosted AI is an Unlimited feature; refuse otherwise (402 so the client can show the paywall). */
export async function requireUnlimited(db: SupabaseClient, userId: string): Promise<Response | null> {
  const { data } = await db
    .from('entitlements')
    .select('unlimited_active, unlimited_expires_at')
    .eq('user_id', userId)
    .maybeSingle();
  const exp = data?.unlimited_expires_at ? new Date(data.unlimited_expires_at).getTime() : null;
  const active = !!data?.unlimited_active && (exp === null || exp > Date.now());
  return active ? null : json({ error: 'unlimited_required' }, 402);
}

/**
 * Fair-use guards for hosted AI (Arch §18): generous for real meetings, hostile to abuse.
 * Documented in docs/AI_RECAP_TECHNICAL_ARCHITECTURE.md (Free enforcement) — keep the two in sync.
 */
export const FAIR_USE = {
  /** Transcription minutes per user per rolling 24 h (~11 full 90-min Unlimited recordings a day). */
  transcriptionMinutesPerDay: 1000,
  /** Hosted LLM calls per user per rolling 24 h (recaps + chat). */
  llmCallsPerDay: 400,
};

/**
 * Returns a 429 Response when the caller exceeded the rolling-24h fair-use budget, else null.
 * Reads our own usage_events (service role); never blocks on metering errors.
 */
export async function requireFairUse(
  db: SupabaseClient,
  userId: string,
  kind: 'transcription' | 'llm',
): Promise<Response | null> {
  try {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { data } = await db
      .from('usage_events')
      .select('transcription_seconds, input_tokens, output_tokens')
      .eq('user_id', userId)
      .eq('provider', 'openrouter-hosted')
      .gte('occurred_at', since);
    const rows = data ?? [];
    if (kind === 'transcription') {
      const minutes = rows.reduce((s, r) => s + (r.transcription_seconds ?? 0), 0) / 60;
      if (minutes >= FAIR_USE.transcriptionMinutesPerDay) return json({ error: 'fair_use_exceeded', kind }, 429);
    } else {
      const calls = rows.filter((r) => (r.input_tokens ?? 0) + (r.output_tokens ?? 0) > 0).length;
      if (calls >= FAIR_USE.llmCallsPerDay) return json({ error: 'fair_use_exceeded', kind }, 429);
    }
    return null;
  } catch (_) {
    return null;
  }
}

export interface OpenRouterUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  /** USD credits charged for this call (OpenRouter returns it when usage.include = true). */
  cost?: number;
}

/** Micro-dollars from OpenRouter's cost field (0 when unknown). */
export function costMicros(u: OpenRouterUsage | null): number {
  return u?.cost ? Math.round(u.cost * 1_000_000) : 0;
}

/**
 * Deadline for one provider call made inside an Edge Function. Supabase kills a function at its
 * wall-clock limit (150 s on our plan) with an opaque 546; giving up first returns a clean, retryable
 * 504 the app can retry instead. Leaves headroom for auth, fair-use and metering around the call.
 */
export const PROVIDER_TIMEOUT_MS = 110_000;

/** True when `e` came from a PROVIDER_TIMEOUT_MS deadline (AbortSignal.timeout → TimeoutError). */
export function isProviderTimeout(e: unknown): boolean {
  return e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
}

export async function callOpenRouter(body: Record<string, unknown>, signal?: AbortSignal): Promise<{
  text: string;
  model: string;
  usage: OpenRouterUsage | null;
}> {
  const key = Deno.env.get('OPENROUTER_API_KEY');
  if (!key) throw new Error('OPENROUTER_API_KEY secret is not set');
  const res = await fetch(OPENROUTER_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'content-type': 'application/json', ...ATTRIBUTION },
    body: JSON.stringify({ ...body, usage: { include: true } }),
    signal,
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 300);
    throw new Error(`OpenRouter ${res.status}: ${detail}`);
  }
  const j = (await res.json()) as {
    model?: string;
    usage?: OpenRouterUsage;
    choices?: { message?: { content?: string | { text?: string }[] } }[];
  };
  const content = j.choices?.[0]?.message?.content;
  const text = typeof content === 'string' ? content : Array.isArray(content) ? content.map((p) => p.text ?? '').join('') : '';
  return { text, model: j.model ?? String(body.model), usage: j.usage ?? null };
}

export const OPENROUTER_STT_URL = 'https://openrouter.ai/api/v1/audio/transcriptions';

/**
 * Speech-to-text via OpenRouter's /audio/transcriptions endpoint (Whisper etc.), with OUR key. Returns
 * segments with per-segment times when the model provides them, else one segment for the whole clip.
 */
export async function callOpenRouterSTT(
  model: string,
  audioBase64: string,
  format: string,
  /** One deadline for the whole call, including the plain-json fallback attempt. */
  signal?: AbortSignal,
): Promise<{ language: string | null; segments: { start: number; end: number; text: string }[] }> {
  const key = Deno.env.get('OPENROUTER_API_KEY');
  if (!key) throw new Error('OPENROUTER_API_KEY secret is not set');
  const post = (verbose: boolean) => {
    const body: Record<string, unknown> = { model, input_audio: { data: audioBase64, format } };
    if (verbose) {
      body.response_format = 'verbose_json';
      body.timestamp_granularities = ['segment'];
    }
    return fetch(OPENROUTER_STT_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'content-type': 'application/json', ...ATTRIBUTION },
      body: JSON.stringify(body),
      signal,
    });
  };
  let res = await post(true);
  // Some STT models reject verbose_json / segment timestamps — fall back to a plain transcription.
  if (!res.ok && res.status === 400) {
    const detail = (await res.text().catch(() => '')).slice(0, 300);
    if (/response_format|verbose|timestamp|format|granular/i.test(detail)) res = await post(false);
    else throw new Error(`OpenRouter STT 400: ${detail}`);
  }
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 300);
    throw new Error(`OpenRouter STT ${res.status}: ${detail}`);
  }
  const j = (await res.json()) as {
    text?: string;
    language?: string | null;
    segments?: { start?: number; end?: number; text?: string }[];
  };
  const segs = Array.isArray(j.segments) ? j.segments : [];
  const segments = segs.length
    ? segs
        .map((s) => ({ start: Number(s.start ?? 0), end: Number(s.end ?? 0), text: (s.text ?? '').trim() }))
        .filter((s) => s.text.length > 0)
    : j.text && j.text.trim()
      ? [{ start: 0, end: 0, text: j.text.trim() }]
      : [];
  return { language: j.language ?? null, segments };
}

/** Fire-and-forget metering; never fails the request. */
export async function recordUsage(
  db: SupabaseClient,
  row: {
    user_id: string;
    recap_client_id?: string | null;
    transcription_seconds?: number;
    input_tokens?: number;
    output_tokens?: number;
    model: string;
    provider: string;
    estimated_cost_micros?: number;
  },
): Promise<void> {
  try {
    await db.from('usage_events').insert({
      user_id: row.user_id,
      recap_client_id: row.recap_client_id ?? null,
      transcription_seconds: row.transcription_seconds ?? 0,
      input_tokens: row.input_tokens ?? 0,
      output_tokens: row.output_tokens ?? 0,
      model: row.model,
      provider: row.provider,
      estimated_cost_micros: row.estimated_cost_micros ?? 0,
    });
  } catch (_) {
    /* metering must never break the product */
  }
}
