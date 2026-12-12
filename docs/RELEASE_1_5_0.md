# AI Recap 1.5.0 — release notes (engineering)

**Status:** ✅ **Approved and live on the App Store** (build **92**, submitted 2026-12-11 via the ASC API,
release type "after approval"). 1.4.1 was never submitted separately — everything from it shipped here.

What's New text: `docs/notes/release-1.5.0.md` (English + Latvian).

## What shipped

### Dates picker + calendar (designer v5 hand-off `AI-Recap-dates-picker-2026-12-08`)
- Found dates are **suggestions**; they reach a calendar only when the user adds them (or opt-in
  auto-add). `calendar_events` gained `status` (suggested/added/dismissed), `in_app`, `ios_event_id`,
  `confidence` (exact/vague), `source_text` — migration `0004_confused_wong.sql`; existing rows stay
  `added` + in-app. The Calendar tab lists only in-app added exact dates.
- Recap card: max 3 rows (+ quick-add / ✓), "Visi datumi · N", caption. **All dates sheet**: tick dates,
  "Kur pievienot" AI Recap / iOS kalendārs / Abi (remembered), vague dates need a day picked
  (`@react-native-community/datetimepicker`, new native dep).
- **iPhone calendar without Apple's editor** for several dates: expo-calendar's write-only API
  (`requestCalendarPermissions(true)` + `getDefaultCalendarSync().createEvent`), delayed by the 5 s
  Undo toast; duplicates blocked by `ios_event_id`. A single date from the Event sheet still uses
  Apple's editor.
- Calendar settings sheet (Calendar tab only): iPhone switch + access, auto-add, default reminder, kinds.
- Extraction rewrite (`features/calendar/extractCalendarEvents.ts`, `scanMerge.ts` + tests): only plans,
  vague instead of invented days, reference date/weekday/time zone, rescan keeps added/dismissed,
  ">3 untimed dates on one day → vague" safety net, BYOK fallback chain (schema → no schema → hosted).

### Recap settings + AI models
- **Kopsavilkumu iestatījumi** (round sliders button on a recap): default context, length
  (short/standard/detailed → prompt `recapLength`), recap language (default "as recorded"), section
  switches (also share/export, timestamps), and **AI models for this recording only**.
- **Settings → AI modeļi** = defaults for new recordings. One shared `features/settings/AiModelsCard`:
  - Free + Unlimited: summary Gemini · Claude · OpenAI · Mistral, transcription ElevenLabs · Gemini ·
    OpenAI · Microsoft. **Defaults: OpenAI + OpenAI (Whisper large-v3-turbo)** — user-tested best.
  - BYOK (own key): key row + Gemini · OpenAI · Cits… (full OpenRouter catalogue; summary lists only
    text models, transcription only models that hear audio).
- Per-recording overrides live in `RecapModels` (`summaryModel` / `transcriptionModel` for BYOK,
  `summaryChoice` / `transcriptionChoice` for hosted); regenerate, re-transcribe, the processing
  coordinator and the date scan honour them before the defaults.
- The own OpenRouter key counts **only on the BYOK plan** (`security/activeKey.ts`).
- **Re-transcribe + regenerate for every plan** (unlimited), via `SmartTranscriber`.
- Server (`supabase/functions/_shared/hosted.ts`): `anthropic` → `claude-haiku-5.5` (claude-3.5-haiku was
  retired on OpenRouter — the Claude choice had been failing), new `mistral` → `mistral-small-2603`,
  `openai` transcription → `whisper-large-v3-turbo`.

### Recording + processing reliability
- Recording start takes over the audio system (ladder of session claims) and never uses the Bluetooth
  hands-free mic (car start failure fixed).
- Finishing from the Dynamic Island / Lock Screen holds ~25 s of background time so the recording is
  saved and queued (it used to be lost, with a black screen on return); the recap opens when the app is
  active again.
- Processing progress = our own compact Live Activity, started the moment "Pabeigt" is tapped.
  The iOS 26 system continued-processing card is **disabled** (`SYSTEM_CONTINUED_PROCESSING = false`)
  because iOS pops it out big on start/text change/finish. Trade-off: ~30 s of background processing,
  unfinished work resumes on open.
- Live transcription every 1 min during recording; fair use 1000 transcription min / 24 h.

### Plans, feedback, i18n
- **Unlimited + BYOK recordings up to 300 minutes** (was 90). Free stays 15 min.
- **Settings → Atsauksmes: "Ziņot par problēmu" / "Ieteikt funkciju"** → Edge Function `feedback`
  (verify_jwt, 20/day/user) → table `public.feedback` (migration `0007_feedback.sql`, service role only;
  read in Supabase → Table Editor → feedback, `status` column for triage). Privacy policy §3.c.
- All **37 languages at 100 %** (110 + 19 strings translated; `scripts/i18n-check.mjs` 0 issues).
- Header back button reads Back / Atpakaļ; settings explanation text removed.

## Release tooling
- `tools/asc/` (ASC API, key from `PROJECTS/uzmini-cenu/.secrets`): `release.mjs` (create / notes /
  build / submit / status), `review.mjs` (reviewer notes), `swap-build.mjs` (cancel a review, attach a
  new build, resubmit). No browser login needed.
- Screenshots of real screens per plan: `apps/mobile/scripts/screens/capture.mjs` (web build + Playwright;
  `byokKey` option simulates a saved key).

## App Store Connect updates (done 2026-12-12, in Chrome)
- Unlimited subscription + BYOK lifetime descriptions → "300-min" (submitted for review together; they
  go live when Apple approves, ~48 h).
- App Privacy published: added **Crash Data** (not linked), **Email Address** and **Customer Support**
  (linked to identity, feedback form) — all "App Functionality", none used for tracking. Existing:
  Product Interaction, User ID, Audio Data, Purchase History.

## Known gaps
- No real 3–5 h recording tested end to end yet (one-pass summary must fit the 150 s Edge Function limit).
- Removing a date from the iPhone calendar may be impossible under write-only access (user is told to
  delete it in the Calendar app).
- Rewarded ads are off in production builds (`EXPO_PUBLIC_ADS_ENABLED` only in dev/preview/internal);
  AdMob app "Requires review" until real ad requests exist.
