/**
 * Add a recap date to the device's built-in calendar through Apple's native event editor
 * (EventKitUI's EKEventEditViewController, surfaced by expo-calendar). The user sees the system
 * "New Event" sheet pre-filled, picks the calendar, and taps Add — no in-app calendar read access
 * (write-only, iOS 17+). This replaces the old .ics-share flow, which the OS never offered "Add to
 * Calendar" for (it forced an email-to-self detour).
 *
 * The module is loaded lazily and guarded: on a build that predates the native module (or any failure)
 * we fall back to sharing an .ics so the action still does something.
 */
import type { CalendarEvent } from '../../db';
import { shareEventToCalendar } from './shareToCalendar';

export type AddToCalendarResult = 'added' | 'canceled' | 'shared';

/** Same as addEventToDeviceCalendar, plus the EventKit id of the saved event (when iOS returns one). */
export async function addEventToDeviceCalendarWithId(ev: CalendarEvent): Promise<{ result: AddToCalendarResult; id: string | null }> {
  let id: string | null = null;
  const result = await addEventToDeviceCalendar(ev, (savedId) => {
    id = savedId;
  });
  return { result, id };
}

/** Minutes-before (our model) → an EventKit alarm offset (negative = before the start). */
function alarmsFor(reminderMinutes: number | null): { relativeOffset: number }[] | undefined {
  if (reminderMinutes === null || reminderMinutes === undefined) return undefined;
  return [{ relativeOffset: -Math.abs(reminderMinutes) }];
}

/**
 * Default alert when adding a *timed* event to the device calendar and it has no reminder of its own:
 * 10 minutes before. This only pre-fills Apple's event editor (the user can still change it) and never
 * touches the in-app calendar, which stays "none". All-day events keep "none" — a minutes-before alarm
 * is meaningless for them (it would fire just before midnight).
 */
const DEVICE_TIMED_ALARM_MINUTES = 10;

export async function addEventToDeviceCalendar(ev: CalendarEvent, onSavedId?: (id: string) => void): Promise<AddToCalendarResult> {
  try {
    // Lazy, typed require (same pattern as the Live Activity facade): only a native build that bundled
    // expo-calendar has this; otherwise the require/throws and we fall back below.
    const Calendar = require('expo-calendar/legacy') as typeof import('expo-calendar/legacy');
    const result = await Calendar.createEventInCalendarAsync({
      title: ev.title,
      startDate: new Date(ev.startAt),
      // All-day spans one day; timed events default to a 1-hour block in the editor (the user can adjust).
      endDate: new Date(ev.allDay ? ev.startAt + 86_400_000 : ev.startAt + 60 * 60_000),
      allDay: ev.allDay,
      notes: ev.note || undefined,
      alarms: alarmsFor(ev.reminderMinutes ?? (ev.allDay ? null : DEVICE_TIMED_ALARM_MINUTES)),
    });
    if (result?.id != null) onSavedId?.(String(result.id));
    if (result?.action === 'saved' || result?.id != null) return 'added';
    return 'canceled'; // 'canceled' or iOS 'done' (closed without saving)
  } catch {
    // No native module (older build) or the editor failed — share an .ics as a fallback.
    await shareEventToCalendar(ev).catch(() => undefined);
    return 'shared';
  }
}
