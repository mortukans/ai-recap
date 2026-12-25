/**
 * Recording controller hook (MVP task M1-8). Bridges the native recorder to the DB: creates the recap,
 * persists chunks as they close, tracks duration, and finalizes on stop. Tolerant of a missing native
 * module (before a development build) — surfaces an error instead of crashing.
 */
import { startProcessingActivityNow } from '../recap/processingLiveActivity';
import { DEFAULT_SETTINGS, FREE_CAPABILITIES, checkRecordingIntegrity } from '@ai-recap/core';
import { Recorder } from '@ai-recap/recorder';
import { useCallback, useEffect, useRef, useState } from 'react';

import { track } from '../../analytics/track';
import { reportHandledError } from '../../lib/crash';
import { chunksRepo, recapsRepo, usageRepo } from '../../db';
import { newId } from '../../lib/ids';
import {
  AUDIO_QUALITY_BITRATE,
  getAudioQuality,
  getDefaultContextId,
  getLiveTranscriptionMinutes,
  setAdUnlock,
  setDefaultContextId,
} from '../../lib/prefs';
import { processingCoordinator } from '../../processing/coordinator';
import { deleteRecapCompletely } from '../recap/deleteRecap';
import { reconcileChunksFromManifest } from '../recap/manifest';
import {
  endRecordingActivity,
  startRecordingActivity,
  updateRecordingActivity,
} from './liveActivity';
import { publishWatchState } from './watchBridge';

type RecordingStatus = 'idle' | 'requesting' | 'recording' | 'paused' | 'finishing';

export function useRecording() {
  const [status, setStatus] = useState<RecordingStatus>('idle');
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [chunkCount, setChunkCount] = useState(0);
  const [level, setLevel] = useState(0);
  const [contextId, setContextIdState] = useState<string | null>(null);
  const recapIdRef = useRef<string | null>(null);
  const [recapId, setRecapId] = useState<string | null>(null);
  const secondsRef = useRef(0); // latest duration for callbacks that must not re-create on every tick
  const subsRef = useRef<{ remove: () => void }[]>([]);

  // Finish can be asked for twice (double tap, or the Lock Screen button while the time limit stops it).
  // The second one used to find nothing left to finish and closed the screen instead of opening the recap.
  const finishingRef = useRef<Promise<string | null> | null>(null);

  const cleanup = useCallback(() => {
    for (const s of subsRef.current) s.remove();
    subsRef.current = [];
  }, []);

  useEffect(() => cleanup, [cleanup]);

  const start = useCallback(async (maxSeconds: number = FREE_CAPABILITIES.maxRecordingMinutes * 60) => {
    setError(null);
    setStatus('requesting');
    let createdId: string | null = null;
    try {
      const granted = await Recorder.requestPermission();
      if (!granted) {
        setStatus('idle');
        setError('permission');
        return;
      }

      const id = newId();
      const now = Date.now();
      // Live transcription: every N minutes of recorded audio, transcribe what's finished so far.
      const liveEverySeconds = (await getLiveTranscriptionMinutes()) * 60;
      const initialContext = await getDefaultContextId();
      setContextIdState(initialContext);
      setChunkCount(0);
      await recapsRepo.createRecap({
        id,
        title: '',
        startedAt: now,
        endedAt: null,
        durationSeconds: 0,
        detectedLanguages: [],
        status: 'recording',
        presetId: null,
        contextId: initialContext, // last-used context (M3-6); changeable while recording + on the recap screen
        createdAt: now,
        updatedAt: now,
      });
      recapIdRef.current = id;
      setRecapId(id);
      createdId = id;

      subsRef.current.push(
        Recorder.addListener('duration', ({ seconds: s }) => {
          secondsRef.current = s;
          setSeconds(s);
        }),
        Recorder.addListener('level', ({ level: l }) => setLevel(l)),
        Recorder.addListener('chunkClosed', (chunk) => {
          setChunkCount((n) => n + 1);
          setError((e) => (e === 'storage' ? null : e)); // audio is being saved again
          chunksRepo
            .addChunk({
              id: newId(),
              recapId: id,
              index: chunk.index,
              relativePath: chunk.relativePath,
              startOffset: chunk.startOffset,
              duration: chunk.duration,
              byteSize: chunk.byteSize,
              uploadStatus: 'local',
            })
            .then(() => {
              // This fragment crossed an N-minute mark → transcribe everything finished so far in the
              // background (already-transcribed fragments are cached and skipped). Works with any
              // fragment length, including the short ones a pause leaves behind.
              const end = chunk.startOffset + chunk.duration;
              if (liveEverySeconds > 0 && Math.floor(end / liveEverySeconds) > Math.floor(chunk.startOffset / liveEverySeconds)) {
                processingCoordinator.transcribeAhead(id);
              }
            })
            .catch((e) => console.warn('[recording] live chunk insert failed:', String(e)));
        }),
        Recorder.addListener('error', (e) => {
          console.warn('[recording] native error:', e.code, e.message);
          // Friendly, translated messages for the two that can happen in the middle of a recording.
          setError(e.code === 'recorder/storage' ? 'storage' : e.code === 'recorder/resume-failed' || e.code === 'recorder/route-restart-failed' ? 'interrupted' : e.message);
          reportHandledError(new Error(`${e.code} ${e.message}`), 'recorder');
        }),
        // System pauses (phone call, Siri, headset unplugged) — keep UI + Live Activity truthful.
        Recorder.addListener('interrupted', () => {
          setStatus('paused');
          void updateRecordingActivity(true, secondsRef.current);
          publishWatchState('paused', secondsRef.current);
        }),
        Recorder.addListener('resumed', () => {
          setStatus('recording');
          setError((e) => (e === 'interrupted' ? null : e));
          void updateRecordingActivity(false, secondsRef.current);
          publishWatchState('recording', secondsRef.current);
        }),
      );

      const quality = await getAudioQuality();
      const recovered = await Recorder.start(id, { chunkSeconds: DEFAULT_SETTINGS.chunkDurationSeconds, bitRate: AUDIO_QUALITY_BITRATE[quality] });
      // The native ladder had to try harder before the mic started: worth knowing why (content-free:
      // attempt names, iOS error codes, audio port types).
      if (typeof recovered === 'string' && recovered) reportHandledError(new Error(`recorder start ${recovered}`), 'recorder-start');
      setStatus('recording');
      track('recording_started', { source: 'phone' });
      void startRecordingActivity(maxSeconds); // Lock Screen / Dynamic Island timer (iOS, best-effort)
      publishWatchState('recording', 0);
    } catch (e) {
      setStatus('idle');
      const msg = e instanceof Error ? e.message : String(e);
      // The native recorder has already tried every way to claim the mic (take over, iPhone mic only,
      // coexist, minimal — each with a fresh engine). What's left is something that truly owns the mic
      // (a phone/VoIP call). Show a friendly, actionable message instead of the raw CoreAudio error and
      // report the attempt codes + route (content-free) so we can see the cause.
      const isAudio = /avfaudio|avaudio|coreaudio|audio ?engine|AsyncFunctionDefinition|UnexpectedException/i.test(msg);
      if (isAudio) reportHandledError(e, 'recorder-start');
      // Nothing was recorded: drop the empty recap (no "0 s" leftover on Home) and let "Try again" start clean.
      cleanup();
      if (createdId) {
        recapIdRef.current = null;
        setRecapId(null);
        await deleteRecapCompletely(createdId).catch(() => undefined);
      }
      setError(isAudio ? 'audio' : msg);
    }
  }, [cleanup]);

  const pause = useCallback(async () => {
    await Recorder.pause();
    setStatus('paused');
    void updateRecordingActivity(true, secondsRef.current);
    publishWatchState('paused', secondsRef.current);
  }, []);

  const resume = useCallback(async () => {
    try {
      await Recorder.resume();
    } catch (e) {
      // Still paused (e.g. a call holds the microphone): say so — the recording so far is safe.
      reportHandledError(e, 'recorder-resume');
      setError('interrupted');
      return;
    }
    setError(null);
    setStatus('recording');
    void updateRecordingActivity(false, secondsRef.current);
    publishWatchState('recording', secondsRef.current);
  }, []);

  const runFinish = useCallback(async (): Promise<string | null> => {
    const id = recapIdRef.current;
    // Show the processing island now, while the app is surely in front (see startProcessingActivityNow).
    // Not while processing is paused (force-stopped): no pass would ever update or end the island.
    if (id && !processingCoordinator.isPaused()) startProcessingActivityNow(id);
    setStatus('finishing');
    publishWatchState('finishing', secondsRef.current);
    try {
      const result = await Recorder.finish();
      await setAdUnlock(false); // a recording earned with an ad is used once it is really made
      // Held until every chunk is registered: opening the app right now (finished from the Lock Screen)
      // would otherwise start transcribing without the last ones.
      if (id) await processingCoordinator.hold(id, async () => {
        // Save the native duration first (reliable) — never blocked by chunk persistence.
        await recapsRepo.updateRecap(id, {
          endedAt: Date.now(),
          durationSeconds: result.durationSeconds,
          status: 'recorded',
        });
        // Best-effort: reconcile chunks from the manifest for playback/transcription.
        try {
          const manifestDuration = await reconcileChunksFromManifest(id, result.chunkCount || 1);
          if (manifestDuration > result.durationSeconds) {
            await recapsRepo.updateRecap(id, { durationSeconds: manifestDuration });
          }
          // M1-7: definitive lost-audio check (also surfaced on the recap screen).
          const report = checkRecordingIntegrity(await chunksRepo.listChunks(id), result.durationSeconds);
          if (!report.ok) console.warn('[recording] integrity gaps:', JSON.stringify(report.gaps));
        } catch (e) {
          console.warn('[recording] chunk reconcile failed:', String(e));
        }
        await usageRepo.addUsage({
          id: newId(),
          recapId: id,
          recordingSeconds: result.durationSeconds,
          transcriptionSeconds: 0,
          inputTokens: 0,
          outputTokens: 0,
          model: '',
          provider: '',
          estimatedCostMicros: 0,
          occurredAt: Date.now(),
          syncedToBackend: false,
        });
      });
      return id;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return id;
    } finally {
      cleanup();
      void endRecordingActivity();
      publishWatchState('idle', 0);
      setStatus('idle');
      setSeconds(0);
      secondsRef.current = 0;
      recapIdRef.current = null;
      setRecapId(null);
    }
  }, [cleanup]);

  const finish = useCallback((): Promise<string | null> => {
    finishingRef.current ??= runFinish().finally(() => {
      finishingRef.current = null;
    });
    return finishingRef.current;
  }, [runFinish]);

  /** Change the context of the in-progress recording (also remembered as the default). */
  const setContext = useCallback(async (id: string) => {
    setContextIdState(id);
    await setDefaultContextId(id);
    if (recapIdRef.current) await recapsRepo.updateRecap(recapIdRef.current, { contextId: id }).catch(() => undefined);
  }, []);

  /** Discard the in-progress recording: stop capture and delete the recap with its audio. */
  const cancel = useCallback(async (): Promise<void> => {
    const id = recapIdRef.current;
    setStatus('finishing');
    try {
      await Recorder.finish().catch(() => undefined);
      if (id) {
        await deleteRecapCompletely(id).catch(() => undefined);
      }
    } finally {
      cleanup();
      void endRecordingActivity();
      publishWatchState('idle', 0);
      setStatus('idle');
      setSeconds(0);
      secondsRef.current = 0;
      recapIdRef.current = null;
      setRecapId(null);
    }
  }, [cleanup]);

  return { status, seconds, error, start, pause, resume, finish, cancel, chunkCount, contextId, setContext, level, recapId };
}
