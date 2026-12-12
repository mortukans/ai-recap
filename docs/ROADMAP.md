# AI Recap — roadmap (post-launch)

Live: **1.0.1** on the App Store. In review: **1.0.2** (fixed English screenshots + genericized
description + the audit fixes + OpenAI-path removal). Audit backlog: `docs/AUDIT_2026-10.md`.

## Track A — 1.0.3 "quality + growth" ✅ built
1. ✅ **App Store ratings prompt** — `expo-store-review`, requested once after the 2nd successful recap
   (never on failure/first run); iOS throttles further. Tested.
2. ✅ **Transcript virtualization** — the transcript is now a `FlatList` (recycled rows, no per-row
   entrance animation) instead of a ScrollView that mounted every segment. Tap-to-seek + highlight
   preserved; compare mode kept in the list header. **Verify on TestFlight** (long transcript scroll).
3. ✅ **Lint → green + dead-code cleanup** — hoisted the mid-render components, renamed the `useVersion`
   that tripped the hooks rule, fixed/annotated the load effects, deleted the dead Expo-template
   cluster + duplicate `useTheme`. CI lint is now **blocking**.

Shipped to TestFlight as **1.0.3**; verify on device, then submit.

## Live Rewind (beta) — 1.0.4 ✅ built (TestFlight)
A rolling ~60 s audio buffer you can save retroactively: tap "Start listening" (mic on, buffering only
the last minute), and "Save last 60 seconds" promotes that minute into a normal recap (transcript +
recap) — for when someone says something you wanted and you weren't recording. Built entirely on the
existing native recorder (continuous AAC chunks + background audio) with **no native changes**: records
into a throwaway buffer, prunes chunks older than the window, and on capture promotes the survivors into
a recap with re-based timestamps (`features/rewind/liveRewind.ts`, `app/live-rewind.tsx`, Home entry).
**Honest constraint:** the mic must be on while listening (there's no retroactive capture of audio that
was never buffered). Next, based on testing: a Dynamic Island / persistent indicator while listening,
and a "rewind, then keep recording" flow.

## 1.4.1 — reliable long recordings ✅ shipped (inside 1.5.0)
Triggered by a 15-min Free recording that failed with "Edge Function returned a non-2xx status code":
one fragment out of 15 failed (a 502 from the provider, then a 546 when a provider call hung past
Supabase's 150 s limit) and the hosted path had no retry, no resume and no progress, so one fragment
lost the whole recap. Fixed:
- Hosted transcription: per-fragment progress (the 8-min stall watchdog only fires on *no* progress,
  so 15-min Free and 90-min Unlimited recordings finish however long they take), resume after a failure
  or relaunch, 3 retries per fragment then skip-with-note, 3 fragments in parallel, cancellable, empty
  auto-stop slivers never sent, and the real server reason shown instead of "non-2xx".
- Server: 110 s deadline on provider calls (clean retryable 504 instead of a 546), failure reasons logged.
- **Live transcription while recording** — every 1 min of audio (each fragment as soon as it closes;
  user's call: best result, and it costs no extra tokens since each fragment is transcribed once) the
  finished fragments are transcribed in the background; after Finish only the last minute is left. No
  audio is ever at risk (fragments are on disk every minute regardless); this makes recaps ready almost
  immediately and keeps transcribed minutes if a session is interrupted.
- Fair use raised to **1000 transcription minutes / 24 h** (was 600).
- **Processing keeps going after leaving the app (iOS 26+)** — a system continued-processing task with
  its own progress card; only a force-quit stops it, and the queue resumes on the next launch.
- **Default transcription: ElevenLabs Scribe v2** (user-tested, very good) with speaker labels; Gemini /
  Whisper / MAI-Transcribe stay selectable for Free users.
- Also in 1.4.1: recording "busy" fix (non-exclusive audio session), quota counts only non-failed
  recaps, Microsoft MAI-Transcribe option.

### Next for long recordings
- **Settings: live-transcription interval** — let the user pick 1 / 3 / 5 / 10 / 30 min (or off). The pref
  and setter already exist (`get/setLiveTranscriptionMinutes`, default 1); only the Settings row is missing.
- **Section-by-section summaries** for recordings beyond ~2–3 h (summarize each 30–45 min, then merge)
  — needed before raising caps: one-pass summaries of 6 h overflow gpt-4o-mini's 128k context.
- **Higher recording caps** (3 h / 6 h for Unlimited) once the above is in; revisit fair use then.
- Same parallel/backoff treatment for the BYOK transcribers (they already resume + report progress).
- **Context vocabulary → Scribe `keyterms`** — pass the context's names/acronyms to the transcription
  model (Scribe v2 supports `keyterms`, up to 1000) for better spelling of names and product terms.
- **Finishing from the Lock Screen**: the iOS continued-processing task can only start from the app in
  the foreground, so a recording finished from the Lock Screen still pauses after ~30 s (live
  transcription has done most of it by then); it resumes when the app is opened.

## 1.5.0 — dates picker + recap settings (designer v5) ✅ LIVE on the App Store (build 92) — details: `docs/RELEASE_1_5_0.md`
From the designer's v5 hand-off (`AI-Recap-dates-picker-2026-12-08`: DATES-PICKER-PLAN.md + BUTTONS.md):
- **Found dates are suggestions** (`calendar_events.status` suggested/added/dismissed, `in_app`,
  `ios_event_id`, `confidence` exact/vague, `source_text`; migration 0004 keeps every existing date
  `added` + in-app). The Calendar tab lists only in-app added dates.
- **Recap "Svarīgi datumi"**: max 3 rows with + quick-add / ✓, "Visi datumi · N" footer, caption.
- **All dates sheet**: tick dates, "Kur pievienot" AI Recap / iOS kalendārs / Abi (remembered), one
  button; vague dates ("Bez precīza datuma") need a day picked (inline date picker).
- **iPhone calendar without the editor** for several dates (expo-calendar write-only API, default
  calendar); the write waits for the 5 s Undo toast; duplicates blocked via `ios_event_id`. A single
  date from the Event sheet still uses Apple's editor.
- **Event sheet**: "Kur pievienot", "✓ Kalendārā" (remove from AI Recap / iOS), "Noraidīt datumu".
- **Calendar settings** (sliders button in the Calendar tab only): iPhone switch + access state,
  auto-add Nē / AI Recap / Abi (exact upcoming dates only), default reminder, which kinds to scan.
- **Recap settings** (round sliders button on the recap): default context, length Īss/Standarta/
  Detalizēts (prompt), recap language (default "Kā ierakstā" — previously recaps followed the app
  language), section switches (hide/show + share/export; timestamps too).
- **Extraction**: only plans count, vague instead of invented days, reference date + weekday + time
  zone, new response shape; safety net demotes >3 untimed same-day dates to vague.
- Also in 1.5.0: Settings AI models card (Free = Unlimited hosted 4+4, BYOK Gemini/OpenAI/Cits…),
  per-recording models in Recap settings, OpenAI defaults, Claude fixed (retired model), Mistral,
  re-transcribe for all plans, own key only on BYOK, Dynamic Island finish + processing island fixes,
  feedback buttons → Supabase `feedback`, all 37 languages at 100 %.
- Known: removing an event from the iPhone calendar may not be possible under write-only access.

## 300-minute recordings for Unlimited + BYOK — shipped in 1.5.0 (user decision 2026-12-11)
- `LIMITS.paidMinutes` 90 → 300 (user decision 2026-12-11); paywall line "Recordings up to 300 minutes" in
  all 37 languages. Free stays 15 min.
- Still open: product descriptions in App Store Connect say "90-min" (web UI only); test one real
  3–5 h recording end to end (one-pass summary of ~50k words must finish inside the 150 s Edge Function
  limit; if not, do section summaries).

## Next — UX
- **Redesign the recap / transcript screen to be more efficient** (`app/recap/[id].tsx`: player on
  top, then Summary / Transcript / Ask AI tabs). Goal from the user: get to what matters faster with
  less scrolling and tapping. Scope to define before building (e.g. what sits above the fold, how the
  player and tabs share space, how long transcripts are navigated).

## Track B — product analytics ✅ built in 1.4.0 (log-event + analytics_events, 15 events)
Remaining: saved SQL queries / a small dashboard, and richer events (model used, island finish,
Ask AI, share, calendar). Original plan:
a privacy-respecting, anonymous event layer keyed to the existing anonymous account id — a small
`analytics_events` table (service-role insert only) + a thin client logger, instrumenting a handful
of funnel events (onboarding choice, paywall view, purchase, recap success/failure). Disclosed in the
privacy policy as anonymous product analytics (no content, no tracking). This is what makes the *next*
roadmap decisions data-driven instead of guesses.

## Strategic bets (pick after A/B)
- **Server-side background processing** for Unlimited — long recordings finish while the app is closed
  (push/notify on completion). The biggest paid-tier value + removes the "resume all" friction. Large.
- **Watch-face record button (complication)** — parked by the user on 2026-12-08. Code is ready on
  `feat/watch-face-record` (rebased onto main; LV/EN, amber, waits for the phone link before starting so
  it never double-records). To ship: user runs `eas credentials -p ios` (production) on that branch to
  create the profile for `lv.airecap.app.watchkitapp.recordwidget`, then merge + build. One-tap record
  from the watch face: differentiation + a marketing angle.

## Backlog (from the audit)
- Expo SDK patch bumps (deliberate: bump `overrides.expo` + lockfile, native-build test).
- `log-error` server-side rate limiting + body-size cap.
- Transcription test coverage (`openrouterAudio`/`openrouterStt` orchestration, `parseTranscript`,
  `normalizeChunks`).
- Dynamic Type / contrast / touch-target polish; port the 3 legacy-styled screens to the design system.
- Dedupe the two OpenRouter transcribers' shared chunk-loop.
- **Android** — recorder (Kotlin) + Play Billing + build/submit. Large; after iOS is validated.
