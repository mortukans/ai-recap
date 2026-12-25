import type { RecapStatus } from '@ai-recap/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Shared mutable state, hoisted so the vi.mock factories can safely reference it.
const h = vi.hoisted(() => ({
  /** Recorder.setBackgroundProcessing(active) calls, in order (iOS 26 continued processing). */
  bgCalls: [] as boolean[],
  store: new Map<string, { id: string; status: string; [k: string]: unknown }>(),
  state: {
    online: true,
    key: null as string | null,
    pausedPref: false,
    segments: null as unknown[] | null, // null → one fixed segment (see segmentsRepo mock)
    generate: (async () => ({})) as () => Promise<unknown>,
  },
  replaceSegments: (async () => {}) as () => Promise<void>,
  cacheCleared: 0,
  adUnlock: false,
  /** The NetInfo listener the coordinator installed. */
  net: null as ((s: { isConnected: boolean }) => void) | null,
  /** The AppState listener the coordinator installed. */
  app: null as ((s: string) => void) | null,
  chunks: [] as { index: number; startOffset: number; duration: number }[],
  /** Chunks only the recorder's manifest knows about (the app was killed before the row was written). */
  manifest: [] as { index: number; startOffset: number; duration: number }[],
}));

vi.mock('../i18n/recapLang', () => ({ preferredRecapLanguage: async () => 'English', preferredRecapLength: async () => 'standard' }));

// Analytics pulls in expo-constants/expo-device (and __DEV__); stub it so the coordinator's track() calls are no-ops.
vi.mock('../analytics/track', () => ({ track: () => undefined, installAnalytics: () => undefined, flush: async () => undefined }));

vi.mock('@react-native-community/netinfo', () => ({
  default: {
    fetch: async () => ({ isConnected: h.state.online }),
    addEventListener: (cb: (s: { isConnected: boolean }) => void) => {
      h.net = cb;
      return () => {};
    },
  },
}));

// react-native ships Flow syntax that the node test runner can't parse; the coordinator only needs
// AppState and Platform (the latter via the processing Live Activity bridge, mocked out below anyway).
vi.mock('react-native', () => ({
  AppState: {
    addEventListener: (_: string, cb: (s: string) => void) => {
      h.app = cb;
      return { remove: () => undefined };
    },
    currentState: 'active',
  },
  Platform: { OS: 'ios' },
}));

vi.mock('../features/recap/transcriptResume', () => ({ clearResume: async () => { h.cacheCleared += 1; } }));

// The Live Activity bridge pulls in @expo/ui native code; stub it so the coordinator's progress calls are no-ops.
vi.mock('../features/recap/processingLiveActivity', () => ({
  syncProcessingActivity: async () => undefined,
  endProcessingActivity: async () => undefined,
  endStaleProcessingActivities: async () => undefined,
}));

vi.mock('@ai-recap/recorder', () => ({
  Recorder: {
    beginBackgroundTask: async () => undefined,
    endBackgroundTask: async () => undefined,
    setBackgroundProcessing: async (active: boolean) => {
      h.bgCalls.push(active);
    },
    setBackgroundProgress: async () => undefined,
    addListener: () => ({ remove: () => undefined }),
  },
}));

vi.mock('../db', () => ({
  recapsRepo: {
    getRecap: async (id: string) => h.store.get(id) ?? null,
    updateRecapStatus: async (id: string, status: string) => {
      const r = h.store.get(id);
      if (r) r.status = status;
    },
    updateRecap: async (id: string, patch: Record<string, unknown>) => {
      const r = h.store.get(id);
      if (r) Object.assign(r, patch);
    },
    listByStatuses: async (statuses: string[]) =>
      [...h.store.values()].filter((r) => statuses.includes(r.status)),
  },
  chunksRepo: { listChunks: async () => h.chunks },
  segmentsRepo: {
    replaceSegments: () => h.replaceSegments(),
    listSegments: async () =>
      h.state.segments ?? [{ id: 's', recapId: 'x', startTime: 0, endTime: 1, speakerLabel: null, language: 'lv', text: 'hi' }],
  },
  contextsRepo: { getContext: async () => null },
  attachmentsRepo: { collectExtraContext: async () => undefined },
  usageRepo: { addUsage: async () => {} },
}));
vi.mock('../features/usage/syncUsage', () => ({ syncUsage: async () => 0 }));
vi.mock('../features/recap/manifest', () => ({
  reconcileChunksFromManifest: async () => {
    h.chunks.push(...h.manifest);
    return 0;
  },
}));
vi.mock('../features/recap/normalizeChunks', () => ({ ensureShortChunks: async () => 0 }));

vi.mock('../ai', () => ({
  SmartTranscriber: class {
    supportsDiarization = false;
    runsOnDevice = true;
    async transcribe() {
      return { segments: [], detectedLanguages: ['lv'], durationSeconds: 0 };
    }
  },
  DEFAULT_SUMMARY_MODEL: 'test-model',
  getByokLLMProvider: () => ({}),
  // Mirrors the real route: a BYOK key (h.state.key) unlocks summarization; nothing else in tests.
  resolveLLMRoute: async () => (h.state.key ? { provider: {}, kind: 'byok', model: 'openai/gpt-4o-mini' } : null),
  generateRecap: () => h.state.generate(),
}));

vi.mock('../security/byok-store', () => ({ getOpenRouterKey: async () => h.state.key }));
vi.mock('../lib/prefs', () => ({
  getRecapModels: async () => ({}),
  getSummaryModel: async () => null,
  getRecordingLanguage: async () => 'auto',
  getRecapLanguage: async () => 'auto',
  getProcessingPaused: async () => h.state.pausedPref,
  setProcessingPaused: async (v: boolean) => {
    h.state.pausedPref = v;
  },
  setTranscriptionCoverage: async () => {},
  setAdUnlock: async (v: boolean) => {
    h.adUnlock = v;
  },
}));
vi.mock('../lib/ids', () => ({ newId: () => Math.random().toString(36).slice(2) }));

const { ProcessingCoordinator } = await import('./coordinator');

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

function seed(id: string, status: RecapStatus) {
  h.store.set(id, {
    id,
    status,
    title: '',
    startedAt: 0,
    endedAt: null,
    durationSeconds: 3, // short: an empty transcript is legitimate silence in these tests
    detectedLanguages: [],
    presetId: null,
    contextId: null,
    createdAt: 0,
    updatedAt: 0,
  });
}

function makeTranscriber(fail = false) {
  return {
    supportsDiarization: true,
    runsOnDevice: true,
    transcribe: vi.fn(async () => {
      if (fail) throw new Error('transcribe failed');
      return { segments: [], detectedLanguages: ['lv', 'en'], durationSeconds: 100 };
    }),
     
  } as any;
}

describe('ProcessingCoordinator', () => {
  beforeEach(() => {
    h.store.clear();
    h.state.online = true;
    h.state.key = null;
    h.state.pausedPref = false;
    h.state.segments = null;
    h.state.generate = async () => ({});
    h.chunks.length = 0;
    h.manifest.length = 0;
    h.replaceSegments = async () => {};
    h.cacheCleared = 0;
    h.adUnlock = false;
  });

  it('after a kill, the recording is rebuilt from the manifest, not only from the rows already saved', async () => {
    seed('k', 'recording');
    h.chunks.push({ index: 1, startOffset: 0, duration: 60 });
    h.manifest.push({ index: 2, startOffset: 60, duration: 60 });
    const c = new ProcessingCoordinator(makeTranscriber());
    await c.recover();
    expect(h.store.get('k')?.durationSeconds).toBe(120);
    expect(h.store.get('k')?.status).not.toBe('recording');
    // Launched again after that: nothing is rebuilt a second time.
    await flush();
    const status = h.store.get('k')?.status;
    await new ProcessingCoordinator(makeTranscriber()).recover();
    expect(h.store.get('k')?.durationSeconds).toBe(120);
    expect(h.store.get('k')?.status).toBe(status);
  });

  it('a recap parked offline continues by itself when the network is back', async () => {
    h.state.online = false;
    seed('n', 'recorded');
    const transcriber = makeTranscriber();
    const c = new ProcessingCoordinator(transcriber);
    c.start();
    await flush();
    await c.enqueue('n');
    expect(h.store.get('n')?.status).toBe('waitingForNetwork');
    h.net!({ isConnected: true });
    await flush();
    expect(transcriber.transcribe).toHaveBeenCalledTimes(1);
    expect(h.store.get('n')?.status).toBe('transcribed');
    c.stop();
  });

  it('network lost in the middle of a transcription: waits, no recap of half a meeting, then finishes', async () => {
    h.state.key = 'sk-or-xxx';
    seed('w', 'recorded');
    const generate = vi.fn(async () => ({}));
    h.state.generate = generate;
    const seg = { startTime: 0, endTime: 1, speakerLabel: null, language: 'lv', text: 'hi' };
    const transcriber = makeTranscriber();
    transcriber.transcribe = vi
      .fn()
      .mockImplementationOnce(async () => {
        h.net!({ isConnected: false });
        return { segments: [seg], detectedLanguages: ['lv'], durationSeconds: 120, failedChunks: 1, failedSeconds: 60 };
      })
      .mockImplementationOnce(async () => ({ segments: [seg, seg], detectedLanguages: ['lv'], durationSeconds: 120 }));
    const c = new ProcessingCoordinator(transcriber);
    c.start();
    await flush();
    await c.enqueue('w');
    expect(h.store.get('w')?.status).toBe('waitingForNetwork');
    expect(generate).not.toHaveBeenCalled();
    h.net!({ isConnected: true });
    await flush();
    expect(h.store.get('w')?.status).toBe('ready');
    expect(generate).toHaveBeenCalledTimes(1);
    c.stop();
  });

  it('a short network drop that is over before the pass ends: the missing part is still fetched', async () => {
    h.state.key = 'sk-or-xxx';
    seed('w2', 'recorded');
    const generate = vi.fn(async () => ({}));
    h.state.generate = generate;
    const seg = { startTime: 0, endTime: 1, speakerLabel: null, language: 'lv', text: 'hi' };
    const transcriber = makeTranscriber();
    transcriber.transcribe = vi
      .fn()
      .mockImplementationOnce(async () => {
        h.net!({ isConnected: false });
        h.net!({ isConnected: true });
        return { segments: [seg], detectedLanguages: ['lv'], durationSeconds: 120, failedChunks: 1, failedSeconds: 60 };
      })
      .mockImplementationOnce(async () => ({ segments: [seg, seg], detectedLanguages: ['lv'], durationSeconds: 120 }));
    const c = new ProcessingCoordinator(transcriber);
    c.start();
    await flush();
    await c.enqueue('w2');
    expect(transcriber.transcribe).toHaveBeenCalledTimes(2);
    expect(h.store.get('w2')?.status).toBe('ready');
    expect(generate).toHaveBeenCalledTimes(1);
    c.stop();
  });

  it('a short network drop while the recap is written is not a failure', async () => {
    h.state.key = 'sk-or-xxx';
    seed('w3', 'transcribed');
    const generate = vi
      .fn(async () => ({}))
      .mockImplementationOnce(async () => {
        h.net!({ isConnected: false });
        h.net!({ isConnected: true });
        throw Object.assign(new Error('request aborted'), { name: 'AbortError' });
      });
    h.state.generate = generate;
    const c = new ProcessingCoordinator(makeTranscriber());
    c.start();
    await flush();
    await c.enqueue('w3');
    expect(h.store.get('w3')?.status).toBe('ready');
    expect(generate).toHaveBeenCalledTimes(2);
    c.stop();
  });

  it('the paid-for transcription stays cached when it cannot be saved (storage full)', async () => {
    seed('full', 'recorded');
    h.replaceSegments = async () => {
      throw new Error('database or disk is full');
    };
    const c = new ProcessingCoordinator(makeTranscriber());
    await c.enqueue('full');
    expect(h.store.get('full')?.status).toBe('transcriptionFailed');
    expect(h.cacheCleared).toBe(0);
    h.replaceSegments = async () => {};
    await c.retry('full');
    expect(h.store.get('full')?.status).toBe('transcribed');
    expect(h.cacheCleared).toBe(1);
  });

  it('a recording made with an ad reward uses the reward up, also when it was recovered after a kill', async () => {
    h.adUnlock = true;
    seed('empty', 'recording');
    await new ProcessingCoordinator(makeTranscriber()).recover();
    expect(h.adUnlock).toBe(true); // nothing had been recorded yet
    seed('ad', 'recording');
    h.chunks.push({ index: 1, startOffset: 0, duration: 60 });
    await new ProcessingCoordinator(makeTranscriber()).recover();
    expect(h.adUnlock).toBe(false);
  });

  it('returning to the app does not start a second pass on a recap a screen is regenerating', async () => {
    h.state.key = 'sk-or-xxx';
    const generate = vi.fn(async () => ({}));
    h.state.generate = generate;
    seed('r', 'summarizing');
    const c = new ProcessingCoordinator(makeTranscriber());
    c.start();
    let done = () => {};
    const work = c.hold('r', () => new Promise<void>((res) => (done = res)));
    h.app!('active');
    await flush();
    expect(h.store.get('r')?.status).toBe('summarizing');
    expect(generate).not.toHaveBeenCalled();
    done();
    await work;
    c.stop();
  });

  it('discard() stops the pass of a recap that is being deleted', async () => {
    seed('x', 'recorded');
    let signal: AbortSignal | undefined;
    const transcriber = makeTranscriber();
    transcriber.transcribe = vi.fn((i: { signal: AbortSignal }) => {
      signal = i.signal;
      return new Promise(() => {});
    });
    const c = new ProcessingCoordinator(transcriber);
    void c.enqueue('x');
    await flush();
    await c.discard('x');
    await flush();
    expect(signal?.aborted).toBe(true);
    expect(c.currentId()).toBeNull();
  });

  it('a recap left at transcribed with an empty transcript is transcribed again when run', async () => {
    seed('m', 'transcribed');
    h.store.get('m')!.durationSeconds = 525;
    h.state.segments = []; // stored by an older build
    const transcriber = makeTranscriber(); // still returns nothing → surfaces as a failure with Retry
    const c = new ProcessingCoordinator(transcriber);
    await c.enqueue('m');
    expect(transcriber.transcribe).toHaveBeenCalledTimes(1);
    expect(h.store.get('m')?.status).toBe('transcriptionFailed');
  });

  it('a force-stop survives relaunch: recover() rewinds but does not restart the queue', async () => {
    seed('j', 'transcribing'); // orphaned by a kill while busy
    h.state.pausedPref = true; // the user force-stopped before the relaunch
    const transcriber = makeTranscriber();
    const c = new ProcessingCoordinator(transcriber);
    await c.recover();
    await flush();
    expect(h.store.get('j')?.status).toBe('recorded'); // rewound, not stuck as "transcribing"
    expect(transcriber.transcribe).not.toHaveBeenCalled(); // and not re-run behind the user's back
    expect(c.isPaused()).toBe(true);

    await c.enqueue('j'); // explicit Run from the recap → processes and clears the pause
    expect(h.store.get('j')?.status).toBe('transcribed');
    expect(h.state.pausedPref).toBe(false);
  });

  it('parks an offline recap at waitingForNetwork', async () => {
    h.state.online = false;
    seed('a', 'recorded');
    const c = new ProcessingCoordinator(makeTranscriber());
    c.start();
    await flush(); // let the initial NetInfo.fetch() resolve
    await c.enqueue('a');
    expect(h.store.get('a')?.status).toBe('waitingForNetwork');
    c.stop();
  });

  it('rests at transcribed when no BYOK key is set', async () => {
    h.state.key = null;
    seed('b', 'recorded');
    const c = new ProcessingCoordinator(makeTranscriber());
    await c.enqueue('b');
    expect(h.store.get('b')?.status).toBe('transcribed');
  });

  it('drives to ready when a key is present', async () => {
    h.state.key = 'sk-or-xxx';
    h.state.generate = async () => ({ artifact: {}, doc: {} });
    seed('c', 'recorded');
    const c = new ProcessingCoordinator(makeTranscriber());
    await c.enqueue('c');
    expect(h.store.get('c')?.status).toBe('ready');
  });

  it('never requests the iOS system continued-processing card (own Live Activity only), and clears it when drained', async () => {
    h.state.key = 'sk-or-xxx';
    h.state.generate = async () => ({ artifact: {}, doc: {} });
    h.bgCalls.length = 0;
    seed('bg', 'recorded');
    const c = new ProcessingCoordinator(makeTranscriber());
    await c.enqueue('bg');
    expect(h.store.get('bg')?.status).toBe('ready');
    expect(h.bgCalls).not.toContain(true); // system card disabled (it pops out big; user decision)
    expect(h.bgCalls.at(-1)).toBe(false); // still released once the queue is empty
  });

  it('lands in transcriptionFailed after retries are exhausted', async () => {
    vi.useFakeTimers();
    seed('d', 'recorded');
    const c = new ProcessingCoordinator(makeTranscriber(true));
    const p = c.enqueue('d');
    await vi.runAllTimersAsync();
    await p;
    vi.useRealTimers();
    expect(h.store.get('d')?.status).toBe('transcriptionFailed');
  });

  it('retry() reprocesses a failed recap through to ready', async () => {
    h.state.key = 'sk-or-xxx';
    h.state.generate = async () => ({ artifact: {}, doc: {} });
    seed('e', 'transcriptionFailed');
    const c = new ProcessingCoordinator(makeTranscriber());
    await c.retry('e');
    expect(h.store.get('e')?.status).toBe('ready');
  });

  it('forceStop() rewinds a recap whose worker never finishes and frees the queue', async () => {
    seed('g', 'recorded');
    seed('h2', 'recorded');
    // A transcriber that ignores the abort signal and never resolves (e.g. a hung native call).
    let calls = 0;
    const hanging = {
      supportsDiarization: false,
      runsOnDevice: true,
      transcribe: vi.fn(() => {
        calls++;
        return calls === 1 ? new Promise(() => undefined) : Promise.resolve({ segments: [], detectedLanguages: ['lv'], durationSeconds: 1 });
      }),
       
    } as any;
    const c = new ProcessingCoordinator(hanging);
    const run = c.enqueue('g');
    await flush();
    expect(h.store.get('g')?.status).toBe('transcribing');
    expect(c.currentId()).toBe('g');

    await c.forceStop();
    expect(h.store.get('g')?.status).toBe('recorded'); // rerunnable, not stuck
    expect(c.currentId()).toBeNull();
    expect(c.isPaused()).toBe(true);
    await run; // pump() returned without waiting for the hung worker

    // Queue is usable again straight away: the next recap goes through with the same coordinator.
    await c.enqueue('h2');
    expect(h.store.get('h2')?.status).toBe('transcribed');
    expect(h.store.get('g')?.status).toBe('recorded'); // the orphaned pass did not write anything
  });

  it('force-stop during transcription leaves the recap rerunnable', async () => {
    seed('i', 'recorded');
    // A transcriber that only settles when the abort signal fires (like a long in-flight upload).
    const hanging = {
      supportsDiarization: false,
      runsOnDevice: false,
      transcribe: vi.fn(
        (input: { signal?: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            input.signal?.addEventListener('abort', () => {
              const e = new Error('aborted');
              e.name = 'AbortError';
              reject(e);
            });
          }),
      ),
       
    } as any;
    const c = new ProcessingCoordinator(hanging);
    const run = c.enqueue('i');
    await flush();
    expect(h.store.get('i')?.status).toBe('transcribing');
    await c.forceStop();
    await run;
    expect(h.store.get('i')?.status).toBe('recorded'); // rewound by forceStop, rerunnable
  });

  it('a partial transcript (some chunks skipped) still produces a recap', async () => {
    h.state.key = 'sk-or-xxx';
    h.state.generate = async () => ({ artifact: {}, doc: {} });
    seed('p', 'recorded');
    h.store.get('p')!.durationSeconds = 600;
    const partial = {
      supportsDiarization: false,
      runsOnDevice: false,
      transcribe: vi.fn(async () => ({
        segments: [{ startTime: 0, endTime: 2, speakerLabel: null, language: 'lv', text: 'hi' }],
        detectedLanguages: ['lv'],
        durationSeconds: 600,
        failedChunks: 2,
        failedSeconds: 120,
      })),
       
    } as any;
    const c = new ProcessingCoordinator(partial);
    await c.enqueue('p');
    expect(partial.transcribe).toHaveBeenCalledTimes(1); // no whole-transcript retry loop anymore
    expect(h.store.get('p')?.status).toBe('ready');
  });

  it('an empty transcript for a real recording fails visibly instead of resting at transcribed', async () => {
    seed('k', 'recorded');
    h.store.get('k')!.durationSeconds = 525; // 8:45 watch recording
    const c = new ProcessingCoordinator(makeTranscriber()); // returns zero segments
    await c.enqueue('k');
    expect(h.store.get('k')?.status).toBe('transcriptionFailed');
    expect(c.getLastError('k')).toMatch(/empty/i);
  });

  it('a transcriber that throws (e.g. exhausted timeouts) fails visibly, not silently', async () => {
    seed('l', 'recorded');
    h.store.get('l')!.durationSeconds = 600;
    // Per-chunk retries now live inside the transcriber; the coordinator calls it once. If it still
    // throws, the recap must land in transcriptionFailed (Retry), never a silent stop.
    const failing = {
      supportsDiarization: false,
      runsOnDevice: false,
      transcribe: vi.fn(async () => {
        throw new Error('all chunks failed');
      }),
       
    } as any;
    const c = new ProcessingCoordinator(failing);
    await c.enqueue('l');
    expect(failing.transcribe).toHaveBeenCalledTimes(1); // no whole-transcript retry loop
    expect(h.store.get('l')?.status).toBe('transcriptionFailed');
  });

  it('a long transcription that keeps making progress is not killed by the watchdog', async () => {
    vi.useFakeTimers();
    h.state.key = 'sk-or-xxx';
    h.state.generate = async () => ({ artifact: {}, doc: {} });
    seed('w', 'recorded');
    h.store.get('w')!.durationSeconds = 9000; // 2.5 h
    const slow = {
      supportsDiarization: false,
      runsOnDevice: false,
      // 40 "chunks" 5 min apart = 200 min total, far past any flat deadline, but a heartbeat every
      // 5 min keeps the 8-min stall watchdog from firing.
      transcribe: vi.fn(async (input: { onProgress?: () => void }) => {
        for (let i = 0; i < 40; i++) {
          await new Promise((r) => setTimeout(r, 5 * 60_000));
          input.onProgress?.();
        }
        return { segments: [{ startTime: 0, endTime: 1, speakerLabel: null, language: 'lv', text: 'hi' }], detectedLanguages: ['lv'], durationSeconds: 9000 };
      }),
       
    } as any;
    const c = new ProcessingCoordinator(slow);
    const p = c.enqueue('w');
    await vi.runAllTimersAsync();
    await p;
    vi.useRealTimers();
    expect(h.store.get('w')?.status).toBe('ready');
  });

  it('a stalled transcription (no progress) is failed by the watchdog', async () => {
    vi.useFakeTimers();
    seed('s2', 'recorded');
    h.store.get('s2')!.durationSeconds = 600;
    const stuck = {
      supportsDiarization: false,
      runsOnDevice: false,
      transcribe: vi.fn(() => new Promise(() => undefined)), // never resolves, never heartbeats
       
    } as any;
    const c = new ProcessingCoordinator(stuck);
    const p = c.enqueue('s2');
    await vi.advanceTimersByTimeAsync(9 * 60_000); // past the 8-min stall deadline
    await p;
    vi.useRealTimers();
    expect(h.store.get('s2')?.status).toBe('transcriptionFailed');
  });

  it('never deletes the recap on failure (audio invariant)', async () => {
    vi.useFakeTimers();
    seed('f', 'recorded');
    const c = new ProcessingCoordinator(makeTranscriber(true));
    const p = c.enqueue('f');
    await vi.runAllTimersAsync();
    await p;
    vi.useRealTimers();
    expect(h.store.has('f')).toBe(true);
  });
});
