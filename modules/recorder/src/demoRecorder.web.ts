/**
 * Demo recorder for the automated screenshot web build only (EXPO_PUBLIC_SCREENSHOT_MODE=1, see
 * apps/mobile/scripts/screens). There is no microphone module on web, so this fakes a live recording:
 * a running timer (starting at 12:34 so the screen looks mid-meeting) and a speech-like input level
 * that drives the real waveform + halo. Never used when the native module exists.
 */
import type { EventSubscription } from 'expo-modules-core';

type Listener = (payload: Record<string, unknown>) => void;

export function createDemoRecorder() {
  const listeners = new Map<string, Set<Listener>>();
  const emit = (event: string, payload: Record<string, unknown>) => listeners.get(event)?.forEach((l) => l(payload));
  let seconds = 754; // 12:34
  let timer: ReturnType<typeof setInterval> | null = null;
  let t = 0;

  const tick = () => {
    const before = Math.floor(seconds / 60);
    seconds += 0.1;
    t += 0.1;
    if (Math.floor(seconds / 60) > before) closeChunk(Math.floor(seconds / 60));
    // Syllable-ish envelope: a slow phrase rhythm times a faster syllable wobble.
    const phrase = 0.55 + 0.45 * Math.sin(t * 1.3) * Math.sin(t * 0.37);
    const syllable = 0.6 + 0.4 * Math.abs(Math.sin(t * 7.9));
    emit('level', { level: Math.max(0.08, Math.min(1, phrase * syllable)) });
    emit('duration', { seconds });
  };
  const run = () => {
    if (!timer) timer = setInterval(tick, 100);
  };
  const stop = () => {
    if (timer) clearInterval(timer);
    timer = null;
  };

  // Report the 60 s fragments a recording at 12:34 has already closed, so "N fragments" is truthful.
  const closeChunk = (index: number) =>
    emit('chunkClosed', {
      index,
      relativePath: `chunks/chunk_${String(index).padStart(4, '0')}.m4a`,
      startOffset: (index - 1) * 60,
      duration: 60,
      byteSize: 480_000,
    });

  return {
    requestPermission: () => Promise.resolve(true),
    getPermissionStatus: () => Promise.resolve('granted' as const),
    start: () => {
      run();
      // Listeners are attached before start() — emit the already-finished fragments right away.
      for (let i = 1; i <= Math.floor(seconds / 60); i++) closeChunk(i);
      return Promise.resolve();
    },
    pause: () => {
      stop();
      emit('level', { level: 0 });
      return Promise.resolve();
    },
    resume: () => {
      run();
      return Promise.resolve();
    },
    finish: () => {
      stop();
      return Promise.resolve({ durationSeconds: Math.round(seconds), chunkCount: Math.ceil(seconds / 60) });
    },
    addMarker: () => Promise.resolve(),
    transcribeFile: () => Promise.resolve(''),
    addListener: (event: string, listener: Listener): EventSubscription => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(listener);
      return { remove: () => listeners.get(event)?.delete(listener) } as EventSubscription;
    },
  };
}
