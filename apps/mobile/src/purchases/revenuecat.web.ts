/**
 * Web variant (screenshot build only — scripts/screens). There is no App Store on web, so the paywall
 * would only show its "purchases unavailable" fallback. Mirror the live store instead:
 *  - the offering holds the two real products at their App Store prices (docs/LAUNCH_CHECKLIST.md:
 *    Unlimited €19.99/month, BYOK lifetime €99.99), formatted as the Latvian App Store shows them;
 *  - entitlements come from the cached plan the capture script sets (airecap.entitlements), so the
 *    Free / Unlimited / BYOK variants stay as chosen. Nothing can be bought.
 * iOS/Android use react-native-purchases in revenuecat.ts.
 */
import { type Entitlements, NO_ENTITLEMENTS } from '@ai-recap/core';
import type { CustomerInfo, PurchasesOffering, PurchasesPackage } from 'react-native-purchases';

export const RC_ENTITLEMENT_UNLIMITED = 'unlimited';
export const RC_ENTITLEMENT_BYOK = 'byok';
export const PRODUCT_UNLIMITED_MONTHLY = 'lv.airecap.unlimited.monthly';
export const PRODUCT_BYOK_LIFETIME = 'lv.airecap.byok.lifetime';

function cachedPlan(): Entitlements {
  try {
    const raw = globalThis.localStorage?.getItem('airecap.entitlements');
    return raw ? (JSON.parse(raw) as Entitlements) : NO_ENTITLEMENTS;
  } catch {
    return NO_ENTITLEMENTS;
  }
}

export function isPurchasesConfigured(): boolean {
  return true;
}

export async function configurePurchases(_appUserId: string | null): Promise<void> {}

export function entitlementsFromCustomerInfo(info: CustomerInfo): Entitlements {
  const active = info.entitlements.active;
  return { unlimitedActive: RC_ENTITLEMENT_UNLIMITED in active, byokLifetime: RC_ENTITLEMENT_BYOK in active };
}

export async function getStoreEntitlements(): Promise<Entitlements> {
  return cachedPlan();
}

export async function getCurrentOffering(): Promise<PurchasesOffering | null> {
  const pkg = (identifier: string, productId: string, priceString: string) =>
    ({ identifier, product: { identifier: productId, priceString } }) as unknown as PurchasesPackage;
  return {
    identifier: 'default',
    availablePackages: [
      pkg('$rc_monthly', PRODUCT_UNLIMITED_MONTHLY, '19,99 €'),
      pkg('$rc_lifetime', PRODUCT_BYOK_LIFETIME, '99,99 €'),
    ],
  } as unknown as PurchasesOffering;
}

export async function purchase(_pkg: PurchasesPackage): Promise<Entitlements | null> {
  return null;
}

export async function restore(): Promise<Entitlements> {
  return cachedPlan();
}

export function onCustomerInfoChange(_listener: (e: Entitlements) => void): void {}
