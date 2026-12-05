/**
 * Rewarded video ads (Google AdMob). A Free user who has used their weekly recaps can watch a rewarded
 * ad to earn ONE extra recap. Tolerant of a missing native module (Expo Go / before a dev build):
 * every function no-ops or resolves `failed` so the app never crashes.
 *
 * TEST ADS: falls back to AdMob's official test unit (`TestIds.REWARDED`) unless a real unit id is
 * provided via env (config.admobIosRewardedUnit), so TestFlight/dev builds always fill. Swap in the
 * real unit id for the public release.
 *
 * TRACKING: personalized ads — we request App Tracking Transparency the first time, with context
 * (the user tapped "watch an ad"). If denied, AdMob automatically serves non-personalized ads.
 */
import { Platform } from 'react-native';

import { config } from '../config';
import { reportHandledError } from '../lib/crash';

// The ad SDK is lazily required (to tolerate its absence in Expo Go / older builds), so its surface is
// untyped here; `any` is deliberate.

let initialized = false;

function ads(): any | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('react-native-google-mobile-ads');
  } catch {
    return null;
  }
}

function att(): any | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('expo-tracking-transparency');
  } catch {
    return null;
  }
}

function rewardedUnitId(mod: any): string {
  const envUnit = Platform.OS === 'ios' ? config.admobIosRewardedUnit : config.admobAndroidRewardedUnit;
  return envUnit || mod.TestIds.REWARDED;
}

/** True when the ad SDK is present in this build (native module linked). */
export function adsAvailable(): boolean {
  return ads() !== null;
}

/** Initialize the SDK once, requesting ATT first (for personalized ads). Best-effort. */
export async function initAds(): Promise<void> {
  if (initialized) return;
  const mod = ads();
  if (!mod) return;
  initialized = true;
  try {
    const tt = att();
    if (tt) {
      const { status } = await tt.getTrackingPermissionsAsync();
      if (status === 'undetermined') await tt.requestTrackingPermissionsAsync();
    }
  } catch {
    /* ATT unavailable → non-personalized fallback, still fine */
  }
  try {
    await mod.default().initialize();
  } catch (e) {
    reportHandledError(e, 'ads/init');
  }
}

export interface RewardOutcome {
  /** The user watched the ad to the reward point. */
  earned: boolean;
  /** The ad failed to load/show (vs. the user closing it early). */
  failed: boolean;
}

/** Load and show one rewarded ad. Resolves when it closes (or fails). Never throws. */
export async function showRewardedAd(): Promise<RewardOutcome> {
  const mod = ads();
  if (!mod) return { earned: false, failed: true };
  await initAds();

  const { RewardedAd, RewardedAdEventType, AdEventType } = mod;
  return new Promise<RewardOutcome>((resolve) => {
    let earned = false;
    let settled = false;
    const unsubs: (() => void)[] = [];
    const finish = (o: RewardOutcome) => {
      if (settled) return;
      settled = true;
      for (const u of unsubs) {
        try {
          u();
        } catch {
          /* ignore */
        }
      }
      resolve(o);
    };
    try {
      const rewarded = RewardedAd.createForAdRequest(rewardedUnitId(mod), { requestNonPersonalizedAdsOnly: false });
      unsubs.push(
        rewarded.addAdEventListener(RewardedAdEventType.LOADED, () => {
          try {
            rewarded.show();
          } catch {
            finish({ earned: false, failed: true });
          }
        }),
      );
      unsubs.push(rewarded.addAdEventListener(RewardedAdEventType.EARNED_REWARD, () => {
        earned = true;
      }));
      unsubs.push(rewarded.addAdEventListener(AdEventType.CLOSED, () => finish({ earned, failed: false })));
      unsubs.push(rewarded.addAdEventListener(AdEventType.ERROR, () => finish({ earned: false, failed: true })));
      rewarded.load();
    } catch (e) {
      reportHandledError(e, 'ads/show');
      finish({ earned: false, failed: true });
    }
  });
}
