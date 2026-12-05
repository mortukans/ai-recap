/**
 * Bonus recap credits earned from rewarded ads. The client asks the backend to grant one credit after
 * a completed ad view; the server (`reward-grant` → `grant_bonus_credit`) caps grants per day. The
 * credit is then spent by the next `consume_weekly_quota` call once the weekly allowance is exhausted.
 */
import { ensureSession, supabase } from '../api/supabase';
import { isBackendConfigured } from '../config';

/** Grant one bonus recap credit. Returns true on success (a credit was added). */
export async function grantBonusCredit(): Promise<boolean> {
  if (!isBackendConfigured()) return true; // dev without a backend: let it through
  try {
    await ensureSession();
    const { data, error } = await supabase.functions.invoke<{ credits: number; capped?: boolean }>('reward-grant', {
      body: {},
    });
    if (error || !data) return false;
    return typeof data.credits === 'number' && data.credits >= 0;
  } catch {
    return false;
  }
}
