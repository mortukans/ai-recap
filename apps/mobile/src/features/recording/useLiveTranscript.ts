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
import NetInfo from '@react-native-community/netinfo';
import { Recorder, type LiveTranscriptMode } from '@ai-recap/recorder';
import { File } from 'expo-file-system';
import { useEffect, useRef, useState } from 'react';

import { supabase, SUPABASE_URL } from '../../api/supabase';
import i18n from '../../i18n';
import { getLiveTranscriptPref, getRecapModels, getRecordingLanguage, setRecapModels } from '../../lib/prefs';
import { getActiveOpenRouterKey } from '../../security/activeKey';
import { LiveStreamClient, type LiveTurn, type SocketLike } from './liveStream';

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
    /** Text shown by the stream before it had to be replaced by a fallback engine. */
    let streamText = '';

    subs.push(
      Recorder.addListener('liveTranscript', (e) => {
        // Apple's recognizer starts from nothing; keep what the stream had already shown above it.
        if (alive) setState((s) => ({ ...s, committed: [streamText, e.committed].filter(Boolean).join(' '), partial: e.partial }));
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

    // --- stream engine (see liveStream.ts) ----------------------------------------------------------
    let online = true;
    let streamLang = '';
    const switchToFallback = async (textSoFar: string) => {
      streamText = textSoFar;
      shown = textSoFar;
      // From here on plain text is shown: `turns` would keep hiding it.
      if (alive) setState((s) => ({ ...s, committed: textSoFar, partial: '', turns: undefined }));
      await Recorder.setLiveStream(false);
      if (!alive) return;
      const apple = await Recorder.startLiveTranscript(streamLang);
      if (apple === 'on-device' || apple === 'server') {
        if (alive) setState((s) => ({ ...s, mode: apple }));
        return;
      }
      if (!alive) return;
      const ok = await Recorder.setLiveSegments(true);
      // With text on screen already, keep showing it rather than an "unsupported" message.
      if (alive) setState((s) => ({ ...s, mode: ok || textSoFar ? 'cloud' : 'unsupported' }));
    };
    const stream = new LiveStreamClient({
      open: async () => {
        const { data } = await supabase.auth.getSession();
        const jwt = data.session?.access_token ?? '';
        const url = `${SUPABASE_URL.replace(/^http/, 'ws')}/functions/v1/live-stt?jwt=${encodeURIComponent(jwt)}&lang=${encodeURIComponent(streamLang)}&speakers=1`;
        return new WebSocket(url) as unknown as SocketLike;
      },
      isOnline: () => online,
      onUpdate: (u) => {
        if (alive) setState((s) => ({ ...s, ...u }));
      },
      onUnavailable: (text) => void switchToFallback(text),
    });
    subs.push(
      Recorder.addListener('liveAudio', (e) => stream.audio(e.pcm)),
      {
        remove: NetInfo.addEventListener((s) => {
          online = s.isConnected !== false && s.isInternetReachable !== false;
        }),
      },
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
        stream.start();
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
      stream.stop();
    };
  }, [active]);

  useEffect(() => () => void Recorder.stopLiveTranscript(), []);

  return state;
}
