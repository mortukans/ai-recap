import { getLocales } from 'expo-localization';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from './en';
import { languageEnglishName, nearestSupported, SUPPORTED_CODES } from './languages';
import lv from './lv';

// Non-source locales are JSON translations of `en`; any key a translation is missing falls back to en.
import bg from './locales/bg.json';
import ca from './locales/ca.json';
import cs from './locales/cs.json';
import da from './locales/da.json';
import de from './locales/de.json';
import el from './locales/el.json';
import es from './locales/es.json';
import et from './locales/et.json';
import fi from './locales/fi.json';
import fr from './locales/fr.json';
import hi from './locales/hi.json';
import hr from './locales/hr.json';
import hu from './locales/hu.json';
import id from './locales/id.json';
import it from './locales/it.json';
import ja from './locales/ja.json';
import ko from './locales/ko.json';
import lt from './locales/lt.json';
import ms from './locales/ms.json';
import nb from './locales/nb.json';
import nl from './locales/nl.json';
import pl from './locales/pl.json';
import pt from './locales/pt.json';
import ro from './locales/ro.json';
import ru from './locales/ru.json';
import sk from './locales/sk.json';
import sl from './locales/sl.json';
import sr from './locales/sr.json';
import sv from './locales/sv.json';
import th from './locales/th.json';
import tr from './locales/tr.json';
import uk from './locales/uk.json';
import vi from './locales/vi.json';
import zhHans from './locales/zh-Hans.json';
import zhHant from './locales/zh-Hant.json';

const resources = {
  en: { translation: en },
  lv: { translation: lv },
  es: { translation: es },
  pt: { translation: pt },
  fr: { translation: fr },
  de: { translation: de },
  it: { translation: it },
  nl: { translation: nl },
  ru: { translation: ru },
  uk: { translation: uk },
  pl: { translation: pl },
  cs: { translation: cs },
  sk: { translation: sk },
  ro: { translation: ro },
  hu: { translation: hu },
  bg: { translation: bg },
  el: { translation: el },
  tr: { translation: tr },
  sv: { translation: sv },
  nb: { translation: nb },
  da: { translation: da },
  fi: { translation: fi },
  et: { translation: et },
  lt: { translation: lt },
  hr: { translation: hr },
  sr: { translation: sr },
  sl: { translation: sl },
  ca: { translation: ca },
  'zh-Hans': { translation: zhHans },
  'zh-Hant': { translation: zhHant },
  ja: { translation: ja },
  ko: { translation: ko },
  th: { translation: th },
  vi: { translation: vi },
  id: { translation: id },
  ms: { translation: ms },
  hi: { translation: hi },
} as const;

/** The device's preferred language, mapped to the nearest supported UI language (else English). */
export function deviceLanguage(): string {
  const loc = getLocales().at(0);
  return nearestSupported(loc?.languageCode, loc?.languageTag);
}

/** Resolve the effective UI language from the user's choice ('auto' follows the device). */
export function resolveLanguage(choice: string): string {
  if (choice && choice !== 'auto' && SUPPORTED_CODES.includes(choice)) return choice;
  return deviceLanguage();
}

/**
 * The language the recap should be written in, as an English name for the prompt. Follows the user's
 * UI-language choice (or the device when 'auto'); the model still understands any spoken language.
 */
export function recapLanguageName(choice: string): string {
  return languageEnglishName(resolveLanguage(choice));
}

void i18n.use(initReactI18next).init({
  resources,
  lng: deviceLanguage(),
  fallbackLng: 'en',
  interpolation: { escapeValue: false },
});

export default i18n;
