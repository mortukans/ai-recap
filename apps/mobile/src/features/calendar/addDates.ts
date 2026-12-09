/**
 * Adding dates to calendars (v5 dates picker, plan §5).
 *
 * The in-app part is written at once; the iPhone write is DELAYED by the Undo toast's lifetime (5 s),
 * so "Atsaukt" only has to restore local state and cancel the pending write — nothing ever needs
 * deleting from the user's calendar. If the app goes to the background first, the write is flushed
 * immediately. Permission: asked the first time an iOS destination is used; if refused, the AI Recap
 * part is still saved and the caller is told (result.iosDenied).
 */
import { AppState, type NativeEventSubscription } from 'react-native';
import { t } from 'i18next';

import { type CalendarEvent, calendarRepo, recapsRepo } from '../../db';
import type { CalendarDestination } from '../../lib/calendarPrefs';
import { getCalendarPrefs, updateCalendarPrefs } from '../../lib/calendarPrefs';
import { reportHandledError } from '../../lib/crash';
import { addEventToDeviceCalendarWithId } from './addToDeviceCalendar';
import { getIosAccess, removeFromIos, requestIosAccess, saveToIos } from './iosCalendar';

export const UNDO_WINDOW_MS = 5000;

export interface AddResult {
  count: number;
  destination: CalendarDestination;
  /** iOS was requested but access is missing — only the AI Recap part was saved. */
  iosDenied: boolean;
  undo: () => Promise<void>;
}

interface PendingWrite {
  ids: string[];
  timer: ReturnType<typeof setTimeout>;
}

const pending = new Set<PendingWrite>();
let appStateSub: NativeEventSubscription | null = null;
const changeListeners = new Set<() => void>();

/** Screens showing dates (recap card, Calendar tab) refresh when anything is added/undone/dismissed. */
export function onCalendarDataChange(listener: () => void): () => void {
  changeListeners.add(listener);
  return () => changeListeners.delete(listener);
}

export function notifyCalendarDataChange(): void {
  for (const l of changeListeners) l();
}

function ensureAppStateFlush() {
  if (appStateSub) return;
  appStateSub = AppState.addEventListener('change', (s) => {
    if (s === 'background' || s === 'inactive') void flushPendingIosWrites();
  });
}

async function recapTitlesFor(events: CalendarEvent[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const id of new Set(events.map((e) => e.recapId))) {
    const r = await recapsRepo.getRecap(id).catch(() => null);
    if (r?.title) out[id] = r.title;
  }
  return out;
}

/** Write these (already `added`) dates to the iPhone calendar now and store their identifiers. */
export async function writeToIosNow(ids: string[]): Promise<number> {
  const events = (await calendarRepo.getEvents(ids)).filter((e) => e.status === 'added' && !e.iosEventId);
  if (events.length === 0) return 0;
  try {
    const written = await saveToIos(events, await recapTitlesFor(events), (title) => t('dates.iosNotesFrom', { title }));
    for (const [id, iosId] of Object.entries(written)) await calendarRepo.setIosEventId(id, iosId);
    notifyCalendarDataChange();
    return Object.keys(written).length;
  } catch (e) {
    reportHandledError(e, 'calendar-ios-write');
    return 0;
  }
}

export async function flushPendingIosWrites(): Promise<void> {
  const all = [...pending];
  pending.clear();
  for (const p of all) {
    clearTimeout(p.timer);
    await writeToIosNow(p.ids);
  }
}

/**
 * Add dates to the chosen destination. Updates the UI at once; the iOS part runs after the undo
 * window. Remembers the destination as the last used one.
 */
export async function addDates(items: CalendarEvent[], destination: CalendarDestination): Promise<AddResult> {
  const prefs = await getCalendarPrefs();
  const dest: CalendarDestination = prefs.iosEnabled ? destination : 'app';
  let toIos = dest !== 'app';
  let iosDenied = false;
  if (toIos) {
    let access = await getIosAccess();
    if (access === 'undetermined') access = await requestIosAccess();
    if (access !== 'granted') {
      toIos = false;
      iosDenied = true;
    }
  }
  const toApp = dest !== 'ios' || !toIos; // iOS-only but no access → keep it in the app instead

  const before = items.map((e) => ({ ...e }));
  const after = items.map((e) => ({ ...e, status: 'added' as const, inApp: e.inApp || toApp }));
  await calendarRepo.saveEvents(after);
  void updateCalendarPrefs({ lastDestination: dest });
  notifyCalendarDataChange();

  let write: PendingWrite | null = null;
  if (toIos) {
    ensureAppStateFlush();
    const ids = after.map((e) => e.id);
    const w: PendingWrite = {
      ids,
      timer: setTimeout(() => {
        pending.delete(w);
        void writeToIosNow(ids);
      }, UNDO_WINDOW_MS),
    };
    pending.add(w);
    write = w;
  }

  return {
    count: after.length,
    destination: toIos ? dest : 'app',
    iosDenied,
    undo: async () => {
      if (write) {
        clearTimeout(write.timer);
        pending.delete(write);
      }
      await calendarRepo.saveEvents(before);
      notifyCalendarDataChange();
    },
  };
}

/** Dismiss suggested dates (they disappear from the recap and the picker; a rescan won't bring them back). */
export async function dismissDates(items: CalendarEvent[]): Promise<() => Promise<void>> {
  const before = items.map((e) => ({ ...e }));
  await calendarRepo.saveEvents(items.map((e) => ({ ...e, status: 'dismissed' as const, inApp: false })));
  notifyCalendarDataChange();
  return async () => {
    await calendarRepo.saveEvents(before);
    notifyCalendarDataChange();
  };
}

/** Remove an added date from the in-app calendar (back to a suggestion if it's not in iOS either). */
export async function removeFromApp(ev: CalendarEvent): Promise<void> {
  await calendarRepo.saveEvents([{ ...ev, inApp: false, status: ev.iosEventId ? 'added' : 'suggested' }]);
  notifyCalendarDataChange();
}

export type SingleAddOutcome = { kind: 'added'; result: AddResult | null } | { kind: 'canceled' };

/**
 * One date from the Event sheet. AI Recap only → the normal undoable add. With iOS → Apple's
 * pre-filled New Event editor (the user sees it and picks the calendar), as before v5.
 */
export async function addSingleDate(ev: CalendarEvent, destination: CalendarDestination): Promise<SingleAddOutcome> {
  const prefs = await getCalendarPrefs();
  const dest: CalendarDestination = prefs.iosEnabled ? destination : 'app';
  if (dest === 'app') return { kind: 'added', result: await addDates([ev], 'app') };
  const { result, id } = await addEventToDeviceCalendarWithId(ev);
  if (result !== 'added') return { kind: 'canceled' };
  // A non-null marker even when iOS returns no id, so the date is never written twice.
  await calendarRepo.saveEvents([{ ...ev, status: 'added', inApp: ev.inApp || dest === 'both', iosEventId: id ?? `editor:${ev.id}` }]);
  void updateCalendarPrefs({ lastDestination: dest });
  notifyCalendarDataChange();
  return { kind: 'added', result: null };
}

/** Forget the iPhone copy (after the user removed it, or we removed it via EventKit). */
export async function removeFromIosState(ev: CalendarEvent): Promise<boolean> {
  const ok = ev.iosEventId && !ev.iosEventId.startsWith('editor:') ? await removeFromIos(ev.iosEventId) : false;
  await calendarRepo.saveEvents([{ ...ev, iosEventId: null, status: ev.inApp ? 'added' : 'suggested' }]);
  notifyCalendarDataChange();
  return ok;
}
