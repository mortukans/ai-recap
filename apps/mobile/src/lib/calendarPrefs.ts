/**
 * Calendar preferences (v5 dates picker). Set from the Calendar tab's settings sheet — deliberately NOT
 * in the Settings tab — plus the remembered "Kur pievienot" destination. AsyncStorage, non-secret.
 * A tiny listener set lets open screens react when a sheet changes a value.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

import type { CalendarEventType } from '../db';

export type CalendarDestination = 'app' | 'ios' | 'both';
export type AutoAddMode = 'no' | 'app' | 'both';

export interface CalendarPrefs {
  /** Master switch: off → the app never writes to the iPhone calendar and hides iOS destinations. */
  iosEnabled: boolean;
  /** Add exact upcoming dates automatically after a scan (never vague ones). */
  autoAdd: AutoAddMode;
  /** Reminder new dates start with (minutes before; null = none). */
  defaultReminderMinutes: number | null;
  /** Which kinds the scan extracts. */
  scanKinds: CalendarEventType[];
  /** Last "Kur pievienot" choice (All dates sheet / Event sheet / quick-add). */
  lastDestination: CalendarDestination;
}

export const DEFAULT_CALENDAR_PREFS: CalendarPrefs = {
  iosEnabled: true,
  autoAdd: 'no',
  defaultReminderMinutes: 10,
  scanKinds: ['event', 'deadline', 'mention'],
  lastDestination: 'both',
};

const KEY = 'airecap.pref.calendar.v5';
let cache: CalendarPrefs | null = null;
const listeners = new Set<(p: CalendarPrefs) => void>();

function sanitize(raw: Partial<CalendarPrefs> | null): CalendarPrefs {
  const p = { ...DEFAULT_CALENDAR_PREFS, ...(raw ?? {}) };
  const kinds = Array.isArray(p.scanKinds) ? p.scanKinds.filter((k) => k === 'event' || k === 'deadline' || k === 'mention') : [];
  return {
    iosEnabled: p.iosEnabled !== false,
    autoAdd: p.autoAdd === 'app' || p.autoAdd === 'both' ? p.autoAdd : 'no',
    defaultReminderMinutes: typeof p.defaultReminderMinutes === 'number' || p.defaultReminderMinutes === null ? p.defaultReminderMinutes : 10,
    scanKinds: kinds.length > 0 ? kinds : DEFAULT_CALENDAR_PREFS.scanKinds,
    lastDestination: p.lastDestination === 'app' || p.lastDestination === 'ios' ? p.lastDestination : 'both',
  };
}

export async function getCalendarPrefs(): Promise<CalendarPrefs> {
  if (cache) return cache;
  try {
    const raw = await AsyncStorage.getItem(KEY);
    cache = sanitize(raw ? (JSON.parse(raw) as Partial<CalendarPrefs>) : null);
  } catch {
    cache = { ...DEFAULT_CALENDAR_PREFS };
  }
  return cache;
}

export async function updateCalendarPrefs(patch: Partial<CalendarPrefs>): Promise<CalendarPrefs> {
  const current = await getCalendarPrefs();
  let next = sanitize({ ...current, ...patch });
  // "Abi" needs the iPhone switch: turning it off while "Abi" is chosen falls back to "AI Recap".
  if (!next.iosEnabled) {
    if (next.autoAdd === 'both') next = { ...next, autoAdd: 'app' };
    if (next.lastDestination !== 'app') next = { ...next, lastDestination: 'app' };
  }
  cache = next;
  try {
    await AsyncStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* non-fatal */
  }
  for (const l of listeners) l(next);
  return next;
}

export function onCalendarPrefsChange(listener: (p: CalendarPrefs) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The destination to use given the prefs (iOS options vanish while the iPhone switch is off). */
export function effectiveDestination(p: CalendarPrefs, wanted?: CalendarDestination): CalendarDestination {
  const d = wanted ?? p.lastDestination;
  return p.iosEnabled ? d : 'app';
}
