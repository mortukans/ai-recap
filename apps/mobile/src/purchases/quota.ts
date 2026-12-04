/**
 * Free-plan weekly quota (MVP task M5-3). The local count is the UX; when the backend is configured the
 * server also consumes a slot (anti-tamper). A network failure never blocks recording — the local
 * count still applies.
 */
import { isBackendConfigured } from '../config';
import { ensureSession, supabase } from '../api/supabase';

export interface QuotaDecision {
  allowed: boolean;
  startedThisWeek: number | null;
}

export async function consumeQuota(maxPerWeek: number | null): Promise<QuotaDecision> {
  if (!isBackendConfigured()) return { allowed: true, startedThisWeek: null };
  try {
    await ensureSession();
    const { data, error } = await supabase.functions.invoke<{ allowed: boolean; startedThisWeek?: number; startedToday?: number }>(
      'quota-consume',
      { body: { maxPerWeek } },
    );
    if (error || !data) return { allowed: true, startedThisWeek: null };
    return { allowed: data.allowed, startedThisWeek: data.startedThisWeek ?? data.startedToday ?? null };
  } catch {
    return { allowed: true, startedThisWeek: null };
  }
}
