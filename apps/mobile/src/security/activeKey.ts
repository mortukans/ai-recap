/**
 * The OpenRouter key counts ONLY on the BYOK plan. A key left on the device from an earlier BYOK test (or a
 * lapsed purchase) must not switch a Free / Unlimited user to the own-key route or show the key UI.
 */
import { getEntitlements } from '../purchases/entitlements';
import { getOpenRouterKey } from './byok-store';

export async function getActiveOpenRouterKey(): Promise<string | null> {
  if (!getEntitlements().byokLifetime) return null;
  return getOpenRouterKey();
}
