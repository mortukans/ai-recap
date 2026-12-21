/**
 * Real-time transcript on the recording screen (Settings → "Transcription while recording" → Real-time).
 * Apple's Speech framework hears the same microphone buffers as the recorder; text is display only —
 * the saved transcript and recap still come from the chunk pipeline after Finish.
 */
import { Recorder, type LiveTranscriptMode } from '@ai-recap/recorder';
import { useEffect, useRef, useState } from 'react';

import i18n from '../../i18n';
import { getLiveTranscriptPref, getRecordingLanguage } from '../../lib/prefs';

export interface LiveTranscriptState {
  /** false = Standard mode (no panel). */
  enabled: boolean;
  /** null while starting. */
  mode: LiveTranscriptMode | null;
  committed: string;
  partial: string;
  /** Language code used for recognition (e.g. "en"). */
  language: string;
}

export function useLiveTranscript(active: boolean): LiveTranscriptState {
  const [state, setState] = useState<LiveTranscriptState>({ enabled: false, mode: null, committed: '', partial: '', language: '' });
  const started = useRef(false);

  useEffect(() => {
    if (!active || started.current) return;
    started.current = true;
    let alive = true;
    const sub = Recorder.addListener('liveTranscript', (e) => {
      if (alive) setState((s) => ({ ...s, committed: e.committed, partial: e.partial }));
    });
    void (async () => {
      if ((await getLiveTranscriptPref()) !== 'realtime') {
        sub.remove();
        return;
      }
      const rec = await getRecordingLanguage();
      const language = rec !== 'auto' ? rec : (i18n.language || 'en');
      if (alive) setState((s) => ({ ...s, enabled: true, language }));
      const mode = await Recorder.startLiveTranscript(language);
      if (alive) setState((s) => ({ ...s, mode }));
    })();
    return () => {
      alive = false;
      sub.remove();
    };
  }, [active]);

  useEffect(() => () => void Recorder.stopLiveTranscript(), []);

  return state;
}
