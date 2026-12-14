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
 * App Tracking Transparency prompt. In the EEA/UK/CH, Google's consent form (UMP) is shown once before
 * the first ad, and Settings offers "Ad privacy choices" to change it.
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

/**
 * EU/UK/CH consent (Google UMP, the AdMob "Privacy & messaging" GDPR message). Shows Google's consent
 * form only where it is required (EEA, UK, Switzerland) and only until the user has answered; elsewhere
 * it resolves immediately. Returns whether ads may be requested. Best-effort: on any error we still try
 * to request (Google then serves limited, non-personalized ads).
 */
async function gatherConsent(mod: any): Promise<boolean> {
  try {
    const info = await mod.AdsConsent.gatherConsent();
    return info?.canRequestAds !== false;
  } catch (e) {
    reportHandledError(e, 'ads/consent');
    try {
      const info = await mod.AdsConsent.getConsentInfo();
      return info?.canRequestAds !== false;
    } catch {
      return true;
    }
  }
}

/** Initialize the SDK once, after consent. No tracking prompt — non-personalized ads only. Best-effort. */
export async function initAds(): Promise<boolean> {
  const mod = ads();
  if (!mod) return false;
  const canRequest = await gatherConsent(mod);
  if (!canRequest) return false;
  if (initialized) return true;
  initialized = true;
  try {
    await mod.default().initialize();
  } catch (e) {
    reportHandledError(e, 'ads/init');
  }
  return true;
}

/** Whether Google requires a "privacy choices" entry point in the app (EEA/UK/CH users who saw the form). */
export async function adPrivacyOptionsRequired(): Promise<boolean> {
  if (!adsAvailable()) return false;
  const mod = ads();
  try {
    const info = await mod.AdsConsent.getConsentInfo();
    return info?.privacyOptionsRequirementStatus === 'REQUIRED';
  } catch {
    return false;
  }
}

/** Re-open Google's consent form so the user can change their ad privacy choices. Never throws. */
export async function showAdPrivacyOptions(): Promise<void> {
  const mod = ads();
  if (!mod) return;
  try {
    await mod.AdsConsent.showPrivacyOptionsForm();
  } catch (e) {
    reportHandledError(e, 'ads/privacyOptions');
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
  // EU consent first (Google's form, only where required). If the user declined so that no ad may be
  // requested at all, report a load failure — the sheet shows its normal "couldn't load an ad" text.
  if (!(await initAds())) return { earned: false, failed: true };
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
