import { beforeEach, describe, expect, it, vi } from 'vitest';

// Shared mutable state, hoisted so the vi.mock factories can reference it.
const h = vi.hoisted(() => ({
  chunks: [] as { index: number; relativePath: string; startOffset: number; duration: number }[],
  cache: new Map<string, string>(), // recapId → serialized ResumeState
  invoke: (async () => ({ data: null, error: null })) as (name: string, opts: { body: Record<string, unknown>; signal?: AbortSignal }) => Promise<{ data: unknown; error: unknown }>,
}));

vi.mock('../../db', () => ({ chunksRepo: { listChunks: async () => h.chunks } }));
vi.mock('../../api/supabase', () => ({ supabase: { functions: { invoke: (n: string, o: never) => h.invoke(n, o) } } }));
// The "audio" of a chunk is its path, so a request tells us which chunk it was for.
vi.mock('expo-file-system', () => ({ File: class { constructor(private readonly uri: string) {} base64 = async () => this.uri; } }));
vi.mock('../../features/recap/audioUri', () => ({ chunkUri: (recapId: string, rel: string) => `${recapId}/${rel}` }));
vi.mock('../../lib/prefs', () => ({ getHostedTranscriptionChoice: async () => 'google', getRecapModels: async () => ({}) }));
vi.mock('../../features/recap/transcriptResume', () => ({
  loadResume: async (recapId: string, model: string) => {
    const raw = h.cache.get(recapId);
    const p = raw ? (JSON.parse(raw) as { model: string; chunks: Record<number, unknown> }) : null;
    return p && p.model === model ? p : { model, chunks: {} };
  },
  saveResume: async (recapId: string, state: unknown) => {
    h.cache.set(recapId, JSON.stringify(state));
  },
}));

const { HostedTranscriber, HOSTED_CONCURRENCY } = await import('./hosted');

const chunkPath = (i: number) => `chunks/chunk_${String(i).padStart(4, '0')}.m4a`;
const indexOf = (body: Record<string, unknown>) => Number(/chunk_(\d+)/.exec(String(body.audioBase64))?.[1]);

function makeChunks(n: number, duration = 60) {
  h.chunks = Array.from({ length: n }, (_, k) => ({ index: k + 1, relativePath: chunkPath(k + 1), startOffset: k * duration, duration }));
}

/** A supabase-js style non-2xx failure: FunctionsHttpError whose `context` is the Response. */
function httpError(status: number, error: string) {
  return { data: null, error: Object.assign(new Error('Edge Function returned a non-2xx status code'), { context: new Response(JSON.stringify({ error }), { status }) }) };
}

const ok = (i: number) => ({ data: { language: 'lv', segments: [{ start: 1, end: 2, text: `c${i}` }] }, error: null });
const transcriber = () => new HostedTranscriber([0, 0]);

beforeEach(() => {
  h.cache.clear();
  makeChunks(0);
});

describe('HostedTranscriber', () => {
  it('transcribes every chunk in order, a few at a time, with progress per chunk', async () => {
    makeChunks(7);
    let inFlight = 0;
    let maxInFlight = 0;
    h.invoke = async (_n, { body }) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 5 + Math.random() * 10)); // finish out of order
      inFlight -= 1;
      return ok(indexOf(body));
    };
    const progress: [number, number][] = [];
    const r = await transcriber().transcribe({ recapId: 'r1', audioUris: [], onProgress: (d, t) => progress.push([d, t]) });

    expect(r.segments.map((s) => s.text)).toEqual(['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7']);
    expect(r.segments[2]?.startTime).toBe(121); // chunk 3 starts at 120 s, segment at +1 s
    expect(r.failedChunks).toBe(0);
    expect(r.durationSeconds).toBe(420);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(HOSTED_CONCURRENCY);
    expect(progress).toHaveLength(7);
    expect(progress.at(-1)).toEqual([7, 7]);
  });

  it('resumes: cached chunks are reused and never re-sent', async () => {
    makeChunks(4);
    const sent: number[] = [];
    h.invoke = async (_n, { body }) => {
      sent.push(indexOf(body));
      return ok(indexOf(body));
    };
    // First pass fails chunk 4 (400 = rejected audio, not retried) → chunks 1–3 are cached.
    const firstPass = h.invoke;
    h.invoke = async (n, o) => (indexOf(o.body) === 4 ? httpError(400, 'audio_invalid') : firstPass(n, o));
    const first = await transcriber().transcribe({ recapId: 'r2', audioUris: [] });
    expect(first.failedChunks).toBe(1);

    sent.length = 0;
    h.invoke = firstPass;
    const second = await transcriber().transcribe({ recapId: 'r2', audioUris: [] });
    expect(sent).toEqual([4]); // only the gap
    expect(second.segments.map((s) => s.text)).toEqual(['c1', 'c2', 'c3', 'c4']);
    expect(second.failedChunks).toBe(0);
  });

  it('retries a failing chunk, then skips it without losing the rest', async () => {
    makeChunks(3);
    const attempts = new Map<number, number>();
    h.invoke = async (_n, { body }) => {
      const i = indexOf(body);
      attempts.set(i, (attempts.get(i) ?? 0) + 1);
      if (i === 2 && attempts.get(i)! < 2) return httpError(502, 'provider hiccup'); // recovers on retry
      if (i === 3) return httpError(546, ''); // never recovers
      return ok(i);
    };
    const r = await transcriber().transcribe({ recapId: 'r3', audioUris: [] });
    expect(attempts.get(2)).toBe(2);
    expect(attempts.get(3)).toBe(3);
    expect(r.segments.map((s) => s.text)).toEqual(['c1', 'c2']);
    expect(r.failedChunks).toBe(1);
    expect(r.failedSeconds).toBe(60);
  });

  it('never sends the empty sliver left by an auto-stop', async () => {
    makeChunks(2);
    h.chunks.push({ index: 3, relativePath: chunkPath(3), startOffset: 120, duration: 0 });
    const sent: number[] = [];
    h.invoke = async (_n, { body }) => {
      sent.push(indexOf(body));
      return ok(indexOf(body));
    };
    const r = await transcriber().transcribe({ recapId: 'r4', audioUris: [] });
    expect(sent.sort()).toEqual([1, 2]);
    expect(r.failedChunks).toBe(0);
  });

  it('stops the whole pass on the fair-use limit, with a readable reason', async () => {
    makeChunks(6);
    let calls = 0;
    h.invoke = async () => {
      calls += 1;
      return httpError(429, 'fair_use_exceeded');
    };
    await expect(transcriber().transcribe({ recapId: 'r5', audioUris: [] })).rejects.toThrow(/fair-use limit/);
    expect(calls).toBeLessThanOrEqual(HOSTED_CONCURRENCY); // no retries, no further chunks
  });

  it('surfaces the server reason when every chunk fails', async () => {
    makeChunks(2);
    h.invoke = async () => httpError(502, 'OpenRouter 500: boom');
    await expect(transcriber().transcribe({ recapId: 'r6', audioUris: [] })).rejects.toThrow(/HTTP 502.*boom/);
  });

  it('a user stop aborts and sends nothing more', async () => {
    makeChunks(10);
    const controller = new AbortController();
    let calls = 0;
    h.invoke = async (_n, { body }) => {
      calls += 1;
      if (calls === 2) controller.abort();
      return ok(indexOf(body));
    };
    await expect(transcriber().transcribe({ recapId: 'r7', audioUris: [], signal: controller.signal })).rejects.toThrow(/stopped/i);
    expect(calls).toBeLessThanOrEqual(HOSTED_CONCURRENCY);
  });
});
