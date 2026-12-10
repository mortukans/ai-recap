/**
 * Hosted transcription (Free + Unlimited, MVP task M2-1). Each recorded chunk is sent base64-encoded to
 * the `transcribe` Edge Function, which calls the provider with OUR key and meters usage; nothing is
 * stored server-side. Segment times are offset onto the recap timeline here. The free Google/OpenAI/
 * Microsoft choice is passed as `modelChoice`; the server maps it to a concrete audio model.
 *
 * Built for long recordings (and for live transcription while recording, see processing/liveTranscription):
 *  - progress after every chunk → drives the progress UI and keeps the coordinator's stall watchdog
 *    (8 min without progress) from killing a long pass that is still moving;
 *  - resumable: each successful chunk is cached (transcriptResume), so a retry, a relaunch or the final
 *    pass after live transcription only sends what is still missing;
 *  - per-chunk retries with backoff, then the chunk is SKIPPED (partial success, noted on the recap) —
 *    one bad chunk never loses the whole recording; only auth / fair-use stop the pass;
 *  - a few chunks in flight at once, so long recordings finish in minutes;
 *  - cancellable: the user's stop aborts in-flight requests and no further chunk is sent.
 */
import { AiRecapError } from '@ai-recap/core';
import { File } from 'expo-file-system';

import { supabase } from '../../api/supabase';
import { chunksRepo } from '../../db';
import { chunkUri } from '../../features/recap/audioUri';
import { type ChunkResult, loadResume, saveResume } from '../../features/recap/transcriptResume';
import { getHostedTranscriptionChoice, getRecapModels } from '../../lib/prefs';
import { throwIfAborted, timeoutSignal } from '../http';
import type { TranscriptionInput, TranscriptionProvider, TranscriptionResult, TranscriptionResultSegment } from '../types';

interface TranscribeResponse {
  language: string | null;
  segments: { start: number; end: number; text: string; speaker?: string | null }[];
  error?: string;
}

/** Chunks transcribed in parallel. Small enough to stay polite to the provider + our Edge Function. */
export const HOSTED_CONCURRENCY = 3;
/** Attempts per chunk before it is skipped (and left for a later Retry to re-attempt). */
export const HOSTED_CHUNK_ATTEMPTS = 3;
/** Backoff before attempt 2 and 3. */
const RETRY_DELAYS_MS: readonly number[] = [2_000, 6_000];
/** Client deadline per chunk: above the server's own provider deadline (110 s), below its 150 s kill. */
const HOSTED_CHUNK_TIMEOUT_MS = 140_000;
/** Shorter chunks hold no speech (e.g. the empty sliver left when a recording auto-stops); never sent. */
export const MIN_CHUNK_SECONDS = 0.5;

/**
 * Failures that doom every remaining chunk too (signed out, fair-use limit) — stop the whole pass.
 * A WeakSet marker rather than an Error subclass: `instanceof` on Error subclasses is unreliable once
 * classes are transpiled.
 */
const FATAL = new WeakSet<object>();
function fatalError(message: string, retryable: boolean): AiRecapError {
  const e = new AiRecapError({ code: 'transcription/failed', message, retryable });
  FATAL.add(e);
  return e;
}
const isFatal = (e: unknown): boolean => typeof e === 'object' && e !== null && FATAL.has(e);

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); reject(abortError()); }, { once: true });
  });
}

function abortError(): Error {
  const e = new Error('Processing stopped');
  e.name = 'AbortError';
  return e;
}

/**
 * Turn a failed `functions.invoke` into a readable message. supabase-js only says "Edge Function
 * returned a non-2xx status code"; the real reason is in the response body (`{ error }`) and status.
 */
async function describeFailure(error: unknown, data: TranscribeResponse | null): Promise<{ status?: number; detail: string }> {
  const ctx = (error as { context?: unknown } | null)?.context;
  const res = ctx && typeof (ctx as Response).status === 'number' ? (ctx as Response) : null;
  let detail = data?.error ?? '';
  if (res && !detail) {
    try {
      const body = (await res.clone().json()) as { error?: unknown; message?: unknown };
      detail = String(body.error ?? body.message ?? '');
    } catch {
      detail = (await res.text().catch(() => '')).slice(0, 200);
    }
  }
  if (!detail) detail = error instanceof Error ? error.message : 'no data';
  return { status: res?.status, detail };
}

/** Human message for a hosted failure, keyed on status (546 = Supabase worker limit). */
function messageFor(status: number | undefined, detail: string): string {
  if (status === 429) return 'Daily fair-use limit reached (1000 transcription minutes per 24 h). Try again later.';
  if (status === 401 || status === 403) return 'Your session expired. Reopen the app and try again.';
  if (status === 504 || detail === 'provider_timeout') return 'The transcription service timed out.';
  if (status === 546) return 'The transcription server hit its time limit.';
  return `Hosted transcription failed${status ? ` (HTTP ${status})` : ''}: ${detail}`;
}

export class HostedTranscriber implements TranscriptionProvider {
  readonly supportsDiarization = true; // rough, per chunk
  readonly runsOnDevice = false;

  /** `retryDelaysMs` is overridable for tests only. */
  constructor(private readonly retryDelaysMs: readonly number[] = RETRY_DELAYS_MS) {}

  async transcribe(input: TranscriptionInput): Promise<TranscriptionResult> {
    const chunks = await chunksRepo.listChunks(input.recapId);
    // This recording's choice (Kopsavilkumu iestatījumi) wins over the Settings default.
    const modelChoice = (await getRecapModels(input.recapId)).transcriptionChoice ?? (await getHostedTranscriptionChoice());
    // Keyed by the hosted model choice: switching models re-transcribes instead of mixing outputs.
    const resume = await loadResume(input.recapId, `hosted:${modelChoice}`);
    // Saves are chained so an older snapshot can never land after a newer one (chunks finish out of order).
    let saving: Promise<void> = Promise.resolve();
    const persist = () => (saving = saving.then(() => saveResume(input.recapId, resume)));

    const results: (ChunkResult | null)[] = chunks.map(() => null);
    const total = chunks.length;
    let done = 0;
    let next = 0;
    let failedChunks = 0;
    let failedSeconds = 0;
    let lastError: unknown = null;
    let fatal: unknown = null;

    const worker = async (): Promise<void> => {
      while (fatal === null) {
        throwIfAborted(input.signal);
        const i = next++;
        const chunk = chunks[i];
        if (!chunk) return;

        let result: ChunkResult | undefined = resume.chunks[chunk.index];
        if (!result && chunk.duration < MIN_CHUNK_SECONDS) {
          result = { language: null, segments: [] }; // nothing to hear — and providers reject near-empty audio
        }
        if (!result) {
          try {
            result = await this.transcribeChunk(chunk, modelChoice, input);
            resume.chunks[chunk.index] = result;
            await persist();
          } catch (e) {
            if (input.signal?.aborted) throw abortError();
            if (isFatal(e)) {
              fatal = e;
              return;
            }
            // Retries exhausted: skip it (not cached → a later Retry re-attempts just this chunk).
            lastError = e;
            failedChunks += 1;
            failedSeconds += chunk.duration;
            console.warn(`[hosted] skipped chunk ${chunk.index}: ${e instanceof Error ? e.message : String(e)}`);
            input.onProgress?.(++done, total); // a handled skip is still progress
            continue;
          }
        }
        results[i] = result;
        input.onProgress?.(++done, total);
      }
    };

    await Promise.all(Array.from({ length: Math.min(HOSTED_CONCURRENCY, total) }, () => worker()));
    await saving;
    throwIfAborted(input.signal);
    if (fatal !== null) throw fatal;
    // Every chunk failed → surface the real reason instead of an "empty transcript".
    if (total > 0 && failedChunks === total) {
      throw lastError instanceof Error
        ? lastError
        : new AiRecapError({ code: 'transcription/failed', message: 'Hosted transcription failed.', retryable: true });
    }

    const segments: TranscriptionResultSegment[] = [];
    const languages = new Set<string>();
    let durationSeconds = 0;
    chunks.forEach((chunk, i) => {
      durationSeconds = Math.max(durationSeconds, chunk.startOffset + chunk.duration);
      const r = results[i];
      if (!r) return;
      if (r.language) languages.add(r.language.toLowerCase());
      segments.push(...r.segments);
    });
    return { segments, detectedLanguages: [...languages], durationSeconds, failedChunks, failedSeconds };
  }

  /** One chunk with retries + backoff. Throws a fatal-marked error for auth / fair-use. */
  private async transcribeChunk(
    chunk: { index: number; relativePath: string; startOffset: number; duration: number },
    modelChoice: string,
    input: TranscriptionInput,
  ): Promise<ChunkResult> {
    const audioBase64 = await new File(chunkUri(input.recapId, chunk.relativePath)).base64();
    let last: unknown = null;
    for (let attempt = 0; attempt < HOSTED_CHUNK_ATTEMPTS; attempt++) {
      throwIfAborted(input.signal);
      if (attempt > 0) await delay(this.retryDelaysMs[attempt - 1] ?? 6_000, input.signal);

      const { data, error } = await supabase.functions.invoke<TranscribeResponse>('transcribe', {
        body: {
          audioBase64,
          format: 'm4a',
          durationSeconds: chunk.duration,
          recapId: input.recapId,
          languageHint: input.languageHint ?? 'auto',
          modelChoice,
        },
        signal: timeoutSignal(HOSTED_CHUNK_TIMEOUT_MS, input.signal),
      });

      if (!error && data && !data.error) {
        return {
          language: data.language,
          segments: data.segments.map((s) => ({
            startTime: chunk.startOffset + Math.max(0, s.start),
            endTime: chunk.startOffset + Math.max(s.end, s.start),
            speakerLabel: s.speaker ?? null,
            language: data.language,
            text: s.text,
          })),
        };
      }

      if (input.signal?.aborted) throw abortError();
      const { status, detail } = await describeFailure(error, data);
      const message = messageFor(status, detail);
      if (status === 401 || status === 403 || status === 429) throw fatalError(message, status === 429);
      // 400 = this chunk's audio was rejected; retrying the same bytes won't help.
      last = new AiRecapError({ code: 'transcription/failed', message, retryable: true });
      if (status === 400) break;
    }
    throw last ?? new AiRecapError({ code: 'transcription/failed', message: 'Hosted transcription failed.', retryable: true });
  }
}
