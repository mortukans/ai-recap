/**
 * Real-time transcript on the recording screen (Settings → "Transcription while recording" → Real-time).
 *
 * Engines, in order of preference:
 *  - stream: microphone PCM → our `live-stt` relay → ElevenLabs Scribe v3 Live (OpenRouter realtime),
 *    text within a second, with speaker labels — every language, incl. Latvian;
 *  - Apple Speech (on-device when available) if the stream can't connect and Apple knows the language;
 *  - pieces: short clips cut at pauses, transcribed one by one (last resort).
 * Display only: the saved transcript and recap still come from the chunk pipeline after Finish.
 */
import { Recorder, type LiveTranscriptMode } from '@ai-recap/recorder';
import { File } from 'expo-file-system';
import { useEffect, useRef, useState } from 'react';

import { supabase, SUPABASE_URL } from '../../api/supabase';
import i18n from '../../i18n';
import { getLiveTranscriptPref, getRecapModels, getRecordingLanguage, setRecapModels } from '../../lib/prefs';
import { getActiveOpenRouterKey } from '../../security/activeKey';

export type LiveEngine = LiveTranscriptMode | 'cloud' | 'stream';

/** One speaker's consecutive words (stream engine with speaker detection). speaker = 1-based. */
export interface LiveTurn {
  speaker: number | null;
  text: string;
}

export interface LiveTranscriptState {
  /** false = Standard mode (no panel). */
  enabled: boolean;
  /** null while starting. */
  mode: LiveEngine | null;
  committed: string;
  partial: string;
  /** Language code used for recognition (e.g. "en"). */
  language: string;
  /** Committed text split by speaker (stream engine only); when set, render this instead of `committed`. */
  turns?: LiveTurn[];
}

/**
 * The cloud model for live pieces: ElevenLabs Scribe — by far the best on Latvian. (Whisper turbo was
 * tried first: on 3-second clips it guessed the language wrong and produced near-translations.)
 */
const CLOUD_LIVE_MODEL = 'elevenlabs';
/** OpenRouter id of ElevenLabs Scribe for BYOK saved transcripts. */
const SAVED_STT_MODEL = 'elevenlabs/scribe-v2';
const CLOUD_CONCURRENCY = 2;
/** Renew the stream session after this long, at the next committed sentence (the relay ends sessions after ~50–75 s). */
const ROTATE_AFTER_MS = 25_000;
/** Speech kept for replay after a dropped session: 60 s of 250 ms packets. */
const MAX_UNCOMMITTED_PACKETS = 240;

interface TranscribeResponse {
  segments?: { text: string }[];
  error?: string;
}

/**
 * A recording made with the stream gets its saved transcript from the same model family (ElevenLabs
 * Scribe) in the same language, so it matches what was on screen — plus exact times and speakers.
 * Stored as this recap's model override (visible and changeable in the recap's settings).
 */
async function pinSavedTranscript(recapId: string | null, language: string): Promise<void> {
  if (!recapId) return;
  const current = await getRecapModels(recapId);
  const byok = (await getActiveOpenRouterKey()) !== null;
  await setRecapModels(recapId, {
    ...current,
    language,
    ...(byok ? { transcriptionModel: SAVED_STT_MODEL } : { transcriptionChoice: 'elevenlabs' as const }),
  });
}

export function useLiveTranscript(active: boolean, recapId?: string | null): LiveTranscriptState {
  const [state, setState] = useState<LiveTranscriptState>({ enabled: false, mode: null, committed: '', partial: '', language: '' });
  const started = useRef(false);
  const recapRef = useRef<string | null>(null);
  useEffect(() => {
    recapRef.current = recapId ?? null;
  }, [recapId]);

  useEffect(() => {
    if (!active || started.current) return;
    started.current = true;
    let alive = true;
    const subs: { remove(): void }[] = [];

    subs.push(
      Recorder.addListener('liveTranscript', (e) => {
        if (alive) setState((s) => ({ ...s, committed: e.committed, partial: e.partial }));
      }),
    );

    // --- cloud engine: ordered results from concurrent requests -------------------------------
    const texts = new Map<number, string>();
    const queue: { uri: string; index: number; duration: number }[] = [];
    let inFlight = 0;
    let nextToShow = 0; // lowest index not yet appended
    let shown = '';
    let hint = 'auto';
    const publish = () => {
      if (nextToShow === 0 && texts.size) nextToShow = Math.min(...texts.keys());
      while (texts.has(nextToShow)) {
        const piece = (texts.get(nextToShow) ?? '').trim();
        texts.delete(nextToShow);
        if (piece) shown = shown ? `${shown} ${piece}` : piece;
        nextToShow++;
      }
      const pending = inFlight > 0 || queue.length > 0;
      if (alive) setState((s) => ({ ...s, committed: shown, partial: pending ? '…' : '' }));
    };
    const pump = () => {
      while (alive && inFlight < CLOUD_CONCURRENCY && queue.length) {
        const seg = queue.shift()!;
        inFlight++;
        void (async () => {
          let text = '';
          try {
            const file = new File(seg.uri);
            const audioBase64 = await file.base64();
            const { data } = await supabase.functions.invoke<TranscribeResponse>('transcribe', {
              body: { audioBase64, format: 'm4a', durationSeconds: seg.duration, languageHint: hint, modelChoice: CLOUD_LIVE_MODEL, live: true },
            });
            text = (data?.segments ?? []).map((x) => x.text.trim()).filter(Boolean).join(' ');
            try {
              file.delete();
            } catch {
              /* ignore */
            }
          } catch {
            /* a lost piece only leaves a gap in the live text */
          }
          inFlight--;
          texts.set(seg.index, text);
          publish();
          pump();
        })();
      }
      publish();
    };
    subs.push(
      Recorder.addListener('liveSegment', (e) => {
        if (nextToShow === 0) nextToShow = e.index;
        queue.push(e);
        pump();
      }),
    );

    // --- stream engine ----------------------------------------------------------------------------
    // The relay connection does not live forever (the relay ends it after ~50–75 s; OpenRouter after
    // 30 min), and anything said since the last committed sentence would be lost with it. So:
    //  - every packet since the last commit is kept (`uncommitted`) and replayed into the next session;
    //  - after ROTATE_AFTER_MS the session is renewed right after a commit (nothing pending), with the
    //    new audio buffered until the new session is ready — no gap, only a moment of delay;
    //  - an unexpected drop reconnects at once and replays what was not committed yet.
    let ws: WebSocket | null = null;
    let ready = false; // current socket got session_started
    let connecting = false;
    let sockOpenedAt = 0;
    let sessionBase = 0; // segment_index restarts at 0 in every session → offset per session
    let streamCommitted = '';
    const uncommitted: string[] = [];
    // segment key → turns. committed_transcript fills a segment without speakers; the following
    // diarized_transcript replaces it with per-speaker turns.
    const segments = new Map<number, LiveTurn[]>();
    const turnsNow = (): LiveTurn[] => {
      const out: LiveTurn[] = [];
      for (const k of [...segments.keys()].sort((a, b) => a - b)) {
        for (const t of segments.get(k) ?? []) {
          const last = out[out.length - 1];
          if (last && (last.speaker === t.speaker || t.speaker === null)) last.text = `${last.text} ${t.text}`;
          else out.push({ ...t });
        }
      }
      return out;
    };
    let failures = 0;
    let streamLang = '';
    const switchToPieces = async () => {
      await Recorder.setLiveStream(false);
      const apple = await Recorder.startLiveTranscript(streamLang);
      if (apple === 'on-device' || apple === 'server') {
        if (alive) setState((s) => ({ ...s, mode: apple, turns: undefined }));
        return;
      }
      const ok = await Recorder.setLiveSegments(true);
      shown = streamCommitted;
      if (alive) setState((s) => ({ ...s, mode: ok ? 'cloud' : 'unsupported' }));
    };
    const sendOn = (sock: WebSocket, pcm: string) => {
      try {
        sock.send(JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: pcm, commit: false, sample_rate: 16000 }));
      } catch {
        /* the close handler takes over */
      }
    };
    const retire = (sock: WebSocket) => {
      // Let a just-committed sentence's speaker labels still arrive, then close.
      setTimeout(() => {
        try {
          sock.close();
        } catch {
          /* ignore */
        }
      }, 4000);
    };
    const connect = async () => {
      if (connecting || ws || !alive) return;
      connecting = true;
      const { data } = await supabase.auth.getSession();
      const jwt = data.session?.access_token ?? '';
      if (!alive) return;
      const url = `${SUPABASE_URL.replace(/^http/, 'ws')}/functions/v1/live-stt?jwt=${encodeURIComponent(jwt)}&lang=${encodeURIComponent(streamLang)}&speakers=1`;
      const sock = new WebSocket(url);
      const base = (sessionBase += 100000);
      let started = false;
      ws = sock;
      ready = false;
      sockOpenedAt = Date.now();
      sock.onopen = () => {
        connecting = false;
      };
      sock.onmessage = (e) => {
        let m: {
          message_type?: string;
          text?: string;
          segment_index?: number;
          words?: { text: string; type?: string; speaker_id?: string }[];
        };
        try {
          m = JSON.parse(String(e.data));
        } catch {
          return;
        }
        const current = ws === sock;
        if (m.message_type === 'session_started') {
          if (!current) return;
          started = true;
          ready = true;
          failures = 0;
          for (const pcm of uncommitted) sendOn(sock, pcm);
        } else if (m.message_type === 'partial_transcript') {
          if (current && alive) setState((s) => ({ ...s, committed: streamCommitted, partial: (m.text ?? '').trim() }));
        } else if (m.message_type === 'committed_transcript') {
          const piece = (m.text ?? '').trim();
          if (piece) streamCommitted = streamCommitted ? `${streamCommitted} ${piece}` : piece;
          const idx = base + (m.segment_index ?? segments.size);
          if (piece && !segments.has(idx)) segments.set(idx, [{ speaker: null, text: piece }]);
          if (current) {
            uncommitted.length = 0;
            // Renew the session now, while nothing is pending.
            if (Date.now() - sockOpenedAt > ROTATE_AFTER_MS) {
              ws = null;
              ready = false;
              retire(sock);
              void connect();
            }
          }
          if (alive) setState((s) => ({ ...s, committed: streamCommitted, partial: current ? '' : s.partial, turns: turnsNow() }));
        } else if (m.message_type === 'diarized_transcript' && m.words && m.segment_index !== undefined) {
          const turns: LiveTurn[] = [];
          for (const w of m.words) {
            const n = Number((w.speaker_id ?? '').replace(/\D/g, ''));
            const speaker = Number.isFinite(n) && (w.speaker_id ?? '') !== '' ? n + 1 : null;
            const last = turns[turns.length - 1];
            if (last && (last.speaker === speaker || w.type === 'spacing')) last.text += w.text;
            else turns.push({ speaker, text: w.text });
          }
          segments.set(
            base + m.segment_index,
            turns.map((t) => ({ ...t, text: t.text.trim() })).filter((t) => t.text),
          );
          if (alive) setState((s) => ({ ...s, turns: turnsNow() }));
        }
      };
      const dropped = () => {
        if (ws !== sock) return; // a retired session closing — expected
        ws = null;
        ready = false;
        connecting = false;
        if (!started) failures++;
        if (!alive) return;
        // The uncommitted speech will be re-sent to the next session, so drop its draft text.
        setState((s) => ({ ...s, partial: '' }));
        if (failures >= 3) void switchToPieces();
        else setTimeout(() => void connect(), failures ? 1000 : 0);
      };
      sock.onerror = dropped;
      sock.onclose = dropped;
    };
    subs.push(
      Recorder.addListener('liveAudio', (e) => {
        uncommitted.push(e.pcm);
        if (uncommitted.length > MAX_UNCOMMITTED_PACKETS) uncommitted.shift();
        if (ws && ready && ws.readyState === WebSocket.OPEN) {
          sendOn(ws, e.pcm);
          return;
        }
        if (!ws && !connecting && failures < 3) void connect();
      }),
    );

    void (async () => {
      if ((await getLiveTranscriptPref()) !== 'realtime') {
        subs.forEach((s) => s.remove());
        return;
      }
      const rec = await getRecordingLanguage();
      const language = rec !== 'auto' ? rec : i18n.language || 'en';
      // Always pin the language for cloud pieces: a few seconds of audio is too little to detect it.
      hint = language.split('-')[0];
      if (alive) setState((s) => ({ ...s, enabled: true, language }));
      streamLang = language.split('-')[0];
      if (await Recorder.setLiveStream(true)) {
        if (alive) setState((s) => ({ ...s, mode: 'stream' }));
        void connect();
        void pinSavedTranscript(recapRef.current, streamLang);
        return;
      }
      // Build without streaming → Apple Speech, then pieces.
      const apple = await Recorder.startLiveTranscript(language);
      if (apple === 'on-device' || apple === 'server') {
        if (alive) setState((s) => ({ ...s, mode: apple }));
        return;
      }
      const ok = await Recorder.setLiveSegments(true);
      if (alive) setState((s) => ({ ...s, mode: ok ? 'cloud' : apple }));
    })();

    return () => {
      alive = false;
      subs.forEach((s) => s.remove());
      try {
        ws?.close();
      } catch {
        /* ignore */
      }
      ws = null;
    };
  }, [active]);

  useEffect(() => () => void Recorder.stopLiveTranscript(), []);

  return state;
}
