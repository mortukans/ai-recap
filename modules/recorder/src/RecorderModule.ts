/**
 * Typed JS wrapper over the native recorder. The native module registers as "AiRecapRecorder".
 * See AI_RECAP_TECHNICAL_ARCHITECTURE.md §7.
 */
import { type EventSubscription, requireNativeModule } from 'expo-modules-core';
import type {
  AudioFilePart,
  RecordOptions,
  RecordResult,
  RecorderEventName,
  RecorderEvents,
  WatchRecorderState,
  LiveTranscriptMode,
} from './Recorder.types';
import { createDemoRecorder } from './demoRecorder';

interface NativeRecorder {
  requestPermission(): Promise<boolean>;
  getPermissionStatus(): Promise<'granted' | 'denied' | 'undetermined'>;
  /** Resolves "" (clean start) or a content-free summary of attempts that failed before one worked;
   *  older native builds resolve undefined. */
  start(recapId: string, chunkSeconds: number, sampleRate: number, bitRate: number): Promise<string | void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  finish(): Promise<RecordResult>;
  addMarker(label: string | null): Promise<void>;
  transcribeFile(uri: string, locale: string): Promise<string>;
  startLiveTranscript?(locale: string): Promise<LiveTranscriptMode>;
  stopLiveTranscript?(): Promise<void>;
  setLiveSegments?(on: boolean): Promise<void>;
  setLiveStream?(on: boolean): Promise<void>;
  splitAudioFile?(uri: string, maxSeconds: number): Promise<AudioFilePart[]>;
  beginBackgroundTask?(): Promise<void>;
  endBackgroundTask?(): Promise<void>;
  setWatchState?(state: WatchRecorderState, startedAt: number, pausedElapsed: number, phoneActive: boolean): Promise<void>;
  setWatchLastRecap?(title: string, status: string, startedAt: number): Promise<void>;
  shareRichText?(html: string, plain: string): Promise<void>;
  setBackgroundProcessing?(active: boolean, title: string, subtitle: string): Promise<void>;
  setBackgroundProgress?(fraction: number): Promise<void>;
  addListener<E extends RecorderEventName>(
    event: E,
    listener: (payload: RecorderEvents[E]) => void,
  ): EventSubscription;
}

function createUnavailableStub(): NativeRecorder {
  const unavailable = () =>
    Promise.reject(
      new Error('AiRecapRecorder native module unavailable — build a development build (not Expo Go).'),
    );
  return {
    requestPermission: unavailable,
    getPermissionStatus: () => Promise.resolve('undetermined'),
    start: unavailable,
    pause: unavailable,
    resume: unavailable,
    finish: unavailable,
    addMarker: unavailable,
    transcribeFile: unavailable,
    addListener: () => ({ remove: () => undefined }) as EventSubscription,
  };
}

let native: NativeRecorder;
try {
  native = requireNativeModule<NativeRecorder>('AiRecapRecorder');
} catch {
  // Not present in Expo Go / web / before a dev build. Methods reject with a clear message on use —
  // except in the screenshot web build, which gets a fake live recording (demoRecorder.web.ts).
  const demo = process.env.EXPO_PUBLIC_SCREENSHOT_MODE === '1' ? createDemoRecorder() : null;
  native = (demo as NativeRecorder | null) ?? createUnavailableStub();
}

export const Recorder = {
  requestPermission: () => native.requestPermission(),
  getPermissionStatus: () => native.getPermissionStatus(),
  start: (recapId: string, opts: RecordOptions) =>
    native.start(recapId, opts.chunkSeconds, opts.sampleRate ?? 16000, opts.bitRate ?? 64000),
  pause: () => native.pause(),
  resume: () => native.resume(),
  finish: () => native.finish(),
  addMarker: (label: string | null = null) => native.addMarker(label),
  transcribeFile: (uri: string, locale: string) => native.transcribeFile(uri, locale),
  /** Real-time transcript while recording (display only). "unsupported" on old builds / languages Apple can't do. */
  startLiveTranscript: (locale: string): Promise<LiveTranscriptMode> =>
    native.startLiveTranscript ? native.startLiveTranscript(locale).catch(() => 'unsupported' as const) : Promise.resolve('unsupported'),
  stopLiveTranscript: (): Promise<void> =>
    native.stopLiveTranscript ? native.stopLiveTranscript().catch(() => undefined) : Promise.resolve(),
  /** Streaming live text: emit `liveAudio` packets while recording. Resolves false on builds without it. */
  setLiveStream: (on: boolean): Promise<boolean> =>
    native.setLiveStream ? native.setLiveStream(on).then(() => true, () => false) : Promise.resolve(false),
  /** Cloud live text: emit `liveSegment` pieces while recording. Resolves false on builds without it. */
  setLiveSegments: (on: boolean): Promise<boolean> =>
    native.setLiveSegments ? native.setLiveSegments(on).then(() => true, () => false) : Promise.resolve(false),
  /** Split one long audio file into ≤ maxSeconds parts; [] when unsupported or not needed. */
  splitAudioFile: (uri: string, maxSeconds: number): Promise<AudioFilePart[]> =>
    native.splitAudioFile ? native.splitAudioFile(uri, maxSeconds) : Promise.resolve([]),
  /** Hold extra background time while processing runs after the app is backgrounded; no-op on old builds. */
  beginBackgroundTask: (): Promise<void> => (native.beginBackgroundTask ? native.beginBackgroundTask().catch(() => undefined) : Promise.resolve()),
  endBackgroundTask: (): Promise<void> => (native.endBackgroundTask ? native.endBackgroundTask().catch(() => undefined) : Promise.resolve()),
  /** Mirror recorder state to a paired Apple Watch (no-op on builds without the bridge). */
  setWatchState: (state: WatchRecorderState, startedAt: number, pausedElapsed: number, phoneActive: boolean) =>
    native.setWatchState
      ? native.setWatchState(state, startedAt, pausedElapsed, phoneActive).catch(() => undefined)
      : Promise.resolve(),
  /** Rich-text share sheet (Notes/Mail get formatted text). Rejects on builds without the function. */
  shareRichText: (html: string, plain: string) =>
    native.shareRichText ? native.shareRichText(html, plain) : Promise.reject(new Error('shareRichText unavailable')),
  /**
   * iOS 26+: processing is pending (true) / drained (false). While pending, leaving the app hands the
   * work to a system continued-processing task (progress card) instead of suspending it. No-op elsewhere.
   */
  setBackgroundProcessing: (active: boolean, title: string, subtitle: string): Promise<void> =>
    native.setBackgroundProcessing ? native.setBackgroundProcessing(active, title, subtitle).catch(() => undefined) : Promise.resolve(),
  /** Overall progress 0…1 for the system progress card (monotonic). No-op elsewhere. */
  setBackgroundProgress: (fraction: number): Promise<void> =>
    native.setBackgroundProgress ? native.setBackgroundProgress(fraction).catch(() => undefined) : Promise.resolve(),
  /** Latest recap for the watch home card (title, pipeline status, start ms). No-op on old builds. */
  setWatchLastRecap: (title: string, status: string, startedAt: number) =>
    native.setWatchLastRecap ? native.setWatchLastRecap(title, status, startedAt).catch(() => undefined) : Promise.resolve(),
  addListener: <E extends RecorderEventName>(
    event: E,
    listener: (payload: RecorderEvents[E]) => void,
  ): EventSubscription => native.addListener(event, listener),
};

export type RecorderApi = typeof Recorder;
