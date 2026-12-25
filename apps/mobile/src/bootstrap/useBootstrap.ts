import { builtInContexts } from '@ai-recap/prompts';
import { useEffect, useState } from 'react';
import { installAnalytics, track } from '../analytics/track';
import { ensureSession, supabase } from '../api/supabase';
import { contextsRepo, initDatabase } from '../db';
import { seedDemoData } from '../dev/demoSeed';
import { scanAllRecapsForDates } from '../features/calendar/scanAllRecaps';
import { sweepDeletedRecaps } from '../features/recap/deleteRecap';
import { importPendingWatchRecordings } from '../features/recording/importWatchRecording';
import { endStaleRecordingActivities } from '../features/recording/liveActivity';
import { applyAudioRetention } from '../features/storage/audioStorage';
import { syncUsage } from '../features/usage/syncUsage';
import { processingCoordinator } from '../processing/coordinator';
import { initEntitlements, loadCachedEntitlements } from '../purchases/entitlements';
import { configurePurchases } from '../purchases/revenuecat';

/**
 * App bootstrap: open the encrypted DB, seed built-in preset contexts, and (best-effort) establish a
 * backend session. Never blocks the UI on the backend. If native modules are unavailable (e.g. before
 * a development build), we surface the error but still let the shell render.
 */
export function useBootstrap() {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    let cancelled = false;
    // Safety net: whatever happens below, show the UI within 4 s (errors surface in-app, not on the splash).
    const failSafe = setTimeout(() => {
      if (!cancelled) setReady(true);
    }, 4000);
    installAnalytics(); // flush funnel events on background
    track('app_open');
    void loadCachedEntitlements();
    (async () => {
      try {
        await initDatabase();
        await contextsRepo.ensureBuiltInContexts(builtInContexts(Date.now()));
        await seedDemoData(); // screenshot web build only (demoSeed.web.ts); a no-op on iOS/Android
        processingCoordinator.start();
        // Repairs interrupted recaps then resumes processing in the background. Never awaited: the
        // queue can hold minutes of transcription/AI work and must not hold the splash screen.
        void processingCoordinator.recover().catch(() => undefined);
        // A recording cut short by a kill leaves its Lock Screen timer running, as if it still recorded.
        void endStaleRecordingActivities();
        void sweepDeletedRecaps().catch(() => undefined);
        // Audio retention (Settings → Storage) is enforced on launch; never blocks the UI on failure.
        void applyAudioRetention().catch(() => undefined);
        // Recordings made on the Apple Watch while the app was closed are registered now.
        void importPendingWatchRecordings();
        // Beta calendar backfill: scan past recaps for dates and populate the in-app calendar.
        // Idempotent, sequential, capped per launch; no-op without an LLM route. Never awaited.
        void scanAllRecapsForDates().catch(() => undefined);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e : new Error(String(e)));
      } finally {
        // Service plane: anonymous session → RevenueCat (app user id = Supabase uid) → entitlements.
        void (async () => {
          await ensureSession().catch(() => undefined);
          const uid = (await supabase.auth.getSession().catch(() => null))?.data.session?.user.id ?? null;
          await configurePurchases(uid);
          await initEntitlements();
          void syncUsage(); // M5-5: mirror local usage records to the backend
        })();
        if (!cancelled) setReady(true);
      }
    })();
    return () => {
      cancelled = true;
      clearTimeout(failSafe);
    };
  }, []);

  return { ready, error };
}
