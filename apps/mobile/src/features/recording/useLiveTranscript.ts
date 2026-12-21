/**
 * Real-time transcript on the recording screen (Settings → "Transcription while recording" → Real-time).
 *
 * Engines, picked per language:
 *  - Apple Speech (instant, on-device when available) for the languages Apple recognizes live;
 *  - stream (e.g. Latvian): microphone PCM → our `live-stt` relay → ElevenLabs Scribe v2 Realtime
 *    (OpenRouter), partial + committed text within a second;
 *  - pieces (fallback when the stream can't connect): short clips cut at pauses, transcribed one by one.
 * Display only: the saved transcript and recap still come from the chunk pipeline after Finish.
 */
import { Recorder, type LiveTranscriptMode } from '@ai-recap/recorder';
import { File } from 'expo-file-system';
import { useEffect, useRef, useState } from 'react';

import { supabase, SUPABASE_URL } from '../../api/supabase';
import i18n from '../../i18n';
import { getLiveTranscriptPref, getRecordingLanguage } from '../../lib/prefs';

export type LiveEngine = LiveTranscriptMode | 'cloud' | 'stream';

export interface LiveTranscriptState {
  /** false = Standard mode (no panel). */
  enabled: boolean;
  /** null while starting. */
  mode: LiveEngine | null;
  committed: string;
  partial: string;
  /** Language code used for recognition (e.g. "en"). */
  language: string;
}

/**
 * The cloud model for live pieces: ElevenLabs Scribe — by far the best on Latvian. (Whisper turbo was
 * tried first: on 3-second clips it guessed the language wrong and produced near-translations.)
 */
const CLOUD_LIVE_MODEL = 'elevenlabs';
const CLOUD_CONCURRENCY = 2;

interface TranscribeResponse {
  segments?: { text: string }[];
  error?: string;
}

export function useLiveTranscript(active: boolean): LiveTranscriptState {
  const [state, setState] = useState<LiveTranscriptState>({ enabled: false, mode: null, committed: '', partial: '', language: '' });
  const started = useRef(false);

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
    let ws: WebSocket | null = null;
    let connecting = false;
    let streamCommitted = '';
    let failures = 0;
    let streamLang = '';
    const backlog: string[] = []; // audio captured while (re)connecting, ~2 s max
    const switchToPieces = async () => {
      await Recorder.setLiveStream(false);
      const ok = await Recorder.setLiveSegments(true);
      shown = streamCommitted;
      if (alive) setState((s) => ({ ...s, mode: ok ? 'cloud' : 'unsupported' }));
    };
    const connect = async () => {
      if (connecting || ws || !alive) return;
      connecting = true;
      const { data } = await supabase.auth.getSession();
      const jwt = data.session?.access_token ?? '';
      const url = `${SUPABASE_URL.replace(/^http/, 'ws')}/functions/v1/live-stt?jwt=${encodeURIComponent(jwt)}&lang=${encodeURIComponent(streamLang)}`;
      const sock = new WebSocket(url);
      ws = sock;
      sock.onopen = () => {
        connecting = false;
      };
      sock.onmessage = (e) => {
        let m: { message_type?: string; text?: string };
        try {
          m = JSON.parse(String(e.data));
        } catch {
          return;
        }
        if (m.message_type === 'session_started') {
          failures = 0;
          for (const pcm of backlog.splice(0)) send(pcm);
        } else if (m.message_type === 'partial_transcript') {
          if (alive) setState((s) => ({ ...s, committed: streamCommitted, partial: (m.text ?? '').trim() }));
        } else if (m.message_type === 'committed_transcript') {
          const piece = (m.text ?? '').trim();
          if (piece) streamCommitted = streamCommitted ? `${streamCommitted} ${piece}` : piece;
          if (alive) setState((s) => ({ ...s, committed: streamCommitted, partial: '' }));
        }
      };
      const dropped = () => {
        if (ws !== sock) return;
        ws = null;
        connecting = false;
        failures++;
        // Session limits (30 min / idle) just reconnect on the next audio; repeated failures → pieces.
        if (failures >= 3 && alive) void switchToPieces();
      };
      sock.onerror = dropped;
      sock.onclose = dropped;
    };
    const send = (pcm: string) => {
      ws?.send(JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: pcm, commit: false, sample_rate: 16000 }));
    };
    subs.push(
      Recorder.addListener('liveAudio', (e) => {
        if (ws && !connecting && ws.readyState === WebSocket.OPEN && backlog.length === 0) {
          send(e.pcm);
          return;
        }
        backlog.push(e.pcm);
        if (backlog.length > 8) backlog.shift();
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
      const apple = await Recorder.startLiveTranscript(language);
      if (apple === 'on-device' || apple === 'server') {
        if (alive) setState((s) => ({ ...s, mode: apple }));
        return;
      }
      // Apple can't do this language live (or Speech Recognition is off) → stream (pieces as fallback).
      streamLang = language.split('-')[0];
      if (await Recorder.setLiveStream(true)) {
        if (alive) setState((s) => ({ ...s, mode: 'stream' }));
        void connect();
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
