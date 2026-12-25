// WebSocket relay: app ⇄ OpenRouter realtime (ElevenLabs Scribe v2 Realtime) for the live transcript
// shown while recording. The OpenRouter key never leaves the server.
//
//   wss://<project>.supabase.co/functions/v1/live-stt?jwt=<user access token>&lang=lv
//
// Client → server: ElevenLabs Scribe frames, passed through untouched, e.g.
//   {"message_type":"input_audio_chunk","audio_base_64":"<pcm16 16 kHz mono>","commit":false,"sample_rate":16000}
// Server → client: Scribe events (session_started, partial_transcript, committed_transcript, errors)
// plus {"message_type":"relay_error","error":...} when the upstream can't be reached.
// Audio and text are relayed in memory only — nothing is stored (Arch §16). Usage = connected seconds.
import { createClient } from 'npm:@supabase/supabase-js@2';
// npm:ws — Deno's own WebSocket can't set the Authorization header the upstream needs.
import WS from 'npm:ws@8.18.0';
import { LIVE_PROVIDER, admin, recordUsage, requireFairUse } from '../_shared/hosted.ts';

const MODEL_V2 = 'elevenlabs/scribe-v2-realtime';
/** Scribe v3 Live: realtime speaker labels (diarize=true). */
const MODEL_V3 = 'elevenlabs/scribe-v3-live';
const UPSTREAM = 'wss://openrouter.ai/api/alpha/realtime';

async function userFromJwt(jwt: string): Promise<string | null> {
  const anon = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: `Bearer ${jwt}` } },
    auth: { persistSession: false },
  });
  const { data, error } = await anon.auth.getUser();
  return error || !data.user ? null : data.user.id;
}

Deno.serve(async (req) => {
  if ((req.headers.get('upgrade') ?? '').toLowerCase() !== 'websocket') return new Response('WebSocket only', { status: 426 });
  const url = new URL(req.url);
  const userId = await userFromJwt(url.searchParams.get('jwt') ?? '');
  if (!userId) return new Response('Unauthorized', { status: 401 });
  const db = admin();
  const throttled = await requireFairUse(db, userId, 'live');
  if (throttled) return throttled;

  const lang = (url.searchParams.get('lang') ?? '').replace(/[^a-zA-Z-]/g, '').split('-')[0];
  // ?speakers=1 → Scribe v3 Live with diarization (draft labels on partials + diarized_transcript events).
  const speakers = url.searchParams.get('speakers') === '1';
  const MODEL = speakers ? MODEL_V3 : MODEL_V2;
  const params = new URLSearchParams({ model: MODEL, audio_format: 'pcm_16000', commit_strategy: 'vad' });
  if (speakers) params.set('diarize', 'true');
  if (lang) params.set('language_code', lang);

  const { socket: client, response } = Deno.upgradeWebSocket(req);
  const startedAt = Date.now();
  const pending: string[] = [];
  let upstream: WS | null = null;
  let closed = false;

  const closeAll = (why: string) => {
    if (closed) return;
    closed = true;
    try { upstream?.close(); } catch { /* ignore */ }
    try { client.close(1000, why.slice(0, 100)); } catch { /* ignore */ }
    const seconds = (Date.now() - startedAt) / 1000;
    // The worker may be shut down as soon as the socket is closed; without waitUntil the usage row could be
    // lost and the session would not count towards the daily live limit.
    const metering = recordUsage(db, { user_id: userId, transcription_seconds: seconds, model: MODEL, provider: LIVE_PROVIDER });
    // deno-lint-ignore no-explicit-any
    (globalThis as any).EdgeRuntime?.waitUntil?.(metering);
  };

  client.onopen = () => {
    try {
      upstream = new WS(`${UPSTREAM}?${params}`, {
        headers: { Authorization: `Bearer ${Deno.env.get('OPENROUTER_API_KEY')}` },
      });
    } catch (e) {
      client.send(JSON.stringify({ message_type: 'relay_error', error: String(e).slice(0, 200) }));
      closeAll('upstream_failed');
      return;
    }
    upstream.on('open', () => {
      for (const m of pending.splice(0)) upstream!.send(m);
    });
    upstream.on('message', (data: unknown) => {
      if (client.readyState === WebSocket.OPEN) client.send(String(data));
    });
    upstream.on('unexpected-response', (_req: unknown, res: { statusCode?: number }) => {
      const code = res?.statusCode ?? 0;
      console.error('[live-stt] upstream refused', code);
      if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify({ message_type: 'relay_error', error: `upstream_http_${code}` }));
      closeAll('upstream_refused');
    });
    upstream.on('error', (e: Error) => {
      console.error('[live-stt] upstream error', String(e?.message ?? e).slice(0, 200));
      if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify({ message_type: 'relay_error', error: 'upstream_error' }));
    });
    upstream.on('close', (code: number, reason: unknown) => {
      console.log(`[live-stt] upstream closed ${code} ${String(reason).slice(0, 120)}`);
      if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify({ message_type: 'relay_closed', code, reason: String(reason).slice(0, 200) }));
      closeAll('upstream_closed');
    });
  };
  client.onmessage = (e) => {
    const m = typeof e.data === 'string' ? e.data : '';
    if (!m) return;
    if (upstream?.readyState === WS.OPEN) upstream.send(m);
    else if (pending.length < 400) pending.push(m);
  };
  client.onclose = () => closeAll('client_closed');
  client.onerror = () => closeAll('client_error');
  return response;
});
