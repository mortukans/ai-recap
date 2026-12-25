/**
 * Recap repository. All feature code goes through repositories — never raw Drizzle — so the storage
 * engine stays swappable (AI_RECAP_TECHNICAL_ARCHITECTURE.md §5.1).
 */
import type { Recap, RecapStatus } from '@ai-recap/core';
import { and, count, desc, eq, gte, inArray, like, ne, notInArray } from 'drizzle-orm';
import { getDatabase } from '../client';
import { attachments, audioChunks, calendarEvents, chatMessages, generatedArtifacts, recapSpeakers, recaps, transcriptSegments } from '../schema';

type RecapRow = typeof recaps.$inferSelect;

function toDomain(row: RecapRow): Recap {
  return {
    id: row.id,
    title: row.title,
    startedAt: row.startedAt,
    endedAt: row.endedAt,
    durationSeconds: row.durationSeconds,
    detectedLanguages: row.detectedLanguages,
    status: row.status as RecapStatus,
    presetId: row.presetId,
    contextId: row.contextId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function createRecap(recap: Recap): Promise<void> {
  await getDatabase().insert(recaps).values(recap);
}

export async function getRecap(id: string): Promise<Recap | null> {
  const rows = await getDatabase().select().from(recaps).where(eq(recaps.id, id)).limit(1);
  const row = rows.at(0);
  return row ? toDomain(row) : null;
}

export interface RecapPageParams {
  offset?: number;
  limit?: number;
  query?: string;
}

export async function pageRecaps({ offset = 0, limit = 50, query }: RecapPageParams = {}): Promise<Recap[]> {
  const db = getDatabase();
  const base = db.select().from(recaps).orderBy(desc(recaps.startedAt)).limit(limit).offset(offset);
  const rows = query && query.trim().length > 0
    ? await db
        .select()
        .from(recaps)
        .where(like(recaps.title, `%${query.trim()}%`))
        .orderBy(desc(recaps.startedAt))
        .limit(limit)
        .offset(offset)
    : await base;
  return rows.map(toDomain);
}

/** Count recaps started at or after `since` (for Free weekly-quota enforcement). */
export async function countStartedSince(since: number): Promise<number> {
  const rows = await getDatabase()
    .select({ n: count() })
    .from(recaps)
    .where(gte(recaps.startedAt, since));
  return rows.at(0)?.n ?? 0;
}

/** Recap statuses that do NOT count against the Free weekly quota (a run that failed is "free"). */
const QUOTA_FAILED_STATUSES: RecapStatus[] = ['transcriptionFailed', 'summaryFailed', 'uploadFailed'];

/**
 * Count recaps started at or after `since` that haven't failed — the Free weekly quota. In-progress and
 * completed recaps count; FAILED recaps are excluded and CANCELED recordings are already deleted, so a
 * slot is only spent on a recording that actually produces (or is producing) a recap. Regenerating an
 * existing recap doesn't add a row, so it never costs a slot.
 */
export async function countNonFailedSince(since: number): Promise<number> {
  const rows = await getDatabase()
    .select({ n: count() })
    .from(recaps)
    .where(and(gte(recaps.startedAt, since), notInArray(recaps.status, QUOTA_FAILED_STATUSES)));
  return rows.at(0)?.n ?? 0;
}

export async function listByStatuses(statuses: RecapStatus[]): Promise<Recap[]> {
  if (statuses.length === 0) return [];
  const rows = await getDatabase()
    .select()
    .from(recaps)
    .where(inArray(recaps.status, statuses))
    .orderBy(desc(recaps.startedAt));
  return rows.map(toDomain);
}

export async function updateRecapStatus(id: string, status: RecapStatus): Promise<void> {
  await getDatabase()
    .update(recaps)
    .set({ status, updatedAt: Date.now() })
    .where(eq(recaps.id, id));
}

export async function updateRecap(id: string, patch: Partial<Omit<Recap, 'id' | 'createdAt'>>): Promise<void> {
  await getDatabase()
    .update(recaps)
    .set({ ...patch, updatedAt: Date.now() })
    .where(eq(recaps.id, id));
}

/** Tables holding a recap's content, by recap_id. */
const RECAP_CONTENT = [transcriptSegments, generatedArtifacts, chatMessages, attachments, recapSpeakers, audioChunks, calendarEvents] as const;

/**
 * Delete a recap and everything made from it. The schema declares ON DELETE CASCADE, but SQLite only
 * honours that with `PRAGMA foreign_keys = ON`, which this database never set — so the content is deleted
 * explicitly. The recap row goes first: if the app dies in between, deleteOrphanedContent() finishes it.
 */
export async function deleteRecap(id: string): Promise<void> {
  const db = getDatabase();
  await db.delete(recaps).where(eq(recaps.id, id));
  for (const table of RECAP_CONTENT) await db.delete(table).where(eq(table.recapId, id));
}

/**
 * Remove content whose recap is gone (left behind by deletes before 1.5.4, or by a delete cut short).
 * Dates the user had added to the in-app calendar are kept: an update must not empty anyone's calendar.
 */
export async function deleteOrphanedContent(): Promise<void> {
  const db = getDatabase();
  for (const table of RECAP_CONTENT) {
    const orphaned = notInArray(table.recapId, db.select({ id: recaps.id }).from(recaps));
    await db.delete(table).where(table === calendarEvents ? and(orphaned, ne(calendarEvents.status, 'added')) : orphaned);
  }
}

export async function listRecapIds(): Promise<string[]> {
  return (await getDatabase().select({ id: recaps.id }).from(recaps)).map((r) => r.id);
}
