/**
 * ProcessingCoordinator — drives recaps through the pipeline
 *   recorded → [waitingForNetwork] → transcribing → transcribed → summarizing → ready
 * with an ordered offline queue, connectivity-aware resumption, and bounded retries.
 * (AI_RECAP_TECHNICAL_ARCHITECTURE.md §6/§9, MVP task M2-3.)
 *
 * INVARIANT: a failure never deletes source audio; failed recaps rest until retry().
 * Transcription uses an injected TranscriptionProvider (MockTranscriber today; HostedTranscriber in M2).
 * Summarization reuses generateRecap (BYOK); if no key is set, the recap rests at `transcribed`.
 */
import { AiRecapError, type Recap, type TranscriptSegment, isAiRecapError, retryTarget, titleFromTranscript } from '@ai-recap/core';
import { presetContextId } from '@ai-recap/prompts';
import { Recorder } from '@ai-recap/recorder';
import NetInfo from '@react-native-community/netinfo';
import { AppState, type NativeEventSubscription } from 'react-native';

import {
  DEFAULT_SUMMARY_MODEL,
  SmartTranscriber,
  type TranscriptionProvider,
  generateRecap,
  resolveLLMRoute,
} from '../ai';
import { attachmentsRepo, chunksRepo, contextsRepo, recapsRepo, segmentsRepo, usageRepo } from '../db';
import { preferredRecapLanguage, preferredRecapLength } from '../i18n/recapLang';
// The i18next singleton (initialised by ../i18n at app start) — not ../i18n itself, which loads native
// localization and every locale file.
import { t as translate } from 'i18next';
import { reconcileChunksFromManifest } from '../features/recap/manifest';
import { ensureShortChunks } from '../features/recap/normalizeChunks';
import {
  endProcessingActivity,
  endStaleProcessingActivities,
  syncProcessingActivity,
} from '../features/recap/processingLiveActivity';
import { clearResume } from '../features/recap/transcriptResume';
import { syncUsage } from '../features/usage/syncUsage';
import { track } from '../analytics/track';
import { newId } from '../lib/ids';
import { getProcessingPaused, getRecapLanguage, getRecapModels, getSummaryModel, setAdUnlock, setProcessingPaused, setTranscriptionCoverage } from '../lib/prefs';
import { withRetry } from './backoff';

/**
 * Map an error to a low-cardinality bucket for analytics `reason` props. NEVER the raw message
 * (which can contain content/urls); only a stable enum of failure classes.
 */
function failureBucket(e: unknown): string {
  if (isAiRecapError(e)) return e.code; // already a stable code like 'transcription/failed'
  const msg = e instanceof Error ? `${e.name} ${e.message}` : String(e);
  if (/stall/i.test(msg)) return 'stalled';
  if (/network|fetch|timeout|timed out|offline/i.test(msg)) return 'network';
  if (/401|403|unauthor|forbidden|key/i.test(msg)) return 'auth';
  if (/429|rate/i.test(msg)) return 'rate_limit';
  if (/5\d\d|server/i.test(msg)) return 'server';
  return 'other';
}

// The watchdog fires only after this long WITHOUT progress (a heartbeat per chunk resets it), so a
// legitimately long recording — a 1h40m watch file is ~100 chunks — is never killed for taking time;
// only a genuinely stuck pass is. Each network call still has its own 120 s timeout underneath.
const STALL_DEADLINE_MS = 8 * 60_000;

/** Resolves when `signal` aborts (never, if it does not). */
function onAbort(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener('abort', () => resolve(), { once: true });
  });
}

export class ProcessingCoordinator {
  private queue: string[] = [];
  private processing = false;
  /** The recap being worked on right now and the controller that cancels its network calls. */
  private current: { id: string; controller: AbortController } | null = null;
  /** Set by forceStop(); nothing runs until the user reruns a recap or resumes. */
  private paused = false;
  private online = true;
  /** The network went away at some point during the current stage (it may already be back). */
  private wentOffline = false;
  private netUnsub: (() => void) | null = null;
  private appStateSub: NativeEventSubscription | null = null;
  private listeners = new Set<() => void>();
  /** Last failure per recap (in-memory) so the UI can explain a *Failed status and offer Retry. */
  private lastErrors = new Map<string, string>();
  /** Reset by the active watchdog on each unit of progress; a no-op between passes. */
  private heartbeat: () => void = () => {};
  /** Live progress for the recap being processed, for the UI + Dynamic Island. `done/total` are the
   *  transcribed-chunk counts; during recap generation the phase is 'summarizing' (no chunk count). */
  private progress: { id: string; phase: 'transcribing' | 'summarizing'; done: number; total: number } | null = null;

  constructor(private readonly transcriber: TranscriptionProvider) {}

  /** Live (rolling) transcription passes for recordings still in progress — see transcribeAhead(). */
  private live = new Map<string, { controller: AbortController; again: boolean; run: Promise<void> }>();

  /**
   * Transcribe a recording's finished fragments in the background WHILE it is still recording (called
   * by useRecording every N minutes of audio). Each transcribed fragment lands in the resume cache, so
   * the pass after Finish only sends what is left: the recap is ready sooner, and if the session is
   * interrupted every transcribed minute is kept. Recording is never touched — only closed fragment
   * files are read. Best-effort: anything that fails here is simply re-attempted by the normal pass.
   * One live pass per recap; a trigger while one is running queues exactly one follow-up pass.
   */
  transcribeAhead(recapId: string): void {
    if (this.paused) return; // the user force-stopped processing — no AI calls until they resume
    const existing = this.live.get(recapId);
    if (existing) {
      existing.again = true;
      return;
    }
    const entry = { controller: new AbortController(), again: true, run: Promise.resolve() };
    this.live.set(recapId, entry);
    entry.run = (async () => {
      try {
        while (entry.again && !entry.controller.signal.aborted && !this.paused) {
          entry.again = false;
          await this.transcriber.transcribe({
            recapId,
            audioUris: [],
            signal: entry.controller.signal,
            languageHint: await getRecapLanguage(recapId),
          });
        }
      } catch (e) {
        if (!entry.controller.signal.aborted) console.warn('[processing] live transcription pass failed:', e instanceof Error ? e.message : String(e));
      } finally {
        this.live.delete(recapId);
      }
    })();
  }

  /** Stop a recording's live pass (discarded recording) and wait until it has stopped writing. */
  async cancelLiveTranscription(recapId: string): Promise<void> {
    const entry = this.live.get(recapId);
    if (!entry) return;
    entry.controller.abort();
    await entry.run.catch(() => undefined);
  }

  /** Human-readable reason for the most recent failure of this recap, if any. */
  getLastError(recapId: string): string | null {
    return this.lastErrors.get(recapId) ?? null;
  }

  private recordFailure(recapId: string, stage: 'transcription' | 'summary', e: unknown): void {
    const message = e instanceof Error ? e.message : String(e);
    this.lastErrors.set(recapId, message);
    console.warn(`[processing] ${stage} failed for ${recapId}:`, message);
    // Funnel: a single choke point for every real failure (missing-key rests earlier, never here).
    const reason = failureBucket(e);
    if (stage === 'transcription') track('transcript_failed', { reason });
    else track('recap_failed', { reason });
  }

  start(): void {
    void NetInfo.fetch().then((s) => {
      this.online = s.isConnected !== false;
    });
    this.netUnsub = NetInfo.addEventListener((s) => {
      const wasOnline = this.online;
      this.online = s.isConnected !== false;
      if (!this.online) this.wentOffline = true;
      if (!wasOnline && this.online) void this.resumeWaiting().catch(() => undefined);
    });
    // Returning to the foreground resumes a transcription that iOS suspended/killed while backgrounded.
    // Only when idle, and via resumeResting() (NOT recover()) so a recording that is still live in the
    // foreground — iOS keeps capturing in the background — is never prematurely finalized/transcribed.
    this.appStateSub = AppState.addEventListener('change', (state) => {
      if (state === 'active' && !this.paused && !this.processing) void this.resumeResting().catch(() => undefined);
    });
    // iOS 26: while the system's continued-processing card shows progress, our own processing Live
    // Activity steps aside (two progress islands for one job would be noise).
    this.systemCardSub = Recorder.addListener('continuedProcessing', ({ running }) => {
      this.systemCard = running;
      if (running) void endProcessingActivity();
    });
  }

  stop(): void {
    this.netUnsub?.();
    this.netUnsub = null;
    this.appStateSub?.remove();
    this.appStateSub = null;
    this.systemCardSub?.remove();
    this.systemCardSub = null;
  }

  /** The system continued-processing card is showing (iOS 26+, app in the background). */
  private systemCard = false;
  /**
   * iOS 26 continued-processing card (BGContinuedProcessingTask) — OFF since build 81 (user decision): iOS
   * pops that card out big when it appears, when its text changes and when it finishes, and apps can't
   * keep it compact. We use our own processing Live Activity instead (always compact in the Dynamic
   * Island) + the ~30 s background grace; live transcription during recording leaves little to do, and
   * anything unfinished resumes when the app is opened. Flip to true to bring the system card back.
   */
  private static readonly SYSTEM_CONTINUED_PROCESSING = false;
  private systemCardSub: { remove: () => void } | null = null;

  /**
   * Report a processing phase + overall progress: to the system card (iOS 26 — keeps the work running
   * after the user leaves the app) and to our own Live Activity unless the system card is showing.
   */
  private reportProgress(
    activity: Parameters<typeof syncProcessingActivity>[0],
    fraction: number,
  ): void {
    if (ProcessingCoordinator.SYSTEM_CONTINUED_PROCESSING) {
      void Recorder.setBackgroundProcessing(true, 'AI Recap', translate(`processing.${activity.phase}`));
      void Recorder.setBackgroundProgress(fraction);
    }
    if (!this.systemCard) void syncProcessingActivity(activity);
  }

  /**
   * Back online: queue the recaps that were parked while offline (waitingForNetwork, or transcribed and
   * waiting for their summary). A parked recap has left the queue, so draining the queue alone would
   * leave it waiting until the app is reopened.
   */
  private async resumeWaiting(): Promise<void> {
    if (this.paused) return;
    for (const r of await recapsRepo.listByStatuses(['waitingForNetwork', 'transcribed'])) {
      if (!this.queue.includes(r.id) && !this.held.has(r.id)) this.queue.push(r.id);
    }
    await this.pump();
  }

  /** Recaps a screen is regenerating / re-transcribing itself — not to be resumed as interrupted work. */
  private held = new Set<string>();

  /** Run a screen's own AI work on a recap; returning to the app meanwhile must not start it a second time. */
  async hold<T>(recapId: string, work: () => Promise<T>): Promise<T> {
    this.held.add(recapId);
    try {
      return await work();
    } finally {
      this.held.delete(recapId);
    }
  }

  /** The recap is being deleted: stop everything that still works on it and forget it. */
  async discard(recapId: string): Promise<void> {
    this.queue = this.queue.filter((q) => q !== recapId);
    this.lastErrors.delete(recapId);
    if (this.current?.id === recapId) {
      this.current.controller.abort();
      this.current = null;
    }
    await this.cancelLiveTranscription(recapId);
  }

  /** Subscribe to status changes (UI can refresh). Returns an unsubscribe function. */
  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private notify(): void {
    for (const l of this.listeners) l();
  }

  async enqueue(recapId: string): Promise<void> {
    await this.setPaused(false);
    if (!this.queue.includes(recapId)) this.queue.push(recapId);
    await this.pump();
  }

  /** True while this recap's transcription/summary call is actually in flight (not merely resting). */
  isActive(recapId: string): boolean {
    return this.current?.id === recapId;
  }

  private async setPaused(paused: boolean): Promise<void> {
    this.paused = paused;
    await setProcessingPaused(paused);
  }

  /** Id of the recap currently being processed (for the "Apstrādā…" banner), if any. */
  currentId(): string | null {
    return this.current?.id ?? null;
  }

  isPaused(): boolean {
    return this.paused;
  }

  /** Live progress for this recap while it is being processed (transcribing or generating), else null. */
  processingProgress(recapId: string): { phase: 'transcribing' | 'summarizing'; done: number; total: number } | null {
    return this.progress && this.progress.id === recapId ? { ...this.progress } : null;
  }

  /**
   * Force stop: abort the in-flight network call, rewind the current recap to its last resting
   * state (so it can be rerun from its screen), drop the rest of the queue and pause. Nothing runs
   * again until the user reruns a recap (Retry / Restart / Generate) or calls resumeAll().
   */
  async forceStop(): Promise<void> {
    await this.setPaused(true);
    this.queue = [];
    const stopped = this.current;
    this.current = null;
    // Abort the in-flight call. The worker may not be cancellable (Apple on-device recognition, a
    // hung native call), so don't wait for it: rewind the resting state here and detach (pump() races
    // the pass against its abort signal, and an orphaned pass never writes once its signal is aborted).
    stopped?.controller.abort();
    for (const entry of this.live.values()) entry.controller.abort(); // live passes stop too
    await this.rewindBusy();
    this.notify();
  }

  /** Every recap that looks busy rests at its last stable state: transcribing → recorded, summarizing → transcribed. */
  private async rewindBusy(): Promise<void> {
    for (const r of await recapsRepo.listByStatuses(['transcribing'])) {
      await recapsRepo.updateRecapStatus(r.id, 'recorded');
    }
    for (const r of await recapsRepo.listByStatuses(['summarizing'])) {
      await recapsRepo.updateRecapStatus(r.id, 'transcribed');
    }
  }

  /** Continue processing every recap that is resting mid-pipeline. */
  async resumeAll(): Promise<void> {
    await this.setPaused(false);
    const resumable = await recapsRepo.listByStatuses(['recorded', 'waitingForNetwork', 'transcribed']);
    for (const r of resumable) if (!this.queue.includes(r.id)) this.queue.push(r.id);
    this.notify();
    await this.pump();
  }

  private isAbort(e: unknown): boolean {
    return e instanceof Error && (e.name === 'AbortError' || /aborted|stopped/i.test(e.message));
  }

  async retry(recapId: string): Promise<void> {
    const recap = await recapsRepo.getRecap(recapId);
    if (!recap) return;
    const target = retryTarget(recap.status);
    if (target) {
      this.lastErrors.delete(recapId);
      await recapsRepo.updateRecapStatus(recapId, target);
      this.notify();
    }
    await this.enqueue(recapId);
  }

  /**
   * User-initiated restart of a recap that looks stuck while "busy": rewind to the last resting state
   * (recorded, or transcribed when a transcript exists) and put it at the front of the queue.
   */
  async restart(recapId: string): Promise<void> {
    const recap = await recapsRepo.getRecap(recapId);
    if (!recap || recap.status === 'recording') return;
    const hasTranscript = (await segmentsRepo.listSegments(recapId)).length > 0;
    const target: Recap['status'] = hasTranscript && ['summarizing', 'transcribed', 'summaryFailed', 'ready'].includes(recap.status) ? 'transcribed' : 'recorded';
    this.lastErrors.delete(recapId);
    if (this.current?.id === recapId) {
      this.current.controller.abort(); // cancel the in-flight attempt first; pump() moves on without waiting for it
      this.current = null;
    }
    await recapsRepo.updateRecapStatus(recapId, target);
    this.queue = this.queue.filter((q) => q !== recapId);
    this.queue.unshift(recapId);
    await this.setPaused(false);
    this.notify();
    void this.pump();
  }

  /**
   * COLD-LAUNCH recovery (call once from bootstrap only). A recap left in `recording` by a crash/kill
   * is an orphan — rebuild it from the chunks persisted on disk (§5.5) — then resume resting work.
   * MUST NOT run on every foreground: on a warm resume a `recording` recap may be a live session that
   * iOS kept capturing in the background, and finalizing it would transcribe a partial + double-process
   * it on Finish. The AppState path uses resumeResting() instead.
   */
  async recover(): Promise<void> {
    for (const r of await recapsRepo.listByStatuses(['recording'])) {
      // The recorder writes every finished chunk to the manifest first; the app can be killed before the
      // matching database row lands, so the manifest decides what was recorded.
      await reconcileChunksFromManifest(r.id, 0).catch(() => 0);
      const chunks = await chunksRepo.listChunks(r.id);
      const duration = chunks.reduce((sum, c) => sum + c.duration, 0);
      await recapsRepo.updateRecap(r.id, { status: 'recorded', durationSeconds: duration, endedAt: Date.now() });
      if (duration > 0) await setAdUnlock(false); // as after Finish: the ad's recording has been made
    }
    await this.resumeResting();
  }

  /**
   * Resume work resting mid-pipeline. Safe on every return to the foreground: unlike recover() it never
   * touches `recording` recaps, so a recording in progress is never prematurely finalized.
   */
  private async resumeResting(): Promise<void> {
    for (const r of await recapsRepo.listByStatuses(['transcribing'])) {
      if (!this.held.has(r.id)) await recapsRepo.updateRecapStatus(r.id, 'recorded');
    }
    for (const r of await recapsRepo.listByStatuses(['summarizing'])) {
      if (!this.held.has(r.id)) await recapsRepo.updateRecapStatus(r.id, 'transcribed');
    }
    // A force-stop survives relaunch: resting recaps stay put until the user runs one or resumes all.
    if (await getProcessingPaused()) {
      this.paused = true;
      this.notify();
      return;
    }
    const resumable = await recapsRepo.listByStatuses(['recorded', 'waitingForNetwork', 'transcribed']);
    for (const r of resumable) {
      if (!this.queue.includes(r.id) && !this.held.has(r.id)) this.queue.push(r.id);
    }
    this.notify();
    // Processing runs in the background — callers (bootstrap) must never wait on network/AI work.
    void this.pump();
  }

  private async pump(): Promise<void> {
    if (this.processing || this.paused) return;
    this.processing = true;
    // Hold background time so a pass keeps running for the extra minutes iOS grants after the app is
    // backgrounded; released as soon as the queue drains. Resumable transcription covers the rest.
    void Recorder.beginBackgroundTask();
    // iOS 26+: work is pending — leaving the app now hands it to a system continued-processing task
    // (progress card) so transcription + recap keep running until done; only a force-quit stops it.
    if (ProcessingCoordinator.SYSTEM_CONTINUED_PROCESSING) {
      void Recorder.setBackgroundProcessing(true, 'AI Recap', translate('processing.transcribing'));
    }
    // Clear any island left behind by a crash/kill before showing progress for this run. AWAITED: fired
    // and forgotten, it raced the first progress report and ended the island it had just started (hidden
    // while the iOS system card was used; visible as "no progress in the Dynamic Island" once it was off).
    await endStaleProcessingActivities().catch(() => undefined);
    try {
      while (this.queue.length > 0 && !this.paused) {
        const id = this.queue[0];
        if (!id) break;
        const controller = new AbortController();
        const pass = { id, controller };
        this.current = pass;
        this.notify();
        try {
          // A force-stop/restart aborts the signal; the pass is then abandoned immediately even if the
          // underlying work cannot be cancelled (it is guarded against writing after abort).
          await Promise.race([
            this.withWatchdog(id, this.processRecap(id, controller.signal), controller).catch(() => undefined),
            onAbort(controller.signal),
          ]);
        } finally {
          if (this.current === pass) this.current = null;
          if (this.progress?.id === id) this.progress = null;
          void endProcessingActivity(); // this pass is done/failed/stopped — drop the island
          this.notify();
        }
        this.queue = this.queue.filter((q) => q !== id);
      }
    } finally {
      this.processing = false;
      void Recorder.setBackgroundProcessing(false, '', ''); // queue drained → the system card completes
      void Recorder.endBackgroundTask();
    }
  }

  /**
   * The queue is sequential, so one stalled recap would block every later one. This is a STALL
   * watchdog: the deadline is re-armed on every heartbeat (one per transcribed chunk), so it fires
   * only when a pass makes no progress for `STALL_DEADLINE_MS`, never merely because a recording is
   * long. Each network call still carries its own 120 s timeout underneath.
   */
  private async withWatchdog(id: string, work: Promise<void>, controller: AbortController): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let resolveDeadline: (v: 'timeout') => void = () => {};
    const deadline = new Promise<'timeout'>((resolve) => {
      resolveDeadline = resolve;
    });
    const arm = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => resolveDeadline('timeout'), STALL_DEADLINE_MS);
    };
    this.heartbeat = arm; // progress re-arms the deadline
    arm();
    try {
      const outcome = await Promise.race([work.then(() => 'done' as const), deadline]);
      if (outcome === 'timeout' && !controller.signal.aborted) {
        // Abort FIRST so the stalled pass bails at its next `signal.aborted` checkpoint instead of
        // continuing to run — otherwise it would later overwrite the failed status back to
        // transcribed/ready and keep writing (a "zombie pass" that can double-write the transcript).
        controller.abort();
        const recap = await recapsRepo.getRecap(id);
        const stage = recap?.status === 'summarizing' ? 'summary' : 'transcription';
        this.recordFailure(id, stage, new Error(`Processing stalled for ${Math.round(STALL_DEADLINE_MS / 60000)} min — stopped so other recordings can continue.`));
        await this.setStatus(id, stage === 'summary' ? 'summaryFailed' : 'transcriptionFailed');
      }
    } finally {
      if (timer) clearTimeout(timer);
      this.heartbeat = () => {};
    }
  }

  private async setStatus(id: string, status: Recap['status']): Promise<void> {
    await recapsRepo.updateRecapStatus(id, status);
    this.notify();
  }

  private async processRecap(id: string, signal: AbortSignal): Promise<void> {
    // Advance one recap as far as it can go this pass. `guard` prevents any accidental infinite loop.
    for (let guard = 0; guard < 12; guard++) {
      if (signal.aborted) return; // stopped by the user — the coordinator already rewound the status
      const recap = await recapsRepo.getRecap(id);
      if (!recap || signal.aborted) return;

      switch (recap.status) {
        case 'recorded':
        case 'waitingForNetwork': {
          if (!this.online) {
            await this.setStatus(id, 'waitingForNetwork');
            return;
          }
          track('recap_started');
          await this.setStatus(id, 'transcribing');
          break;
        }
        case 'transcribing': {
          try {
            await this.doTranscription(recap, signal);
            if (signal.aborted) return;
            track('transcript_succeeded', { durationSec: Math.round(recap.durationSeconds) });
            await this.setStatus(id, 'transcribed');
          } catch (e) {
            if (signal.aborted) return; // force-stopped: forceStop() already rewound to `recorded`
            if (!this.online || this.wentOffline) {
              // The network went away in the middle: not a failure. What was transcribed is cached; the
              // rest follows when it is back — at once if it already is.
              await this.setStatus(id, 'waitingForNetwork');
              if (this.online) break;
              return;
            }
            this.recordFailure(id, 'transcription', e); // includes request timeouts — never leave it "transcribing"

            await this.setStatus(id, 'transcriptionFailed');
            return;
          }
          break;
        }
        case 'transcribed': {
          const segCount = (await segmentsRepo.listSegments(recap.id)).length;
          if (segCount === 0) {
            // Older builds stored an empty transcript for a real recording (one long watch chunk → empty
            // model reply). Running such a recap means transcribing it again, not summarizing nothing.
            if (recap.durationSeconds >= 5) {
              await this.setStatus(id, 'recorded');
              break;
            }
            return; // genuinely silent clip: nothing to summarize
          }
          if ((await resolveLLMRoute(DEFAULT_SUMMARY_MODEL)) === null) return; // rest until a key or Unlimited is available
          await this.setStatus(id, 'summarizing');
          break;
        }
        case 'summarizing': {
          try {
            await this.doSummary(recap, signal);
            if (signal.aborted) return;
            track('recap_succeeded', { durationSec: Math.round(recap.durationSeconds) });
            await this.setStatus(id, 'ready');
            // Reached a terminal state → free the resume cache even for a partially-transcribed recap
            // (it is kept across transcription retries, but a `ready` recap never re-transcribes, so it
            // would otherwise leak the whole transcript into AsyncStorage indefinitely).
            await clearResume(id).catch(() => undefined);
          } catch (e) {
            if (signal.aborted) return; // force-stopped: forceStop() already rewound to `transcribed`
            const missingKey = isAiRecapError(e) && e.code === 'llm/missing-key';
            if (missingKey || !this.online || this.wentOffline) {
              await this.setStatus(id, 'transcribed');
              if (!missingKey && this.online) break; // only a short drop: try again now
              return;
            }
            this.recordFailure(id, 'summary', e);
            await this.setStatus(id, 'summaryFailed');
            return;
          }
          break;
        }
        default:
          void syncUsage(); // recap reached a resting state → mirror usage to the backend
          return; // ready, or a failed state awaiting retry()
      }
    }
  }

  private async doTranscription(recap: Recap, signal?: AbortSignal): Promise<void> {
    // Watch recordings arrive as one long file; transcribe in ≤ 60 s pieces like phone recordings.
    // Splitting a 100-minute file is a single opaque native call (one chunk ⇒ onProgress fires only
    // once), so keep the stall watchdog armed with a periodic heartbeat for the whole split phase.
    // The same heartbeat covers waiting for a live pass (transcribeAhead) that is still running for this
    // recording: let it finish first, so both passes never send — or cache — the same fragments twice.
    const splitBeat = setInterval(() => this.heartbeat(), 60_000);
    try {
      await this.live.get(recap.id)?.run.catch(() => undefined);
      await ensureShortChunks(recap.id, undefined, () => this.heartbeat()).catch((e) => console.warn('[processing] chunk split skipped:', String(e)));
    } finally {
      clearInterval(splitBeat);
    }
    const chunks = await chunksRepo.listChunks(recap.id);
    this.wentOffline = !this.online;
    // The transcriber retries each chunk and SKIPS ones that keep failing, so a single bad chunk never
    // loses the whole recording. It only throws for a bad key or the user's stop.
    const result = await this.transcriber.transcribe({
      recapId: recap.id,
      audioUris: chunks.map((ch) => ch.relativePath),
      signal,
      languageHint: await getRecapLanguage(recap.id),
      onProgress: (done, total) => {
        this.heartbeat();
        this.progress = { id: recap.id, phase: 'transcribing', done, total };
        // Transcription fills 5–85 % of the system progress bar; the recap call takes the rest.
        this.reportProgress({ id: recap.id, phase: 'transcribing', done, total, title: recap.title }, 0.05 + (0.8 * done) / Math.max(1, total));
        this.notify();
      },
    });
    if ((!this.online || this.wentOffline) && (result.failedChunks ?? 0) > 0) {
      // Offline during some chunk: skipped for lack of a network, not because they are bad. Finish the
      // transcript (only the missing chunks are sent) instead of making a recap of half a meeting. The
      // network being back by now changes nothing: the chunks skipped meanwhile are still missing.
      throw new AiRecapError({ code: 'transcription/failed', message: 'No connection.', retryable: true });
    }
    if (result.segments.length === 0 && recap.durationSeconds >= 5) {
      // Nothing at all came back for a real recording — surface it (Retry / another model) rather than
      // resting forever at "transcribed" with nothing to summarize. Clear the resume cache first, or the
      // retry would reuse the cached empty chunks and fail again — making "Try again" futile.
      await clearResume(recap.id).catch(() => undefined);
      this.wentOffline = false; // every chunk was answered — not a network problem, so don't pay for it again
      throw new AiRecapError({ code: 'transcription/failed', message: 'The transcript came back empty (no speech recognized). Try again or choose another transcription model.', retryable: true });
    }
    // Remember how much couldn't be transcribed, so the recap screen can note the gap (partial success).
    await setTranscriptionCoverage(recap.id, {
      failedSeconds: Math.round(result.failedSeconds ?? 0),
      failedChunks: result.failedChunks ?? 0,
    }).catch(() => undefined);
    const segments = result.segments.map<TranscriptSegment>((s) => ({
      id: newId(),
      recapId: recap.id,
      startTime: s.startTime,
      endTime: s.endTime,
      speakerLabel: s.speakerLabel,
      language: s.language,
      text: s.text,
    }));
    await segmentsRepo.replaceSegments(recap.id, segments);
    // Fully transcribed AND saved → free the resume cache (freed earlier, a failed save — storage full —
    // meant paying for the whole transcription again). If chunks are still missing, keep it so a later
    // Retry reuses the successes and only re-attempts the gaps.
    if ((result.failedChunks ?? 0) === 0) await clearResume(recap.id).catch(() => undefined);
    // Provisional name from the first words spoken; replaced by the AI title once the recap is generated.
    const provisionalTitle = recap.title.trim() ? undefined : titleFromTranscript(segments.map((s) => s.text));
    await recapsRepo.updateRecap(recap.id, {
      detectedLanguages: result.detectedLanguages,
      ...(provisionalTitle ? { title: provisionalTitle } : {}),
    });
    // Usage accounting (M5-5): seconds transcribed + which provider did it.
    await usageRepo
      .addUsage({
        id: newId(),
        recapId: recap.id,
        recordingSeconds: 0,
        transcriptionSeconds: result.durationSeconds || recap.durationSeconds,
        inputTokens: 0,
        outputTokens: 0,
        model: '',
        provider: (result.runsOnDevice ?? this.transcriber.runsOnDevice) ? 'on-device' : 'transcription',
        estimatedCostMicros: 0,
        occurredAt: Date.now(),
        syncedToBackend: false,
      })
      .catch(() => undefined);
  }

  private async doSummary(recap: Recap, signal?: AbortSignal): Promise<void> {
    // Recap generation is a background/foreground-resumable stage too: give it a fresh watchdog window
    // and surface it as active work (Dynamic Island + in-app progress).
    this.heartbeat();
    this.wentOffline = !this.online;
    this.progress = { id: recap.id, phase: 'summarizing', done: 0, total: 0 };
    // One long AI call with no intermediate progress — the native side creeps the bar while it runs.
    this.reportProgress({ id: recap.id, phase: 'summarizing', done: 0, total: 0, title: recap.title }, 0.88);
    this.notify();
    const segments = await segmentsRepo.listSegments(recap.id);
    const context =
      (await contextsRepo.getContext(recap.contextId ?? presetContextId('workMeeting'))) ?? null;
    const override = await getRecapModels(recap.id);
    const route = await resolveLLMRoute(override.summaryModel ?? (await getSummaryModel()) ?? DEFAULT_SUMMARY_MODEL, override.summaryChoice);
    if (!route) throw new AiRecapError({ code: 'llm/missing-key', message: 'No LLM available (no key, not Unlimited).' });
    const extraContext = await attachmentsRepo.collectExtraContext(recap.id).catch(() => undefined);
    const recapLanguage = await preferredRecapLanguage().catch(() => undefined);
      const recapLength = await preferredRecapLength();
    const generated = await withRetry(
      () =>
        generateRecap({
          recapId: recap.id,
          meta: {
            title: recap.title || undefined,
            detectedLanguages: recap.detectedLanguages,
            durationSeconds: recap.durationSeconds,
            recordedAt: recap.startedAt,
            recapLanguage,
            recapLength,
          },
          context,
          transcript: segments,
          provider: route.provider,
          model: route.model,
          extraContext,
          signal,
        }),
      {
        attempts: 2,
        baseMs: 5_000,
        shouldRetry: (e) => !(isAiRecapError(e) && e.code === 'llm/missing-key') && !this.isAbort(e),
        signal,
      },
    );
    // Auto-name the recap from the model's title (the user can rename it any time on the recap screen).
    // Auto-name: the model's title replaces an empty title or the provisional first-words title, but
    // never a name the user typed.
    const aiTitle = generated?.doc?.title?.trim();
    const current = recap.title.trim();
    const provisional = titleFromTranscript(segments.map((s) => s.text));
    if (aiTitle && (!current || current === provisional)) {
      await recapsRepo.updateRecap(recap.id, { title: aiTitle });
    }
  }
}

/** App-wide singleton. OpenAI Whisper if an OpenAI key is set, else Apple on-device (Product Plan §7). */
export const processingCoordinator = new ProcessingCoordinator(new SmartTranscriber());
