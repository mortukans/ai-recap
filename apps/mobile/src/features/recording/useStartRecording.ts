/**
 * Shared "start a recording" gate (Free weekly quota → server slot → /recording). Used by the floating
 * tab bar's record button and anything else that starts a recap.
 *
 * When a Free user is out of weekly recaps, we offer a rewarded ad: watch it → earn one bonus recap
 * (server-granted) → the next server quota check spends the bonus and lets the recording through. The
 * tab bar renders `<WatchAdSheet>` driven by the returned `limit` object; if the ad SDK isn't present
 * (Expo Go / older build) we fall back to the plain upgrade alert.
 */
import { startOfWeek, weeklyQuotaState } from '@ai-recap/core';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert } from 'react-native';

import { adsAvailable } from '../../ads/rewarded';
import { recapsRepo } from '../../db';
import { processingCoordinator } from '../../processing/coordinator';
import { getAdUnlock, setAdUnlock } from '../../lib/prefs';
import { consumeQuota } from '../../purchases/quota';
import { useCapabilities } from '../../purchases/useCapabilities';

export function useStartRecording() {
  const { t } = useTranslation();
  const router = useRouter();
  const caps = useCapabilities();
  const [startedThisWeek, setStartedThisWeek] = useState(0);
  const [adUnlock, setAdUnlockState] = useState(false); // an ad-earned recording not used yet
  const [limitVisible, setLimitVisible] = useState(false);

  const refresh = useCallback(async () => {
    setAdUnlockState(await getAdUnlock());
    try {
      setStartedThisWeek(await recapsRepo.countNonFailedSince(startOfWeek(Date.now())));
    } catch {
      setStartedThisWeek(0);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- async refresh on mount + on coordinator change; state is set after the async read
    void refresh();
    return processingCoordinator.onChange(() => void refresh());
  }, [refresh]);

  const quota = weeklyQuotaState(startedThisWeek, caps.maxRecapsPerWeek);

  const showLimit = useCallback(() => {
    // Ad SDK present → the rich "watch an ad for a free recap" sheet; otherwise the plain alert.
    if (adsAvailable()) {
      setLimitVisible(true);
      return;
    }
    Alert.alert(t('free.limitTitle'), t('free.limitMsg', { max: caps.maxRecapsPerWeek ?? 0 }), [
      { text: t('home.cancel'), style: 'cancel' },
      { text: t('free.upgrade'), onPress: () => router.push('/paywall') },
    ]);
  }, [t, caps.maxRecapsPerWeek, router]);

  const start = useCallback(() => {
    // The gate is the count of non-failed recaps this week (cancels are deleted, failures excluded, a
    // regenerate adds no row) — so only recordings that actually produce a recap spend a slot. No slot is
    // consumed on tap; the count updates when the recap row lands (coordinator change → refresh).
    if (!quota.canStart && !adUnlock) {
      showLimit();
      return;
    }
    router.push('/recording');
  }, [quota.canStart, adUnlock, router, showLimit]);

  // After a rewarded ad grants a bonus credit: ask the server to spend it (quota check now passes) and
  // proceed. Returns whether the recording was allowed through.
  const unlockViaAd = useCallback(async (): Promise<boolean> => {
    const decision = await consumeQuota(caps.maxRecapsPerWeek);
    if (decision.startedThisWeek !== null) setStartedThisWeek(decision.startedThisWeek);
    if (decision.allowed) {
      await setAdUnlock(true);
      setAdUnlockState(true);
      setLimitVisible(false);
      router.push('/recording');
      return true;
    }
    return false;
  }, [caps.maxRecapsPerWeek, router]);

  const seePlans = useCallback(() => {
    setLimitVisible(false);
    router.push('/paywall');
  }, [router]);

  return {
    start,
    quota,
    refresh,
    limit: {
      visible: limitVisible,
      close: () => setLimitVisible(false),
      unlock: unlockViaAd,
      seePlans,
    },
  };
}
