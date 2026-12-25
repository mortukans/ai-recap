/**
 * Entitlement store (MVP task M5-2). Resolution order:
 *   1. server truth — GET /entitlements (Supabase Edge Function, RevenueCat webhook-fed)
 *   2. RevenueCat customer info on the device (works before the webhook lands / offline)
 *   3. last known value cached on device
 *   4. Free
 * Consumers subscribe via `subscribeEntitlements`; `useCapabilities` derives the capability set.
 */
import { type Entitlements, NO_ENTITLEMENTS } from '@ai-recap/core';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { isBackendConfigured } from '../config';
import { ensureSession, supabase } from '../api/supabase';
import { DEV_TOOLS_ENABLED } from '../lib/devtools';
import { type DevTierOverride, getDevTierOverride } from '../lib/prefs';
import { getStoreEntitlements, onCustomerInfoChange } from './revenuecat';

const CACHE_KEY = 'airecap.entitlements';

let current: Entitlements = NO_ENTITLEMENTS;
// Developer-only forced entitlements (tier override). Always null in the public build (the override
// is only ever applied when DEV_TOOLS_ENABLED), so this never affects real users.
let override: Entitlements | null = null;
let loaded = false;
const listeners = new Set<(e: Entitlements) => void>();

/** The value consumers see: the dev override when set, otherwise the resolved real entitlements. */
function effective(): Entitlements {
  return override ?? current;
}

function notify(): void {
  const e = effective();
  for (const l of listeners) l(e);
}

const OVERRIDE_ENTITLEMENTS: Record<Exclude<DevTierOverride, null>, Entitlements> = {
  free: { unlimitedActive: false, byokLifetime: false },
  unlimited: { unlimitedActive: true, byokLifetime: false },
  byok: { unlimitedActive: false, byokLifetime: true },
};

/** Force a plan for testing (dev/internal builds only). `null` clears the override. No-op otherwise. */
export function applyDevTierOverride(tier: DevTierOverride): void {
  if (!DEV_TOOLS_ENABLED) return;
  override = tier === null ? null : OVERRIDE_ENTITLEMENTS[tier];
  notify();
}

function merge(a: Entitlements, b: Entitlements): Entitlements {
  // A purchase seen by either source counts; the server can only add authority, not hide a receipt
  // the device already holds (webhook lag).
  return { unlimitedActive: a.unlimitedActive || b.unlimitedActive, byokLifetime: a.byokLifetime || b.byokLifetime };
}

function set(e: Entitlements): void {
  current = e;
  loaded = true;
  void AsyncStorage.setItem(CACHE_KEY, JSON.stringify(e)).catch(() => undefined);
  notify();
}

async function fetchServerEntitlements(): Promise<Entitlements | null> {
  if (!isBackendConfigured()) return null;
  try {
    await ensureSession();
    const { data, error } = await supabase.functions.invoke<{ unlimitedActive: boolean; byokLifetime: boolean }>(
      'entitlements',
      { method: 'GET' },
    );
    if (error || !data) return null;
    return { unlimitedActive: !!data.unlimitedActive, byokLifetime: !!data.byokLifetime };
  } catch {
    return null;
  }
}

/** Current value (synchronous); Free until the first refresh completes. Honours the dev override. */
export function getEntitlements(): Entitlements {
  return effective();
}

export function subscribeEntitlements(listener: (e: Entitlements) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Re-resolve from server + store. Safe to call often. */
export async function refreshEntitlements(): Promise<Entitlements> {
  const [server, store] = await Promise.all([fetchServerEntitlements(), getStoreEntitlements()]);
  // Neither the server nor the store answered (offline) → keep what we last knew: a paying user must
  // not be cut down to Free limits, e.g. a 15-minute recording, for lack of a network.
  if (server === null && store === null) return current;
  const resolved = merge(server ?? NO_ENTITLEMENTS, store ?? NO_ENTITLEMENTS);
  set(resolved);
  return resolved;
}

/** Apply a result that came straight from a purchase/restore call. */
export function applyEntitlements(e: Entitlements): void {
  set(merge(current, e));
}

/**
 * Apply the last known plan from the device. Called first thing at launch: the network steps before
 * initEntitlements() can take half a minute offline, during which a paying user would count as Free.
 */
export async function loadCachedEntitlements(): Promise<void> {
  if (loaded) return;
  try {
    const raw = await AsyncStorage.getItem(CACHE_KEY);
    if (raw && !loaded) {
      current = JSON.parse(raw) as Entitlements;
      loaded = true;
      notify();
    }
  } catch {
    /* no cache */
  }
}

/** Bootstrap: load the cache, then refresh; keep following RevenueCat updates. */
export async function initEntitlements(): Promise<void> {
  if (DEV_TOOLS_ENABLED) {
    const t = await getDevTierOverride();
    if (t) override = OVERRIDE_ENTITLEMENTS[t];
  }
  await loadCachedEntitlements();
  onCustomerInfoChange((e) => set(merge(e, current)));
  await refreshEntitlements();
}

/** Backwards-compatible accessor used by older call sites. */
export async function fetchEntitlements(): Promise<Entitlements> {
  return loaded ? current : refreshEntitlements();
}
