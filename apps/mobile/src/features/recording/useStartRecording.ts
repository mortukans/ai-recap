/**
 * Shared "start a recording" gate (Free weekly quota → server slot → /recording). Used by the floating
 * tab bar's record button and anything else that starts a recap.
 */
import { startOfWeek, weeklyQuotaState } from '@ai-recap/core';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert } from 'react-native';

import { recapsRepo } from '../../db';
import { processingCoordinator } from '../../processing/coordinator';
import { consumeQuota } from '../../purchases/quota';
import { useCapabilities } from '../../purchases/useCapabilities';

export function useStartRecording() {
  const { t } = useTranslation();
  const router = useRouter();
  const caps = useCapabilities();
  const [startedThisWeek, setStartedThisWeek] = useState(0);

  const refresh = useCallback(async () => {
    try {
      setStartedThisWeek(await recapsRepo.countStartedSince(startOfWeek(Date.now())));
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
    Alert.alert(t('free.limitTitle'), t('free.limitMsg', { max: caps.maxRecapsPerWeek ?? 0 }), [
      { text: t('home.cancel'), style: 'cancel' },
      { text: t('free.upgrade'), onPress: () => router.push('/paywall') },
    ]);
  }, [t, caps.maxRecapsPerWeek, router]);

  const start = useCallback(async () => {
    if (!quota.canStart) {
      showLimit();
      return;
    }
    // Server-side slot (anti-tamper) when the backend is configured; the local count is the UX.
    const decision = await consumeQuota(caps.maxRecapsPerWeek);
    if (!decision.allowed) {
      if (decision.startedThisWeek !== null) setStartedThisWeek(decision.startedThisWeek);
      showLimit();
      return;
    }
    router.push('/recording');
  }, [quota.canStart, caps.maxRecapsPerWeek, router, showLimit]);

  return { start, quota, refresh };
}
