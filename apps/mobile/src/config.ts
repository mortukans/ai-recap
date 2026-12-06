/**
 * Runtime configuration surfaced from app.config.ts `extra` (populated from environment at build
 * time). No secrets belong here beyond the public Supabase anon key (which is RLS-safe by design).
 */
import Constants from 'expo-constants';

interface Extra {
  supabaseUrl?: string;
  supabaseAnonKey?: string;
  revenueCatIosKey?: string;
  revenueCatAndroidKey?: string;
  devTools?: boolean;
  adsEnabled?: boolean;
  admobIosRewardedUnit?: string;
  admobAndroidRewardedUnit?: string;
}

const extra = (Constants.expoConfig?.extra ?? {}) as Extra;

export const config = {
  supabaseUrl: extra.supabaseUrl ?? '',
  supabaseAnonKey: extra.supabaseAnonKey ?? '',
  revenueCatIosKey: extra.revenueCatIosKey ?? '',
  revenueCatAndroidKey: extra.revenueCatAndroidKey ?? '',
  devTools: extra.devTools === true,
  // Rewarded ads are OFF in the public build (no real AdMob account yet). Enabled only in dev/preview/
  // internal profiles so the ad flow stays testable; a Free user who hits the cap gets the normal
  // upgrade prompt when this is false, and the AdMob SDK is never initialized.
  adsEnabled: extra.adsEnabled === true,
  admobIosRewardedUnit: extra.admobIosRewardedUnit ?? '',
  admobAndroidRewardedUnit: extra.admobAndroidRewardedUnit ?? '',
} as const;

export function isBackendConfigured(): boolean {
  return config.supabaseUrl.length > 0 && config.supabaseAnonKey.length > 0;
}
