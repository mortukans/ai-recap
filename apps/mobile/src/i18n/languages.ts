/**
 * Supported UI languages. `en` is the source of truth; every other locale is a translation of it.
 * `code` is the i18next resource key (and the stored preference). `native` is shown in the picker,
 * `en` is the English name used for search and for telling the recap model which language to write in.
 *
 * Adding a language = add a row here + a `locales/<code>.json` (or a typed module for en/lv). Right-to-left
 * languages are intentionally omitted until the layout is mirrored (tracked in docs/I18N_PLAN.md).
 */
export interface LanguageDef {
  code: string;
  native: string;
  en: string;
}

export const LANGUAGES: LanguageDef[] = [
  { code: 'en', native: 'English', en: 'English' },
  { code: 'lv', native: 'Latviešu', en: 'Latvian' },
  { code: 'es', native: 'Español', en: 'Spanish' },
  { code: 'pt', native: 'Português', en: 'Portuguese' },
  { code: 'fr', native: 'Français', en: 'French' },
  { code: 'de', native: 'Deutsch', en: 'German' },
  { code: 'it', native: 'Italiano', en: 'Italian' },
  { code: 'nl', native: 'Nederlands', en: 'Dutch' },
  { code: 'ru', native: 'Русский', en: 'Russian' },
  { code: 'uk', native: 'Українська', en: 'Ukrainian' },
  { code: 'pl', native: 'Polski', en: 'Polish' },
  { code: 'cs', native: 'Čeština', en: 'Czech' },
  { code: 'sk', native: 'Slovenčina', en: 'Slovak' },
  { code: 'ro', native: 'Română', en: 'Romanian' },
  { code: 'hu', native: 'Magyar', en: 'Hungarian' },
  { code: 'bg', native: 'Български', en: 'Bulgarian' },
  { code: 'el', native: 'Ελληνικά', en: 'Greek' },
  { code: 'tr', native: 'Türkçe', en: 'Turkish' },
  { code: 'sv', native: 'Svenska', en: 'Swedish' },
  { code: 'nb', native: 'Norsk', en: 'Norwegian' },
  { code: 'da', native: 'Dansk', en: 'Danish' },
  { code: 'fi', native: 'Suomi', en: 'Finnish' },
  { code: 'et', native: 'Eesti', en: 'Estonian' },
  { code: 'lt', native: 'Lietuvių', en: 'Lithuanian' },
  { code: 'hr', native: 'Hrvatski', en: 'Croatian' },
  { code: 'sr', native: 'Српски', en: 'Serbian' },
  { code: 'sl', native: 'Slovenščina', en: 'Slovenian' },
  { code: 'ca', native: 'Català', en: 'Catalan' },
  { code: 'zh-Hans', native: '简体中文', en: 'Simplified Chinese' },
  { code: 'zh-Hant', native: '繁體中文', en: 'Traditional Chinese' },
  { code: 'ja', native: '日本語', en: 'Japanese' },
  { code: 'ko', native: '한국어', en: 'Korean' },
  { code: 'th', native: 'ไทย', en: 'Thai' },
  { code: 'vi', native: 'Tiếng Việt', en: 'Vietnamese' },
  { code: 'id', native: 'Bahasa Indonesia', en: 'Indonesian' },
  { code: 'ms', native: 'Bahasa Melayu', en: 'Malay' },
  { code: 'hi', native: 'हिन्दी', en: 'Hindi' },
];

export const SUPPORTED_CODES: string[] = LANGUAGES.map((l) => l.code);

const BY_CODE: Record<string, LanguageDef> = Object.fromEntries(LANGUAGES.map((l) => [l.code, l]));

/** The English name of a language code, for the recap prompt ("write the recap in German"). */
export function languageEnglishName(code: string): string {
  return BY_CODE[code]?.en ?? 'English';
}

export function languageNativeName(code: string): string {
  return BY_CODE[code]?.native ?? code;
}

export function isSupported(code: string): boolean {
  return code in BY_CODE;
}

/**
 * Map a device locale to the nearest supported UI language, else English.
 * `tag` is the full BCP-47 tag (e.g. "pt-BR", "zh-Hant-TW"); `code` is the base language ("pt", "zh").
 */
export function nearestSupported(code: string | null | undefined, tag?: string | null): string {
  const c = (code ?? '').toLowerCase();
  const t = (tag ?? '').toLowerCase();
  if (c === 'zh') {
    if (t.includes('hant') || /-(tw|hk|mo)\b/.test(t)) return 'zh-Hant';
    return 'zh-Hans';
  }
  if (c === 'no' || c === 'nn' || c === 'nb') return 'nb';
  if (c === 'in') return 'id'; // legacy code for Indonesian
  if (c === 'iw') return 'he'; // legacy code for Hebrew (not supported → falls through to en)
  if (isSupported(c)) return c;
  return 'en';
}
