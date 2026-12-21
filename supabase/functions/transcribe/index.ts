// POST /transcribe — hosted transcription of ONE audio chunk, for every signed-in user (Free + Unlimited).
// Body: { audioBase64, format: 'm4a', durationSeconds, recapId?, languageHint?: 'auto'|'lv'|'en',
//         modelChoice?: 'elevenlabs'|'google'|'openai'|'microsoft' } (hosted provider choice; the app
//         defaults to ElevenLabs Scribe v2 since 1.4.1, a request without one gets Google/Gemini).
// Returns { language: string|null, segments: [{ start, end, speaker, text }] } with times relative to the chunk.
// Errors: 429 fair_use_exceeded (stop the pass), 504 provider_timeout / 502 provider error (retry the chunk).
// The audio is processed in memory and never stored server-side (Arch §16: no user content at rest).
import {
  DIARIZE_CHOICES,
  PROVIDER_TIMEOUT_MS,
  STT_CHOICES,
  TRANSCRIPTION_MODELS,
  admin,
  callOpenRouter,
  callOpenRouterSTT,
  LIVE_PROVIDER,
  costMicros,
  isProviderTimeout,
  json,
  recordUsage,
  requireFairUse,
  requireUser,
} from '../_shared/hosted.ts';

const SYSTEM_PROMPT = `You are a precise speech-to-text engine. Transcribe the audio verbatim.
The speech is usually Latvian, English, or a mix; keep each utterance in its original language with correct diacritics.
Respond with ONLY a JSON object, no prose, no markdown fences:
{"language":"<dominant ISO 639-1 code>","segments":[{"start":<seconds from audio start>,"end":<seconds>,"speaker":"<Speaker 1|Speaker 2|...>","text":"<utterance>"}]}
Split segments at natural pauses (roughly one sentence each) and whenever the speaker changes. Label distinct voices consistently within this audio as "Speaker 1", "Speaker 2", ... in order of first appearance; use "Speaker 1" if there is clearly only one voice. If there is no speech, return {"language":null,"segments":[]}.`;

interface Body {
  audioBase64: string;
  format?: string;
  durationSeconds?: number;
  recapId?: string;
  languageHint?: string;
  modelChoice?: string;
  /** Real-time piece shown while recording (separate fair-use budget). */
  live?: boolean;
}

const MAX_BASE64 = 12 * 1024 * 1024; // ~9 MB of audio — far above a 60 s AAC chunk

/**
 * Shorter than this there is no speech to transcribe — e.g. the sliver of a fragment left when a
 * recording auto-stops at its limit. Providers can reject near-empty audio outright, which used to fail
 * the whole recap, so answer "no speech" without calling them. (0 = duration unknown → still transcribed.)
 */
const MIN_AUDIO_SECONDS = 0.5;

/** Provider failure → response. Timeouts are 504 (retryable); the reason is logged without any content. */
function providerFailure(choice: string, model: string, e: unknown): Response {
  const timeout = isProviderTimeout(e);
  console.error(`[transcribe] ${choice} (${model}) ${timeout ? 'timed out' : 'failed'}: ${String(e).slice(0, 300)}`);
  return timeout ? json({ error: 'provider_timeout' }, 504) : json({ error: String(e).slice(0, 300) }, 502);
}

/** Normalize model speaker labels to "Speaker N" (rough per-chunk diarization, MVP task M2-5). */
function normalizeSpeaker(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const m = raw.match(/(\d+)/);
  return m ? `Speaker ${m[1]}` : raw.trim() || null;
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  const who = await requireUser(req);
  if (who instanceof Response) return who;
  const db = admin();
  // Hosted transcription is open to Free + Unlimited; cost is bounded by the weekly recap quota and fair use.
  let body: Body;
  try {
    body = (await req.json()) as Body;
  } catch {
    return json({ error: 'bad_json' }, 400);
  }
  const throttled = await requireFairUse(db, who.userId, body.live ? 'live' : 'transcription');
  if (throttled) return throttled;
  const usageProvider = body.live ? LIVE_PROVIDER : 'openrouter-hosted';
  if (!body.audioBase64 || body.audioBase64.length > MAX_BASE64) return json({ error: 'audio_invalid' }, 400);

  const duration = Math.max(0, Number(body.durationSeconds ?? 0));
  if (duration > 0 && duration < MIN_AUDIO_SECONDS) return json({ language: null, segments: [] });
  const hint = body.languageHint && body.languageHint !== 'auto' ? ` The speaker's primary language is "${body.languageHint}".` : '';

  const choice = body.modelChoice ?? 'google';
  const deadline = AbortSignal.timeout(PROVIDER_TIMEOUT_MS);

  // ElevenLabs Scribe / Whisper / MAI-Transcribe via the dedicated speech-to-text endpoint (not chat-audio).
  if (STT_CHOICES.has(choice)) {
    try {
      const stt = await callOpenRouterSTT(TRANSCRIPTION_MODELS[choice], body.audioBase64, body.format ?? 'm4a', {
        signal: deadline,
        // Pinned recording language → ISO-639-1 (zh-Hans → zh); 'auto' keeps detection on for LV/EN mixes.
        language: body.languageHint && body.languageHint !== 'auto' ? body.languageHint.split('-')[0] : undefined,
        diarize: DIARIZE_CHOICES.has(choice) && !body.live, // live pieces: speed over speaker labels
      });
      await recordUsage(db, {
        user_id: who.userId,
        recap_client_id: body.recapId ?? null,
        transcription_seconds: duration,
        model: TRANSCRIPTION_MODELS[choice],
        provider: usageProvider,
      });
      return json({
        language: stt.language,
        segments: stt.segments.map((s) => ({ start: s.start, end: s.end > 0 ? s.end : duration, speaker: s.speaker, text: s.text })),
      });
    } catch (e) {
      return providerFailure(choice, TRANSCRIPTION_MODELS[choice], e);
    }
  }

  const model = TRANSCRIPTION_MODELS[choice] ?? TRANSCRIPTION_MODELS.google;

  try {
    const r = await callOpenRouter({
      model,
      temperature: 0,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        {
          role: 'user',
          content: [
            { type: 'text', text: `Transcribe this ${Math.round(duration)} second recording.${hint}` },
            { type: 'input_audio', input_audio: { data: body.audioBase64, format: body.format ?? 'm4a' } },
          ],
        },
      ],
    }, deadline);

    await recordUsage(db, {
      user_id: who.userId,
      recap_client_id: body.recapId ?? null,
      transcription_seconds: duration,
      input_tokens: r.usage?.prompt_tokens ?? 0,
      output_tokens: r.usage?.completion_tokens ?? 0,
      model: r.model,
      provider: usageProvider,
      estimated_cost_micros: costMicros(r.usage),
    });

    // Lenient parse — the app also tolerates a plain-text reply.
    const trimmed = r.text.trim();
    const jsonText = trimmed.startsWith('{') ? trimmed : trimmed.match(/\{[\s\S]*\}/)?.[0] ?? '';
    try {
      const parsed = JSON.parse(jsonText) as { language?: string | null; segments?: { start?: number; end?: number; text?: string; speaker?: string | null }[] };
      return json({
        language: parsed.language ?? null,
        segments: (parsed.segments ?? [])
          .map((s) => ({
            start: Number(s.start ?? 0),
            end: Number(s.end ?? duration),
            speaker: normalizeSpeaker(s.speaker),
            text: (s.text ?? '').trim(),
          }))
          .filter((s) => s.text.length > 0),
      });
    } catch {
      return json({ language: null, segments: trimmed ? [{ start: 0, end: duration, speaker: null, text: trimmed }] : [] });
    }
  } catch (e) {
    return providerFailure(choice, model, e);
  }
});
