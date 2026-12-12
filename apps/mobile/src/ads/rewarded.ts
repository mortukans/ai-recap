/**
 * Rewarded video ads (Google AdMob). A Free user who has used their weekly recaps can watch a rewarded
 * ad to earn ONE extra recap. Tolerant of a missing native module (Expo Go / before a dev build):
 * every function no-ops or resolves `failed` so the app never crashes.
 *
 * TEST ADS: falls back to AdMob's official test unit (`TestIds.REWARDED`) unless a real unit id is
 * provided via env (config.admobIosRewardedUnit), so TestFlight/dev builds always fill. Swap in the
 * real unit id for the public release.
 *
 * TRACKING: none. We request non-personalized (contextual) ads only, so there is no IDFA use and no
 * App Tracking Transparency prompt — nothing about the user is shared with the ad network.
 */
import { Platform } from 'react-native';

import { ensureSession, supabase } from '../api/supabase';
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

function rewardedUnitId(mod: any): string {
  const envUnit = Platform.OS === 'ios' ? config.admobIosRewardedUnit : config.admobAndroidRewardedUnit;
  return envUnit || mod.TestIds.REWARDED;
}

/** True when rewarded ads are enabled for this build (master switch on) AND the native SDK is linked. */
export function adsAvailable(): boolean {
  return config.adsEnabled && ads() !== null;
}

/** Initialize the SDK once. No tracking prompt — we only ever request non-personalized ads. Best-effort. */
export async function initAds(): Promise<void> {
  if (initialized) return;
  const mod = ads();
  if (!mod) return;
  initialized = true;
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
  // AdMob server-side verification: Google calls our `admob-ssv` function with this account id, and
  // `reward-grant` only grants a credit for a reward Google has signed for this account.
  let userId: string | undefined;
  try {
    await ensureSession();
    userId = (await supabase.auth.getSession()).data.session?.user.id;
  } catch {
    userId = undefined;
  }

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
      const rewarded = RewardedAd.createForAdRequest(rewardedUnitId(mod), {
        requestNonPersonalizedAdsOnly: true,
        ...(userId ? { serverSideVerificationOptions: { userId } } : {}),
      });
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
