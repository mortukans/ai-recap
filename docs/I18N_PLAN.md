# AI Recap — Internationalization (i18n) plan

_Planning doc, 2026-12-04. Goal: take the app from Latvian + English to **many languages, with the UI
auto-matching the user's device language on first launch** (the behaviour you've seen in competitor
apps: install → it's already in your language). Plan now, build later with Fable._

---

## 1. Where we are today

- **UI languages: `en` + `lv` only.** Strings live in `apps/mobile/src/i18n/en.ts` and `lv.ts`;
  `en` is the source of truth and `lv: TranslationKeys = typeof en` (the two must stay structurally
  identical). Wired with **i18next + react-i18next**.
- **Auto-detect exists but is binary.** `apps/mobile/src/i18n/index.ts` reads the device language via
  `expo-localization` (`getLocales()`), then `resolveLanguage` maps **only** `lv → Latvian`, everything
  else → English. Settings has an override: Automātiski / Latviešu / English.
- **The AI already handles many languages** — transcription + recap understand Latvian, English, mixed,
  and others (Russian, etc.). **Only the app's UI chrome is limited to LV/EN.** That's the gap.

So the plumbing (i18next + device detection + a Settings override) is already there. Going international
is mostly: **more locale files + a smarter mapping + App Store localizations**, not a rewrite.

---

## 2. Target behaviour

1. **First launch:** detect the device language → show the UI in the **nearest supported language**;
   if none matches, fall back to English. (i18next does the matching when we register the locales.)
2. **Settings override** stays: "Automatic" + a full language list; remembered.
3. **App Store page appears in the user's language** too — each localization has its own name/subtitle/
   keywords/description (and this is a large ASO win; see `GROWTH_PLAN.md` Part 1).
4. **Formats follow locale** — dates, numbers, weekday names (we already use `Intl`/`toLocaleDateString`
   in the calendar's `agendaLabels`; verify it stays locale-aware for every added language).

---

## 3. Architecture changes (what the build will touch)

- **Locale resources:** add `src/i18n/<code>.ts` per language, each typed `: TranslationKeys`. Keep `en`
  as the single source of truth. Consider migrating strings to **JSON** (`en.json`, `de.json`, …) so
  translation tools / translators can work without touching TypeScript — decide early.
- **Key-sync safety:** a tiny CI/dev check that every locale has exactly the same keys as `en` (missing
  or extra key → fail). Prevents silent gaps as `en` grows. Today this is enforced only by the LV type;
  with N languages we need a script.
- **Detection mapping:** replace the binary `resolveLanguage` with: take `getLocales()` (ordered by the
  user's preference), find the first whose `languageCode` we support, else `en`. Register all locales
  with i18next and let its resolver do fallback (e.g. `pt-BR → pt → en`).
- **Pluralization:** i18next uses CLDR plural rules per language — most work automatically, but each
  language needs the right plural **keys** (LV already needs `_zero/_one/_other`; Slavic languages have
  `_one/_few/_many/_other`; etc.). The translation step must produce these, not just a flat string.
- **Layout robustness:** some languages are long (German ~+35% vs English) — audit screens for
  text overflow / truncation. **RTL** (Arabic, Hebrew) needs mirrored layout — **defer** to a later
  phase; it's real layout work, not just strings.
- **Recap output language (product decision to make):** today the recap is written in the meeting's
  language. For international users, decide the rule: recap in the meeting language, or in the UI/device
  language, or a Settings choice. Worth a small toggle; flag it now so the prompt layer is designed for it.

---

## 4. Which languages, and in what order

Prioritize by App Store market size × relevance × translation effort. Latvian stays (home market).

- **Tier 1 (first wave):** German, Spanish, French, Russian (large + relevant to the Baltics),
  Portuguese (BR). These are big App Store markets with clear meeting/notes demand.
- **Tier 2:** Italian, Polish, Ukrainian, Dutch, Turkish, Japanese, (Simplified) Chinese — bigger
  translation/QA cost; add once Tier 1 proves the lift.
- **Later / special:** Arabic, Hebrew (require RTL work).

Each added language should get **both** the in-app strings **and** an App Store localization (name/
subtitle/keywords/description) — the store localization is where a lot of the download upside is.

---

## 5. Translation workflow

- **Source:** `en` only; never translate from a translation.
- **Draft:** machine-translate (Claude / DeepL) the whole key set per language, preserving placeholders
  (`{{name}}`) and producing the correct plural keys.
- **Review:** for Tier 1, a quick native-speaker pass on the ~visible strings (buttons, errors,
  onboarding, paywall) — those are what users judge. Deep/rare strings can ship machine-first and be
  refined.
- **Keep in sync:** when `en` gains a key, the sync check flags every locale that's missing it; fill via
  the same draft→review loop. Untranslated keys fall back to English (never a blank).

---

## 6. Phasing

- **Phase 0 — now:** this plan.
- **Phase 1 — foundation (small):** refactor i18n for N locales — JSON (optional) + key-sync check +
  smarter detection/fallback + Settings list driven by the registered locales. No new languages yet;
  just make adding one trivial. Verify `Intl` formatting and plural handling on a test locale.
- **Phase 2 — first markets:** add **Tier 1** languages (machine-translated + spot review) **and** their
  App Store localizations (the ASO multiplier). Measure install lift per market (needs product
  analytics — see `GROWTH_PLAN.md`).
- **Phase 3 — scale + polish:** Tier 2 languages, localized screenshots where it pays, the recap-output-
  language setting, overflow/QA pass.
- **Phase 4 — RTL:** Arabic/Hebrew with mirrored layout, if the data justifies it.

---

## 7. Risks / gotchas to remember
- `en`/`lv` structural-identity rule must extend to **all** locales — enforce with the sync script, not
  by hand.
- Vitest "parse failure" has bitten us when test helpers transitively import the i18n/RN modules — keep
  tested pure helpers free of i18n imports (as we did with `agendaDates.ts`).
- Don't let machine translation break placeholders or plural keys — validate after generation.
- App Store **keyword** fields are per-localization and the biggest free lever — don't skip them when
  adding a language.
- RTL is a layout project, not a translation task — scope it separately.
