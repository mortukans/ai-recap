# Automated app screenshots (web build + Playwright)

Real app UI, captured without a Mac, simulator or device: the Expo **web** build of the app is driven
by your installed Google Chrome at iPhone 16 Pro size (402×874 pt @3x → **1206×2622 px**), with
fictional demo data. Used for the designer package and reusable for App Store screenshots.

```powershell
node apps/mobile/scripts/screens/serve-web.mjs          # 1. web build in screenshot mode on :8095
node apps/mobile/scripts/screens/capture.mjs <outDir>   # 2. all shots (≈10 min); add a name filter as 3rd arg
```

## How it works

| Piece | What it does |
|---|---|
| `serve-web.mjs` | Starts `expo start --web --no-dev --minify` with `EXPO_PUBLIC_SCREENSHOT_MODE=1`, blank Supabase/RevenueCat env (never touches production), copies sql.js into `public/`. Production mode keeps internal-only UI (Settings → Developer) out of the shots. |
| `src/db/client.web.ts` | Web-only database: in-memory SQLite (sql.js) running the **same** Drizzle migrations, so every screen runs unchanged. iOS/Android keep the encrypted op-sqlite DB (`client.ts`). |
| `src/dev/demoSeed.web.ts` | Fictional Latvian demo data (6 recordings, transcripts with named speakers, recaps incl. a 2nd version, calendar dates, Ask-AI chat, a custom context). `demoSeed.ts` is the native no-op. |
| `modules/recorder/src/demoRecorder.web.ts` | Fake live recording (timer from 12:34 + speech-like levels) when the native recorder is missing **and** screenshot mode is on. |
| `src/features/recap/audioUri.web.ts` | Placeholder audio URLs (no file system on web). |
| `metro.config.js` → `WEB_STUBS` | Web-only stubs for native SDKs without a web build (Lottie web player, Google Mobile Ads). Never applied to native bundles. |
| `app.config.ts` → `web.output` | `single` (client-only SPA) in screenshot mode. |
| `capture.mjs` | Fresh browser context per shot (fresh seeded DB), Latvian locale, Riga time zone, light/dark, plan via the cached-entitlements key. Chrome's `Emulation.setSafeAreaInsetsOverride` gives the app real iPhone insets (62/34 pt); an iOS status bar + Dynamic Island + home indicator are drawn into them. Starts on Home and taps through like a user (deep links would race the DB init). |

## Limits (take these on a device if needed)

- iOS system UI: alerts and action sheets (React Native Web renders none), share sheet, Apple Calendar
  editor, App Store rating prompt, permission prompts.
- Lock Screen Live Activity / Dynamic Island, Apple Watch app.
- Lottie animations render empty (static captures don't need them; the files are in the design handoff).
- Live processing states ("Transkribē… 42%") — there is no backend in screenshot mode.
- Fonts, colours, layout and copy are the real app's; tiny differences vs iOS rendering are possible
  (text antialiasing, native switches, shadows).
