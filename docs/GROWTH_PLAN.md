# AI Recap — Growth plan (ASO + marketing + backlog)

_Planning doc, 2026-12-04. Status at the time: 1.1.2 live, calendar in the store screenshots, first
paid sale (€61 net, looks like a BYOK lifetime), ~21 first-time downloads, 1 rating (5★). We plan now
and build later (switching to Fable for development)._

This is a **plan, not code.** Three parts: App Store SEO (ASO), a small marketing plan, and a refresh
of what we've discussed but not finished.

---

## Part 1 — App Store SEO (ASO)

ASO is the highest-ROI lever for a utility app with near-zero budget: it compounds and costs nothing
but copy. Apple ranks mostly on **app name + subtitle + keywords field**, plus downloads, ratings and
engagement.

### 1.1 What we have now
- **Name:** `AI Recap – Meeting Recaps` (good brand + 1 keyword phrase).
- **Keywords field (100 chars):** `meeting,recorder,transcription,summary,notes,AI,latvian,minutes,voice,recap,dictaphone,memo`
- Subtitle, promotional text, description: verify current values in ASC before editing.
- Screenshots now include the **calendar** (8 shots). Good — the hero shot sells the feature.

### 1.2 The rules worth knowing
- **Name** ≤ 30 chars, **Subtitle** ≤ 30, **Keywords** ≤ 100 (comma-separated, **no spaces**).
- Apple indexes name + subtitle + keywords together. **Don't repeat** a word across them (waste) and
  **don't use plurals** (Apple matches singular→plural automatically). Don't stuff competitor brand
  names (Otter, etc.) — against guidelines, risks rejection.
- **Promotional text** (170 chars) and these metadata fields are **editable without a new app version**
  — iterate freely.
- **Each App Store localization has its OWN name/subtitle/keywords** → adding localizations multiplies
  keyword coverage. This is the single biggest free ASO win and ties into `I18N_PLAN.md`.

### 1.3 Proposed changes to test (English, U.S.)
Treat as hypotheses to A/B over time, not gospel.
- **Name (≤30):** keep the brand but front-load intent, e.g. `AI Recap: Meeting Notes AI` (26) or
  `AI Recap – Voice to Notes` (25). Keep "AI Recap" (brand recall) + one strong head term.
- **Subtitle (≤30):** pack high-intent terms, e.g. `Record, transcribe & recap` (26) or
  `Voice recorder & AI notes` (25).
- **Keywords (≤100), no repeats of name/subtitle words, no plurals:**
  `transcribe,speech to text,audio to text,voice memo,note taker,interview,lecture,call,dictate,otter,summary,recap`
  — drop low-value (`memo`, `minutes`, `dictaphone` is niche) and `latvian` from the EN field (cover
  Latvian in the **LV localization** instead, where it belongs). Add high-intent heads:
  `speech to text`, `audio to text`, `voice memo`, `note taker`, `interview`, `lecture`.
- **Promotional text (170):** timely, benefit-first, e.g.
  `New: Calendar. Every date your meetings mention, found automatically and added to your calendar. Record in Latvian, English or mixed — the recap writes itself.`

### 1.4 ASO backlog (ordered)
1. Rewrite name/subtitle/keywords (above) — EN first. *(editable, no review)*
2. Rewrite the **description** so the first 2 lines (above the "more" fold) carry the value + keywords.
3. Set **promotional text** (calendar hook).
4. Add **localized metadata** for the first few languages as we internationalize — each is a fresh
   keyword field targeting that market (biggest lever; see `I18N_PLAN.md`).
5. **Custom Product Pages** for distinct audiences later (students/lectures, sales calls, journalists)
   — same build, tailored first screenshot + copy, each with its own link for campaigns.
6. Keep pushing **ratings** (prompt already ships after the 2nd successful recap) — ratings volume and
   recency feed ranking. We're at 1; getting to ~10–20 matters a lot early.

---

## Part 2 — Small marketing plan

Realistic for a solo founder, near-zero budget. The job right now is **top-of-funnel** — the funnel
already converts (1 paid / ~21 users ≈ the 4.76% day-1 paid rate ASC showed, which is healthy). We
mostly need more qualified installs.

### 2.1 Positioning / angle
- **"Meeting recaps that understand your language — Latvian, English, even mixed."** The multilingual +
  Baltic angle is a real differentiator vs. Otter/Fireflies (English-first).
- Secondary hooks: **private by default** (on-device, no tracking), **bring your own key** (no forced
  subscription), **Apple Watch**, and now **Calendar** (dates captured automatically).

### 2.2 Channels, in priority order (cheap → effective)
1. **ASO** (Part 1) — do this first; it's free and compounds.
2. **Latvian / Baltic communities** — share the live landing page (`mortukans.github.io/ai-recap`) and
   the ad clip: LV startup & IT groups, LinkedIn (LV professionals who sit in meetings), relevant
   subreddits, local Slack/Discords, X. Warm, honest "I built this" posts.
3. **The ad video we already have** — the HyperFrames clips in `landing/v3-ad/ad/` (EN + LV, vertical
   cuts) → Instagram Reels / TikTok / X / LinkedIn. Zero extra production cost.
4. **Product Hunt launch** — once the store page + landing are polished. Use the ad as the hero.
5. **Niche micro-targeting** — students (lectures), journalists (interviews), sales teams, researchers.
   One tailored post / custom product page each beats one generic blast.
6. **Light web content / SEO** — a couple of pages targeting low-competition niche terms
   ("transcribe Latvian audio", "sapulces pieraksti ar AI", "meeting notes app Latvian").
7. **Apple featuring** — submit for consideration; angles: new indie app, strong Latvian/Baltic
   localization, Apple Watch support, tasteful design.

### 2.3 First moves (this week, zero budget)
- [ ] Ship the ASO rewrite (name/subtitle/keywords/promo text).
- [ ] Post the landing page + LV ad clip in 3–4 LV/Baltic communities.
- [ ] Cut the ad clips into vertical Reels/TikTok and post.
- [ ] Draft the Product Hunt page (don't launch yet — line it up).

### 2.4 Prerequisite we don't have yet
We're **flying blind on the funnel** — no product analytics (see backlog). Before spending real effort
on marketing, stand up the anonymous event layer (onboarding choice, paywall view, purchase, recap
success/failure) so we optimize on data, not guesses. Cheap and high-leverage.

---

## Part 3 — Backlog refresh: discussed but not fully built (Dec 2026)

Pulled from `ROADMAP.md`, `STATUS.md` and this session. Legend: ❌ not built · 🟡 partial/ready ·
🧹 cleanup · 💀 dropped · ✅ recently shipped.

### Build / product
- ❌ **Product analytics** — anonymous funnel events (ROADMAP Track B). *Needed before serious marketing.*
- ❌ **Internationalization** — UI beyond LV/EN + auto device-language. See `I18N_PLAN.md`.
- ❌ **Android** — recorder (Kotlin) + Play Billing + build/submit. Large; after iOS is validated.
- ❌ **Server-side background processing (Unlimited)** — long recordings finish while the app is closed,
  push on completion. Biggest paid-tier value; large.
- 🟡 **Watch-face complication** — ready on branch `feat/watch-complication`, one `eas credentials` step.
  One-tap record from the watch face; low effort, good marketing angle.
- 🟡 **Calendar Phase 3** (from this session) — Settings "Kalendārs" group; event-sheet visual polish.
  Functionally works; cosmetic/organizational.
- 🟡 **Landing "Search Results" hero** — the 3840×2560 calendar hero is built
  (`design/store-screenshots/search-results-calendar-3840x2560.png`) but ASC's new creative-asset slot
  rejected direct upload; currently unused. Revisit via the Asset Library flow if we want it.

### Cleanup / tech debt
- 🧹 **Model-experiment UI** — temporary quality-tuning tool; remove or hide once the best summary/
  transcription models are chosen.
- 🧹 Transcription test coverage (`openrouterAudio`/`openrouterStt`, `parseTranscript`, `normalizeChunks`).
- 🧹 Dynamic Type / contrast / touch-target polish; port the 3 legacy-styled screens to the design system.
- 🧹 Dedupe the two OpenRouter transcribers' shared chunk-loop.
- 🧹 Expo SDK patch bumps (bump `overrides.expo` + lockfile, native-build test).
- 🧹 `log-error` server-side rate limiting + body-size cap.

### Done recently (this session, Nov 2026)
- ✅ **Calendar** feature (1.1.0 → tab with month+list), **accurate dates** (prompt anchored to recording
  date), recorder stuck-session fix, **BYOK uncapped** (no daily limit), **Paid Apps agreement** signed
  (IAP unblocked, first sale landed), **landing page** (scroll-driven parallax, live at
  `mortukans.github.io/ai-recap`), and the **calendar screenshots shipped to the App Store** via
  fastlane deliver (1.1.2).

### Dropped
- 💀 **Live Rewind** — scrapped.

---

## Suggested sequencing (when we start building with Fable)
1. **Product analytics** (small, unblocks data-driven everything).
2. **ASO rewrite** + first marketing posts (no build needed — do these first, in parallel).
3. **i18n Phase 1–2** (see `I18N_PLAN.md`) — adds markets + the biggest ASO multiplier.
4. **Watch-face complication** (cheap differentiation) + **Calendar Phase 3** polish.
5. Bigger bets: **server-side background processing**, then **Android**.
