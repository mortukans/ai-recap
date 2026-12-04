/**
 * The language a recap should be written in, as an English name for the prompt. Follows the user's
 * app-language choice (or the device when 'auto'); the model still understands any spoken language.
 *
 * Kept as its own small module (no react-i18next, no locale JSON) so non-UI callers like the
 * processing coordinator can import it without pulling the full i18n stack into their graph/tests.
 */
import { getLocales } from 'expo-localization';

import { getAppLanguage } from '../lib/prefs';
import { languageEnglishName, nearestSupported, SUPPORTED_CODES } from './languages';

export async function preferredRecapLanguage(): Promise<string> {
  let choice: string;
  try {
    choice = await getAppLanguage();
  } catch {
    choice = 'auto';
  }
  if (choice && choice !== 'auto' && SUPPORTED_CODES.includes(choice)) {
    return languageEnglishName(choice);
  }
  const loc = getLocales().at(0);
  return languageEnglishName(nearestSupported(loc?.languageCode, loc?.languageTag));
}
