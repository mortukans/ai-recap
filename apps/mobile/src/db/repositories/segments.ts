/** Transcript segment repository. */
import type { TranscriptSegment } from '@ai-recap/core';
import { asc, eq, inArray } from 'drizzle-orm';
import { getDatabase } from '../client';
import { transcriptSegments } from '../schema';

type SegmentRow = typeof transcriptSegments.$inferSelect;

function toDomain(row: SegmentRow): TranscriptSegment {
  return {
    id: row.id,
    recapId: row.recapId,
    startTime: row.startTime,
    endTime: row.endTime,
    speakerLabel: row.speakerLabel,
    language: row.language,
    text: row.text,
  };
}

/** Rows per statement: SQLite allows 32766 values in one, i.e. ~4600 segments — a lively 5-hour meeting has more. */
const BATCH = 500;

/**
 * Replace the full transcript for a recap. The new rows are written before the old ones go, so a failed
 * write (storage full) leaves the previous transcript as it was.
 */
export async function replaceSegments(recapId: string, segments: TranscriptSegment[]): Promise<void> {
  const db = getDatabase();
  const remove = async (ids: string[]) => {
    for (let i = 0; i < ids.length; i += BATCH) {
      await db.delete(transcriptSegments).where(inArray(transcriptSegments.id, ids.slice(i, i + BATCH)));
    }
  };
  const old = await db.select({ id: transcriptSegments.id }).from(transcriptSegments).where(eq(transcriptSegments.recapId, recapId));
  try {
    for (let i = 0; i < segments.length; i += BATCH) await db.insert(transcriptSegments).values(segments.slice(i, i + BATCH));
  } catch (e) {
    await remove(segments.map((s) => s.id)).catch(() => undefined);
    throw e;
  }
  await remove(old.map((r) => r.id));
}

export async function listSegments(recapId: string): Promise<TranscriptSegment[]> {
  const rows = await getDatabase()
    .select()
    .from(transcriptSegments)
    .where(eq(transcriptSegments.recapId, recapId))
    .orderBy(asc(transcriptSegments.startTime));
  return rows.map(toDomain);
}
