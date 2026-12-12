import type { ExpoConfig } from 'expo/config';

// AdMob App IDs. Default to Google's public TEST App IDs so TestFlight/dev builds show test ads
// without a real AdMob account; the production App IDs are injected via EAS env for the public release.
const ADMOB_IOS_APP_ID = process.env.EXPO_PUBLIC_ADMOB_IOS_APP_ID || 'ca-app-pub-3940256099942544~1458002511';
const ADMOB_ANDROID_APP_ID = process.env.EXPO_PUBLIC_ADMOB_ANDROID_APP_ID || 'ca-app-pub-3940256099942544~3347511713';

/**
 * Dynamic Expo config. Identity + native capabilities the app needs:
 *  - iOS `UIBackgroundModes: audio` for locked/background recording (§7.2)
 *  - microphone (+ speech) usage strings
 *  - Android foreground-service-microphone + notifications permissions (§7.3)
 *  - `extra` is populated from environment at build time (no secrets beyond the RLS-safe anon key).
 */
const config: ExpoConfig = {
  name: 'AI Recap',
  slug: 'ai-recap',
  version: '1.5.1',
  orientation: 'portrait',
  icon: './assets/images/icon.png',
  scheme: 'airecap',
  userInterfaceStyle: 'automatic',
  ios: {
    bundleIdentifier: 'lv.airecap.app',
    // Required by @bacons/apple-targets to sign the Apple Watch target (Individual team).
    appleTeamId: 'QTWDCAAT9P',
    supportsTablet: false,
    icon: './assets/expo.icon',
    infoPlist: {
      UIBackgroundModes: ['audio'],
      // iOS 26 continued processing (transcription + recap keep running after leaving the app): each
      // request uses `lv.airecap.app.continued.<UUID>` — see modules/recorder/ios/ContinuedProcessing.swift.
      BGTaskSchedulerPermittedIdentifiers: ['lv.airecap.app.continued.*'],
      NSMicrophoneUsageDescription:
        'AI Recap records your meetings and conversations so you can transcribe and recap them.',
      NSSpeechRecognitionUsageDescription:
        'AI Recap can transcribe recordings on-device when supported.',
      ITSAppUsesNonExemptEncryption: false,
      // Not used by AI Recap; required by App Store processing because a bundled library (Expo UI /
      // image components) references the Photos API. (ITMS-90683)
      NSPhotoLibraryUsageDescription:
        'AI Recap does not access your photos. This permission is only referenced by a shared UI component.',
      NSPhotoLibraryAddUsageDescription:
        'AI Recap does not save to your photo library. This permission is only referenced by a shared UI component.',
    },
  },
  android: {
    package: 'lv.airecap.app',
    predictiveBackGestureEnabled: false,
    adaptiveIcon: {
      backgroundColor: '#15171B',
      foregroundImage: './assets/images/android-icon-foreground.png',
      backgroundImage: './assets/images/android-icon-background.png',
      monochromeImage: './assets/images/android-icon-monochrome.png',
    },
    permissions: [
      'android.permission.RECORD_AUDIO',
      'android.permission.FOREGROUND_SERVICE',
      'android.permission.FOREGROUND_SERVICE_MICROPHONE',
      'android.permission.POST_NOTIFICATIONS',
    ],
  },
  web: {
    // The screenshot build (scripts/screens) is a client-only SPA: static pre-rendering would run the
    // app in Node, where browser-only storage (Supabase session, AsyncStorage) doesn't exist.
    output: process.env.EXPO_PUBLIC_SCREENSHOT_MODE === '1' ? 'single' : 'static',
    favicon: './assets/images/favicon.png',
  },
  plugins: [
    'expo-router',
    'expo-secure-store',
    'expo-localization',
    'expo-audio',
    // Add recap dates to the device calendar via Apple's native event editor (EventKitUI). Write-only
    // access (iOS 17+) — AI Recap never reads the user's calendar; it only opens the "New Event" sheet.
    [
      'expo-calendar',
      {
        calendarPermission: 'AI Recap opens the calendar editor so you can add a date from a recap.',
        writeOnlyCalendarPermission: 'AI Recap adds a date from a recap to your calendar when you choose to.',
        writeOnlyAccess: true,
        // AI Recap never uses Reminders; the string is required only because the calendar framework
        // references the Reminders API (same situation as the Photos string above, ITMS-90683).
        remindersPermission:
          'AI Recap does not use reminders. This permission is only referenced by the calendar component.',
      },
    ],
    // Live Activity for in-progress recordings (Lock Screen + Dynamic Island), M6-1. No home-screen
    // widgets yet; the plugin still generates the WidgetKit extension target + NSSupportsLiveActivities.
    ['expo-widgets', { widgets: [] }],
    // Apple Watch remote-control app (targets/watch) — start/pause/finish + mirrored timer.
    '@bacons/apple-targets',
    [
      'expo-splash-screen',
      {
        backgroundColor: '#F4F5F7',
        image: './assets/images/splash-icon.png',
        imageWidth: 120,
        dark: { backgroundColor: '#15171B', image: './assets/images/splash-icon.png' },
      },
    ],
    // Rewarded video ads: a Free user who hit the weekly cap can watch an ad to earn one extra recap.
    // v17 reads the App IDs from plugin props and writes GADApplicationIdentifier into Info.plist
    // (the native SDK crashes on iOS without it). We only ever request non-personalized (contextual)
    // ads, so there is NO App Tracking Transparency prompt and no IDFA use (no NSUserTrackingUsageDescription).
    ['react-native-google-mobile-ads', { iosAppId: ADMOB_IOS_APP_ID, androidAppId: ADMOB_ANDROID_APP_ID }],
  ],
  experiments: {
    typedRoutes: true,
    reactCompiler: true,
  },
  extra: {
    supabaseUrl: process.env.EXPO_PUBLIC_SUPABASE_URL ?? '',
    supabaseAnonKey: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '',
    revenueCatIosKey: process.env.EXPO_PUBLIC_REVENUECAT_IOS_KEY ?? '',
    revenueCatAndroidKey: process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_KEY ?? '',
    // Developer tools (tier override, etc.). Set to '1' ONLY in internal/preview EAS profiles; the
    // `production` profile never sets it, so the public App Store binary has dev tools off.
    devTools: process.env.EXPO_PUBLIC_DEV_TOOLS === '1',
    // Rewarded-ads master switch. OFF in the public build (no real AdMob account yet) → Free users who hit
    // the cap get the normal upgrade prompt and the AdMob SDK is never initialized. Set to '1' in the
    // dev/preview/internal EAS profiles so the ad flow stays testable before ads go live in a later release.
    adsEnabled: process.env.EXPO_PUBLIC_ADS_ENABLED === '1',
    // Rewarded-ad unit ids. Empty → the ad service falls back to AdMob's TestIds.REWARDED (test ads).
    // Set the real unit ids via EAS env for the public release.
    admobIosRewardedUnit: process.env.EXPO_PUBLIC_ADMOB_IOS_REWARDED ?? '',
    admobAndroidRewardedUnit: process.env.EXPO_PUBLIC_ADMOB_ANDROID_REWARDED ?? '',
    // EAS project link (public UUID, set by `eas init`).
    eas: {
      projectId: '77676bfa-f0e5-43f7-8f61-a1c7696ccefb',
    },
  },
  owner: 'martinmort',
};

export default config;
