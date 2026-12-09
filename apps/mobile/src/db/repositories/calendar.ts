/**
 * Calendar-event repository. Dates are derived from recaps by the calendar extractor
 * (features/calendar), never entered by hand, so the engine stays swappable like every other repo.
 *
 * v5 dates picker: a scan produces *suggestions*; a date reaches a calendar only when the user (or the
 * opt-in auto-add) adds it. `inApp` = shown in the Calendar tab, `iosEventId` = saved to the iPhone
 * calendar. Rows that existed before v5 were migrated to `added` + `inApp` (column defaults).
 */
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import { getDatabase } from '../client';
import { calendarEvents, recaps } from '../schema';

export type CalendarEventType = 'event' | 'deadline' | 'mention';
export type CalendarEventStatus = 'suggested' | 'added' | 'dismissed';
export type CalendarConfidence = 'exact' | 'vague';

export interface CalendarEvent {
  id: string;
  recapId: string;
  title: string;
  /** Resolved instant, epoch ms (local midnight for all-day). 0 for a vague date with no day picked. */
  startAt: number;
  allDay: boolean;
  type: CalendarEventType;
  note: string;
  timestampRef: number | null;
  /** Reminder lead time in minutes before the event (null = none, 0 = at the time). */
  reminderMinutes: number | null;
  status: CalendarEventStatus;
  inApp: boolean;
  iosEventId: string | null;
  confidence: CalendarConfidence;
  sourceText: string;
  createdAt: number;
}

type Row = typeof calendarEvents.$inferSelect;

function asStatus(v: string): CalendarEventStatus {
  return v === 'suggested' || v === 'dismissed' ? v : 'added';
}

function toDomain(row: Row): CalendarEvent {
  return {
    id: row.id,
    recapId: row.recapId,
    title: row.title,
    startAt: row.startAt,
    allDay: row.allDay,
    type: (row.type as CalendarEventType) ?? 'event',
    note: row.note,
    timestampRef: row.timestampRef,
    reminderMinutes: row.reminderMinutes ?? null,
    status: asStatus(row.status),
    inApp: row.inApp,
    iosEventId: row.iosEventId ?? null,
    confidence: row.confidence === 'vague' ? 'vague' : 'exact',
    sourceText: row.sourceText ?? '',
    createdAt: row.createdAt,
  };
}

/** Events shown in the Calendar tab (in-app ones), earliest first. */
export async function listEvents(): Promise<CalendarEvent[]> {
  const rows = await getDatabase()
    .select()
    .from(calendarEvents)
    .where(eq(calendarEvents.inApp, true))
    .orderBy(asc(calendarEvents.startAt));
  return rows.map(toDomain).filter((e) => e.status === 'added' && e.confidence === 'exact');
}

/** Every stored date for a recap (suggested, added and dismissed), earliest first. */
export async function listEventsForRecap(recapId: string): Promise<CalendarEvent[]> {
  const rows = await getDatabase()
    .select()
    .from(calendarEvents)
    .where(eq(calendarEvents.recapId, recapId))
    .orderBy(asc(calendarEvents.startAt));
  return rows.map(toDomain);
}

/** Replace a recap's rows atomically (the extractor merges first, then writes the result). */
export async function replaceEventsForRecap(recapId: string, events: CalendarEvent[]): Promise<void> {
  const db = getDatabase();
  await db.delete(calendarEvents).where(eq(calendarEvents.recapId, recapId));
  if (events.length > 0) await db.insert(calendarEvents).values(events);
}

/** Write back full rows (status / inApp / iosEventId / date changes) — used by add, undo and dismiss. */
export async function saveEvents(events: CalendarEvent[]): Promise<void> {
  const db = getDatabase();
  for (const e of events) {
    await db
      .update(calendarEvents)
      .set({
        title: e.title,
        startAt: e.startAt,
        allDay: e.allDay,
        type: e.type,
        note: e.note,
        reminderMinutes: e.reminderMinutes,
        status: e.status,
        inApp: e.inApp,
        iosEventId: e.iosEventId,
        confidence: e.confidence,
      })
      .where(eq(calendarEvents.id, e.id));
  }
}

export async function getEvents(ids: string[]): Promise<CalendarEvent[]> {
  if (ids.length === 0) return [];
  const rows = await getDatabase().select().from(calendarEvents).where(inArray(calendarEvents.id, ids));
  return rows.map(toDomain);
}

export async function setIosEventId(id: string, iosEventId: string | null): Promise<void> {
  await getDatabase().update(calendarEvents).set({ iosEventId }).where(eq(calendarEvents.id, id));
}

export async function deleteEvent(id: string): Promise<void> {
  await getDatabase().delete(calendarEvents).where(eq(calendarEvents.id, id));
}

/** Set (or clear, with null) the reminder lead time for one event. */
export async function setReminder(id: string, reminderMinutes: number | null): Promise<void> {
  await getDatabase().update(calendarEvents).set({ reminderMinutes }).where(eq(calendarEvents.id, id));
}

/** Mark a recap scanned (idempotency for the launch-time batch scan), whether or not events were found. */
export async function markScanned(recapId: string, at = Date.now()): Promise<void> {
  await getDatabase().update(recaps).set({ calendarScannedAt: at }).where(eq(recaps.id, recapId));
}

/** Ready recaps never scanned for dates, newest first — the backlog for scanAllRecaps(). */
export async function listUnscannedReadyRecapIds(limit = 50): Promise<string[]> {
  const rows = await getDatabase()
    .select({ id: recaps.id })
    .from(recaps)
    .where(and(eq(recaps.status, 'ready'), isNull(recaps.calendarScannedAt)))
    .orderBy(desc(recaps.startedAt))
    .limit(limit);
  return rows.map((r) => r.id);
}
