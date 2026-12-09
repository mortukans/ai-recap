/**
 * Direct writes to the iPhone calendar (v5). Since iOS 17, write-only calendar access lets the app
 * create events without showing Apple's editor; they land in the user's default calendar. Used for
 * several dates at once (All dates sheet, quick-add, auto-add) — a single date from the Event sheet
 * still goes through Apple's pre-filled editor (addToDeviceCalendar.ts).
 *
 * Write-only access can't read the calendar back, so duplicates are prevented on our side: a date
 * that already has an `iosEventId` is never written again. Lazily required + guarded like the editor
 * path, so a build without the native module (or web) simply reports 'unavailable'.
 */
import type { CalendarEvent } from '../../db';
import { reportHandledError } from '../../lib/crash';

export type IosAccess = 'granted' | 'denied' | 'undetermined' | 'unavailable';

type CalendarModule = typeof import('expo-calendar');

function calendar(): CalendarModule | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('expo-calendar') as CalendarModule;
  } catch {
    return null;
  }
}

function toAccess(res: { granted?: boolean; status?: string; canAskAgain?: boolean } | null | undefined): IosAccess {
  if (!res) return 'unavailable';
  if (res.granted || res.status === 'granted') return 'granted';
  if (res.status === 'undetermined' || res.canAskAgain) return 'undetermined';
  return 'denied';
}

export async function getIosAccess(): Promise<IosAccess> {
  const C = calendar();
  if (!C) return 'unavailable';
  try {
    return toAccess(await C.getCalendarPermissions(true));
  } catch {
    return 'unavailable';
  }
}

/** Ask for write-only access (only prompts the first time; afterwards it returns the stored answer). */
export async function requestIosAccess(): Promise<IosAccess> {
  const C = calendar();
  if (!C) return 'unavailable';
  try {
    return toAccess(await C.requestCalendarPermissions(true));
  } catch {
    return 'unavailable';
  }
}

/** Minutes-before (our model) → EventKit alarm offset (negative = before the start). */
function alarmsFor(minutes: number | null): { relativeOffset: number }[] {
  return minutes === null || minutes === undefined ? [] : [{ relativeOffset: -Math.abs(minutes) }];
}

/**
 * Save dates straight into the default calendar. Returns event id → iOS identifier for the ones that
 * were written; dates that already carry an `iosEventId`, or are vague, are skipped.
 */
export async function saveToIos(events: CalendarEvent[], recapTitles: Record<string, string>, notesLabel: (title: string) => string): Promise<Record<string, string>> {
  const C = calendar();
  const written: Record<string, string> = {};
  if (!C) return written;
  const target = C.getDefaultCalendarSync();
  for (const ev of events) {
    if (ev.iosEventId || ev.confidence !== 'exact' || ev.startAt <= 0) continue;
    try {
      const recapTitle = recapTitles[ev.recapId];
      const notes = [ev.note, recapTitle ? notesLabel(recapTitle) : ''].filter(Boolean).join('\n\n');
      const created = await target.createEvent({
        title: ev.title,
        startDate: new Date(ev.startAt),
        endDate: new Date(ev.allDay ? ev.startAt + 86_400_000 : ev.startAt + 60 * 60_000),
        allDay: ev.allDay,
        notes: notes || undefined,
        alarms: alarmsFor(ev.reminderMinutes),
      });
      if (created?.id) written[ev.id] = created.id;
    } catch (e) {
      // One failed date never blocks the rest; report the first failure so device issues are visible.
      if (Object.keys(written).length === 0) reportHandledError(e, 'calendar-ios-create');
    }
  }
  return written;
}

/** Best effort: write-only access may not be allowed to look the event up again. */
export async function removeFromIos(iosEventId: string): Promise<boolean> {
  const C = calendar();
  if (!C) return false;
  try {
    const ev = await C.ExpoCalendarEvent.get(iosEventId);
    await ev.delete();
    return true;
  } catch {
    return false;
  }
}

export async function openIosSettings(): Promise<void> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { Linking } = require('react-native') as typeof import('react-native');
    await Linking.openSettings();
  } catch {
    /* ignore */
  }
}
