# Release 1.4.0 — submission staging

Status: **prepared, submission HELD** until 1.3.0 (build 59) clears App Review
(Apple allows only one version in the review pipeline at a time).

Ads are **off** in this public build (no real AdMob account yet) — the AdMob SDK
never initializes, Free users who hit the weekly cap get the normal upgrade
prompt. Rewarded ads return in 1.4.1 once AdMob + server-side reward
verification (SSV) are in place. Because no ads show, the "no advertising / no
tracking" claims remain true and need no copy change for this release.

## What's New

**EN**
```
• Smarter important-date detection — no more duplicates or made-up dates
• Cleaner calendar entries
• Polish and reliability fixes
```

**LV**
```
• Gudrāka svarīgo datumu atpazīšana — bez dublikātiem un izdomātiem datumiem
• Sakārtotāki kalendāra ieraksti
• Uzlabojumi un labojumi
```

## App Review notes (draft)

> AI Recap records audio and produces a transcript + a structured recap. No login
> is required — an anonymous account is created on first launch. Audio and
> transcript text are sent over an encrypted connection to our server, which
> forwards them to OpenRouter for AI processing and stores nothing; a user may
> optionally supply their own API key. This version collects only anonymous
> crash diagnostics and anonymous first-party usage analytics — no ads, no
> third-party analytics, no tracking, no ATT prompt. To exercise the app: record
> a few seconds of speech and tap generate.

## Pre-submission checklist

- [x] Code fixes + ads-off master switch (`EXPO_PUBLIC_ADS_ENABLED`, off in production)
- [ ] Clean production binary (ads off) on TestFlight — building
- [ ] 1.3.0 (build 59) approved/released — **gate**
- [ ] Privacy policy published: add §3.b "Usage analytics", update §6, fix "recaps per day" → "per week", bump effective date — *awaiting approval to push*
- [ ] ASC: create 1.4.0, attach the clean production build, set What's New (EN/LV) + review notes
- [ ] ASC App Privacy label: add **Usage Data (Product Interaction), Not Linked, Not used for tracking** (crash Diagnostics already disclosed); no ads/IDFA entries needed
- [ ] Submit (auto-release)

## Deferred to 1.4.1 (ads release)

- ✅ **AdMob account + iOS app + rewarded ad unit created** (2026-12-06, on the user's AdSense account `pub-8093231342012061`, EUR payouts already configured). The real IDs (public, baked into the binary — not secrets):
  - `EXPO_PUBLIC_ADMOB_IOS_APP_ID` = `ca-app-pub-8093231342012061~3127423769`
  - `EXPO_PUBLIC_ADMOB_IOS_REWARDED` = `ca-app-pub-8093231342012061/8749230192`
  - Wire these into the production build env (eas.json production `env`, or EAS secrets) as part of the ads release — NOT before SSV is in place.
- **app-ads.txt verification** — publish `google.com, pub-8093231342012061, DIRECT, f08c47fec0942fa0` at the root of the app's developer/marketing-URL domain. Until verified the app is in "limited ad serving."
- AdMob **SSV** (server-side reward verification) before unlimited free recaps are exploitable
- Flip `EXPO_PUBLIC_ADS_ENABLED=1` in the production profile (+ plug in the IDs above)
- Privacy/landing copy: add the ads disclosure; App Privacy label: add the AdMob SDK's data categories
