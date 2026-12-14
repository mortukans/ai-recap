// POST /recap-generate — hosted LLM completion for every signed-in user (Free + Unlimited; Arch §11).
// Body: LlmRequest from the app { model: 'fast'|'balanced'|'best'|'google'|'openai'|'anthropic'|<ignored>,
//       messages, temperature?, maxOutputTokens?, responseJsonSchema? } plus optional recapId for metering.
// Returns LlmResult { text, model, usage }. Unknown model keys fall back to Google (Gemini).
import {
  LLM_TIERS,
  PROVIDER_TIMEOUT_MS,
  admin,
  callOpenRouter,
  costMicros,
  isProviderTimeout,
  json,
  recordUsage,
  requireFairUse,
  requireUser,
} from '../_shared/hosted.ts';

interface Body {
  model?: string;
  messages: { role: string; content: string }[];
  temperature?: number;
  maxOutputTokens?: number;
  responseJsonSchema?: unknown;
  recapId?: string;
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  const who = await requireUser(req);
  if (who instanceof Response) return who;
  const db = admin();
  // Hosted recaps are open to Free + Unlimited; cost is bounded by the weekly recap quota and fair use.
  const throttled = await requireFairUse(db, who.userId, 'llm');
  if (throttled) return throttled;

  let body: Body;
  try {
    body = (await req.json()) as Body;
  } catch {
    return json({ error: 'bad_json' }, 400);
  }
  if (!Array.isArray(body.messages) || body.messages.length === 0) return json({ error: 'messages_required' }, 400);

  const model = LLM_TIERS[body.model ?? ''] ?? LLM_TIERS.google;
  const payload: Record<string, unknown> = { model, messages: body.messages };
  if (body.temperature !== undefined) payload.temperature = body.temperature;
  if (body.maxOutputTokens !== undefined) payload.max_tokens = body.maxOutputTokens;
  if (body.responseJsonSchema !== undefined) {
    payload.response_format = { type: 'json_schema', json_schema: { name: 'recap', strict: true, schema: body.responseJsonSchema } };
  }

  try {
    // Give up before Supabase's 150 s wall clock so the app gets a clean, retryable 504 (not an opaque 546).
    const r = await callOpenRouter(payload, AbortSignal.timeout(PROVIDER_TIMEOUT_MS));
    await recordUsage(db, {
      user_id: who.userId,
      recap_client_id: body.recapId ?? null,
      input_tokens: r.usage?.prompt_tokens ?? 0,
      output_tokens: r.usage?.completion_tokens ?? 0,
      model: r.model,
      provider: 'openrouter-hosted',
      estimated_cost_micros: costMicros(r.usage),
    });
    return json({
      text: r.text,
      model: r.model,
      usage: r.usage ? { inputTokens: r.usage.prompt_tokens ?? 0, outputTokens: r.usage.completion_tokens ?? 0 } : null,
    });
  } catch (e) {
    const timeout = isProviderTimeout(e);
    console.error(`[recap-generate] ${model} ${timeout ? 'timed out' : 'failed'}: ${String(e).slice(0, 300)}`);
    return timeout ? json({ error: 'provider_timeout' }, 504) : json({ error: String(e).slice(0, 300) }, 502);
  }
});
