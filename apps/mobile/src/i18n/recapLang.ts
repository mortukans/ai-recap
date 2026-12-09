/**
 * The language a recap should be written in, as an English name for the prompt — from the recap
 * settings' "Kopsavilkuma valoda". The default "Kā ierakstā" ('recording') returns undefined, so the
 * prompt writes the recap in the meeting's main language. The model understands any spoken language.
 *
 * Kept as its own small module (no react-i18next, no locale JSON) so non-UI callers like the
 * processing coordinator can import it without pulling the full i18n stack into their graph/tests.
 */
import { getRecapPrefs, type RecapLength } from '../lib/recapPrefs';
import { languageEnglishName, SUPPORTED_CODES } from './languages';

export async function preferredRecapLanguage(): Promise<string | undefined> {
  let choice: string;
  try {
    choice = (await getRecapPrefs()).summaryLanguage;
  } catch {
    choice = 'recording';
  }
  if (choice && choice !== 'recording' && SUPPORTED_CODES.includes(choice)) {
    return languageEnglishName(choice);
  }
  return undefined;
}

export async function preferredRecapLength(): Promise<RecapLength> {
  try {
    return (await getRecapPrefs()).length;
  } catch {
    return 'standard';
  }
}
