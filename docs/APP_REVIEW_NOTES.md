# App Review preparation — AI Recap (iOS)

Working notes for the first App Store submission (0.0.x). Keep in sync with `docs/STATUS.md`.

## Review notes (paste into App Store Connect → App Review Information → Notes)

> AI Recap records meetings on the user's device, transcribes them and writes a structured recap.
> Audio, transcripts and recaps are stored only on the device (SQLite + app Documents); our backend
> (Supabase, EU) stores no user content — only an anonymous account id, purchase entitlements and
> anonymous usage counters (seconds, tokens).
>
> To test: tap "Start Recap", speak for 20–30 seconds in English or Latvian, tap Finish. The recap
> screen shows the transcript and (after a few seconds) the AI recap.
>
> AI processing options: (1) Free & Unlimited — transcription and recaps run through our server
> function with our provider key (OpenRouter → model vendor); (2) "Bring your own key" — the user's
> own OpenRouter API key, stored in the iOS keychain, calls go directly from the device to OpenRouter.
> The in-app purchases are: `lv.airecap.unlimited.monthly` (auto-renewable, monthly) and
> `lv.airecap.byok.lifetime` (non-consumable). Restore Purchases is on the paywall (Settings → Plan).
>
> Apple Watch app: remote control for the iPhone recorder; when the iPhone app is not in the
> foreground it records on the watch and transfers the audio to the phone. Live Activity shows the
> recording timer. Microphone and Speech Recognition permissions are requested on first recording.

Demo account: not needed (no sign-in).

## IAP review screenshots
Each product needs a screenshot of the purchase surface: the paywall (`Settings → Plan`) with both prices visible. Take on a real device once prices load (Paid Apps Agreement active). 1284×2778 or any supported size.

## App Privacy (nutrition labels) — proposed answers
- **Data collected:** Purchases (linked to an anonymous identifier, for entitlements) · Usage data / product interaction (anonymous seconds/tokens counters) · Identifiers (anonymous Supabase user id). No contact info, no location. (Audio data: see below.)
- **Audio / transcripts:** On **all plans** (Free included, as of 1.3.0), audio chunks and transcript text are sent off-device for transcription and recap generation — on Free and Unlimited to our server function, which forwards them to the AI provider (OpenRouter → model vendor); with BYOK directly to OpenRouter under the user's own key. They are processed in memory and **not stored** by us. Declare **Audio Data — used for App Functionality — not linked to identity — not used for tracking** in the privacy questionnaire. On-device Apple speech recognition is no longer used.
- **Tracking:** none. No ads, no cross-app tracking, no ATT prompt.

## Export compliance
`ITSAppUsesNonExemptEncryption = false` is set in the Info.plist (standard TLS only).

## Pre-submission checklist
- [x] Paid Apps Agreement active; banking + tax complete (2026-09-25)
- [ ] Both IAPs "Ready to Submit" with screenshots; attached to the version (review notes entered 2026-09-25; screenshots pending)
- [ ] Free caps verified in `FREE_CAPABILITIES` (15 min / 5 per week)
- [ ] App Privacy answers RE-REVIEW before resubmitting 1.3.0: audio is now sent off-device for transcription on all plans (was on-device for Free) — add/confirm the **Audio Data** disclosure
- [ ] Screenshots for 6.7" and 6.1" iPhones; Watch screenshots optional
- [x] Support URL https://mortukans.github.io/ai-recap/ · Privacy policy URL https://mortukans.github.io/ai-recap/privacy.html (placeholders for controller + email still to fill)
- [ ] Version notes (LV + EN)
