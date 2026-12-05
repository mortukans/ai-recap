/**
 * Anonymous product analytics (funnel events). Sends a whitelisted event name plus a few scalar
 * props to our own EU backend (`log-event` Edge Function). Mirrors the crash pipeline's posture:
 * NEVER sends recording content, transcripts, recaps, keys, names or any personal data.
 *
 * Best-effort throughout: it never throws and never blocks the app, batches events, flushes on a
 * timer / on app background / when the buffer fills, and no-ops when the backend is unconfigured or
 * analytics is switched off. A per-launch random `session_id` stitches a funnel without identity.
 */
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import { AppState, Platform } from 'react-native';

import { supabase } from '../api/supabase';
import { config, isBackendConfigured } from '../config';

/** Master kill switch. Flip to false to disable all analytics without ripping out call sites. */
export const ANALYTICS_ENABLED = true;

/** The event catalogue. Names here MUST match the server whitelist in `log-event`. */
export type AnalyticsEvent =
  | { event: 'app_open'; props?: Record<string, never> }
  | { event: 'onboarding_complete'; props?: { choice?: 'free' | 'plans' } }
  | { event: 'recording_started'; props?: { source?: 'phone' | 'watch' } }
  | { event: 'recap_started'; props?: Record<string, never> }
  | { event: 'transcript_succeeded'; props?: { durationSec?: number; model?: string } }
  | { event: 'transcript_failed'; props?: { reason?: string } }
  | { event: 'recap_succeeded'; props?: { durationSec?: number } }
  | { event: 'recap_failed'; props?: { reason?: string } }
  | { event: 'paywall_viewed'; props?: { source?: string } }
  | { event: 'purchase_succeeded'; props?: { product?: string } }
  | { event: 'purchase_cancelled'; props?: { product?: string } }
  | { event: 'ad_offered'; props?: Record<string, never> }
  | { event: 'ad_completed'; props?: Record<string, never> }
  | { event: 'ad_failed'; props?: { reason?: 'not_earned' | 'load_failed' | 'grant_failed' } };

type Scalar = string | number | boolean;
interface QueuedEvent {
  event: string;
  props: Record<string, Scalar>;
  occurred_at: string;
}

const FLUSH_AT = 10; // buffer size that triggers an immediate flush
const FLUSH_EVERY_MS = 15_000;

const sessionId = randomId();
let queue: QueuedEvent[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let installed = false;

function randomId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function deviceEnv() {
  const c = Constants as unknown as { nativeAppVersion?: string | null; nativeBuildVersion?: string | null };
  return {
    session_id: sessionId,
    app_version: c.nativeAppVersion ?? Constants.expoConfig?.version ?? null,
    build_number: c.nativeBuildVersion ?? null,
    platform: Platform.OS,
    os_version: Device.osVersion ?? (Platform.Version != null ? String(Platform.Version) : null),
    // Hardware model ("iPhone 15 Pro"), NOT the user-assigned device name (which can contain a name).
    device_model: Device.modelName ?? null,
  };
}

function scheduleFlush(): void {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    void flush();
  }, FLUSH_EVERY_MS);
}

/** Record a funnel event. Deduping is not needed; this is fire-and-forget and swallows its failures. */
export function track<E extends AnalyticsEvent>(event: E['event'], props?: E['props']): void {
  try {
    if (!ANALYTICS_ENABLED || !isBackendConfigured()) return;
    queue.push({ event, props: (props ?? {}) as Record<string, Scalar>, occurred_at: new Date().toISOString() });
    if (queue.length >= FLUSH_AT) void flush();
    else scheduleFlush();
  } catch {
    /* analytics must never make things worse */
  }
}

/** Send and clear the buffer. Safe to call anytime; no-ops when empty. */
export async function flush(): Promise<void> {
  if (!ANALYTICS_ENABLED || !isBackendConfigured() || queue.length === 0) return;
  const batch = queue;
  queue = [];
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  try {
    let token = config.supabaseAnonKey;
    try {
      const { data } = await supabase.auth.getSession();
      if (data.session?.access_token) token = data.session.access_token;
    } catch {
      /* fall back to the anon key */
    }
    await fetch(`${config.supabaseUrl}/functions/v1/log-event`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: config.supabaseAnonKey, Authorization: `Bearer ${token}` },
      body: JSON.stringify({ ...deviceEnv(), events: batch }),
    });
  } catch {
    /* best-effort: drop on failure rather than retrying forever */
  }
}

/** Install once at startup: flush when the app goes to background/inactive so events aren't lost. */
export function installAnalytics(): void {
  if (installed) return;
  installed = true;
  try {
    AppState.addEventListener('change', (state) => {
      if (state === 'background' || state === 'inactive') void flush();
    });
  } catch {
    /* if AppState is unavailable the timer-based flush still covers us */
  }
}
