/**
 * Add calendar events to the device's built-in calendar by sharing an .ics file (no calendar
 * permission, no native module). iOS/Android show "Add to Calendar" in the share sheet; the event's
 * reminder (if set) travels along as a VALARM. One event → one file; "add all" exports the lot.
 */
import { type IcsEvent, buildIcs } from '@ai-recap/core';
import type { CalendarEvent } from '../../db';
import { exportTextFile, safeFilename } from '../share/shareService';

export const ICS = { mime: 'text/calendar', uti: 'com.apple.ical.ics' };

function toIcs(ev: CalendarEvent): IcsEvent {
  return {
    uid: `${ev.id}@airecap`,
    title: ev.title,
    startAt: ev.startAt,
    allDay: ev.allDay,
    description: ev.note || undefined,
    // Match the native path: default a timed event with no reminder to a 10-min-before alert.
    reminderMinutes: ev.reminderMinutes ?? (ev.allDay ? null : 10),
  };
}

/**
 * Share one event as an .ics so the user can add it (with its reminder) to their calendar. This is the
 * fallback for addEventToDeviceCalendar() when the native calendar module isn't present.
 */
export async function shareEventToCalendar(ev: CalendarEvent): Promise<void> {
  const ics = buildIcs([toIcs(ev)]);
  await exportTextFile(`${safeFilename(ev.title, 'event')}.ics`, ics, ICS.mime, ICS.uti);
}
