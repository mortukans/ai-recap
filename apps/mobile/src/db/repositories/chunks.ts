/** Audio chunk repository (AI_RECAP_TECHNICAL_ARCHITECTURE.md §5.2 / §7). */
import type { AudioChunk, UploadStatus } from '@ai-recap/core';
import { asc, eq, sql } from 'drizzle-orm';
import { getDatabase } from '../client';
import { audioChunks } from '../schema';

type ChunkRow = typeof audioChunks.$inferSelect;

function toDomain(row: ChunkRow): AudioChunk {
  return {
    id: row.id,
    recapId: row.recapId,
    index: row.index,
    relativePath: row.relativePath,
    startOffset: row.startOffset,
    duration: row.duration,
    byteSize: row.byteSize,
    uploadStatus: row.uploadStatus as UploadStatus,
  };
}

/**
 * Add a chunk unless the recap already has one with this index. One statement, because the same chunk can
 * be registered from two places at once (a watch recording announced by an event while the launch /
 * foreground sweep finds it too); a second row would transcribe — and bill — the audio twice.
 */
export async function addChunk(c: AudioChunk): Promise<void> {
  await getDatabase().run(sql`
    INSERT INTO audio_chunks (id, recap_id, "index", relative_path, start_offset, duration, byte_size, upload_status)
    SELECT ${c.id}, ${c.recapId}, ${c.index}, ${c.relativePath}, ${c.startOffset}, ${c.duration}, ${c.byteSize}, ${c.uploadStatus}
    WHERE NOT EXISTS (SELECT 1 FROM audio_chunks WHERE recap_id = ${c.recapId} AND "index" = ${c.index})`);
}

export async function listChunks(recapId: string): Promise<AudioChunk[]> {
  const rows = await getDatabase()
    .select()
    .from(audioChunks)
    .where(eq(audioChunks.recapId, recapId))
    .orderBy(asc(audioChunks.index));
  return rows.map(toDomain);
}

/** Remove a recap's chunk rows (audio retention: transcript/recap stay, audio goes). */
export async function deleteChunks(recapId: string): Promise<void> {
  await getDatabase().delete(audioChunks).where(eq(audioChunks.recapId, recapId));
}

/** Replace a recap's chunk rows wholesale (used when a long chunk is split into shorter ones). */
export async function replaceChunks(recapId: string, chunks: AudioChunk[]): Promise<void> {
  const db = getDatabase();
  await db.delete(audioChunks).where(eq(audioChunks.recapId, recapId));
  if (chunks.length > 0) await db.insert(audioChunks).values(chunks);
}

export async function setChunkUploadStatus(chunkId: string, status: UploadStatus): Promise<void> {
  await getDatabase().update(audioChunks).set({ uploadStatus: status }).where(eq(audioChunks.id, chunkId));
}
