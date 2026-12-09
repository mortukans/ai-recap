/**
 * Recap preferences (v5 "Kopsavilkumu iestatījumi" sheet, opened from the recap screen). Apply to ALL
 * recaps; changing them never rewrites an existing recap — length and language affect the next
 * generation, section switches only hide/show (data is kept, so switching back needs no regeneration).
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { RecapDocument } from '@ai-recap/core';

export type RecapLength = 'short' | 'standard' | 'detailed';
/** 'recording' = write the recap in the language spoken in the recording; otherwise a language code. */
export type SummaryLanguage = 'recording' | (string & {});

export interface RecapSections {
  decisions: boolean;
  actionItems: boolean;
  openQuestions: boolean;
  topics: boolean;
  dates: boolean;
  timestamps: boolean;
}

export interface RecapPrefs {
  length: RecapLength;
  summaryLanguage: SummaryLanguage;
  sections: RecapSections;
}

export const DEFAULT_RECAP_PREFS: RecapPrefs = {
  length: 'standard',
  summaryLanguage: 'recording',
  sections: { decisions: true, actionItems: true, openQuestions: true, topics: true, dates: true, timestamps: true },
};

const KEY = 'airecap.pref.recap.v5';
let cache: RecapPrefs | null = null;
const listeners = new Set<(p: RecapPrefs) => void>();

function sanitize(raw: Partial<RecapPrefs> | null): RecapPrefs {
  const p = raw ?? {};
  const s = { ...DEFAULT_RECAP_PREFS.sections, ...(p.sections ?? {}) };
  return {
    length: p.length === 'short' || p.length === 'detailed' ? p.length : 'standard',
    summaryLanguage: typeof p.summaryLanguage === 'string' && p.summaryLanguage ? p.summaryLanguage : 'recording',
    sections: {
      decisions: s.decisions !== false,
      actionItems: s.actionItems !== false,
      openQuestions: s.openQuestions !== false,
      topics: s.topics !== false,
      dates: s.dates !== false,
      timestamps: s.timestamps !== false,
    },
  };
}

export async function getRecapPrefs(): Promise<RecapPrefs> {
  if (cache) return cache;
  try {
    const raw = await AsyncStorage.getItem(KEY);
    cache = sanitize(raw ? (JSON.parse(raw) as Partial<RecapPrefs>) : null);
  } catch {
    cache = { ...DEFAULT_RECAP_PREFS };
  }
  return cache;
}

export async function updateRecapPrefs(patch: Partial<RecapPrefs>): Promise<RecapPrefs> {
  const current = await getRecapPrefs();
  const next = sanitize({ ...current, ...patch, sections: { ...current.sections, ...(patch.sections ?? {}) } });
  cache = next;
  try {
    await AsyncStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* non-fatal */
  }
  for (const l of listeners) l(next);
  return next;
}

export function onRecapPrefsChange(listener: (p: RecapPrefs) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * The recap as the user wants to see/share it: hidden sections emptied, timestamps stripped when
 * "Laika atzīmes" is off. Pure — the stored document is never changed.
 */
export function visibleDoc(doc: RecapDocument, s: RecapSections): RecapDocument {
  const strip = <T extends { timestampRefs: number[] }>(items: T[]): T[] => (s.timestamps ? items : items.map((i) => ({ ...i, timestampRefs: [] })));
  return {
    ...doc,
    decisions: s.decisions ? strip(doc.decisions) : [],
    actionItems: s.actionItems ? strip(doc.actionItems) : [],
    openQuestions: s.openQuestions ? doc.openQuestions : [],
    topics: s.topics ? doc.topics : [],
    importantDates: s.dates ? strip(doc.importantDates) : [],
  };
}
