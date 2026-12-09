/**
 * On-device SQLite schema (Drizzle) — the source of truth for all user content.
 * Mirrors AI_RECAP_TECHNICAL_ARCHITECTURE.md §5.2 and the domain models in `@ai-recap/core`.
 * Timestamps are epoch milliseconds. JSON columns hold small arrays/objects.
 */
import { sql } from 'drizzle-orm';
import { blob, index, integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const recaps = sqliteTable('recaps', {
  id: text('id').primaryKey(),
  title: text('title').notNull().default(''),
  startedAt: integer('started_at').notNull(),
  endedAt: integer('ended_at'),
  durationSeconds: real('duration_seconds').notNull().default(0),
  detectedLanguages: text('detected_languages', { mode: 'json' })
    .$type<string[]>()
    .notNull()
    .default(sql`'[]'`),
  status: text('status').notNull().default('recording'),
  presetId: text('preset_id'),
  contextId: text('context_id'),
  // When the calendar extractor last scanned this recap for dates (epoch ms, null = never). Drives the
  // idempotent launch-time batch scan (scanAllRecaps): null + ready → eligible. Not part of the Recap
  // domain model; owned by the calendar repository.
  calendarScannedAt: integer('calendar_scanned_at'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
}, (t) => ({
  byStarted: index('idx_recaps_started_at').on(t.startedAt), // library list orders by started_at
  byStatus: index('idx_recaps_status').on(t.status), // coordinator listByStatuses() runs this constantly
}));

/**
 * Calendar events extracted from a recap's recap/transcript (M-calendar, beta). One row per concrete
 * date mentioned — appointments, deadlines, dated references. `startAt` is the resolved instant (epoch
 * ms, local midnight when all-day); relative phrases ("next Tuesday") are resolved by the LLM against
 * the recap's `startedAt`. Deleting a recap cascades here.
 */
export const calendarEvents = sqliteTable('calendar_events', {
  id: text('id').primaryKey(),
  recapId: text('recap_id')
    .notNull()
    .references(() => recaps.id, { onDelete: 'cascade' }),
  title: text('title').notNull().default(''),
  /** Resolved instant, epoch ms. All-day events use local midnight of the date. */
  startAt: integer('start_at').notNull(),
  allDay: integer('all_day', { mode: 'boolean' }).notNull().default(true),
  /** 'event' | 'deadline' | 'mention' */
  type: text('type').notNull().default('event'),
  note: text('note').notNull().default(''),
  /** Seconds into the recording where it was mentioned (null = unknown), for tap-to-seek. */
  timestampRef: real('timestamp_ref'),
  /** Reminder lead time in minutes before the event (null = no reminder). Used as the VALARM when the
   * event is exported to the device calendar; 0 = at the time of the event. */
  reminderMinutes: integer('reminder_minutes'),
  /** v5 dates picker. 'suggested' = found by the scan, waiting for the user; 'added' = the user (or
   * auto-add) put it in a calendar; 'dismissed' = the user rejected it (kept so a rescan won't
   * resurrect it). Existing rows default to 'added' + inApp so nobody's calendar empties on update. */
  status: text('status').notNull().default('added'),
  /** Shown in the in-app Calendar tab. */
  inApp: integer('in_app', { mode: 'boolean' }).notNull().default(true),
  /** EventKit identifier once saved to the iPhone calendar (prevents duplicate writes). */
  iosEventId: text('ios_event_id'),
  /** 'exact' = a concrete day was said; 'vague' = no concrete day (start_at is 0 until the user picks one). */
  confidence: text('confidence').notNull().default('exact'),
  /** The quoted phrase from the recording, e.g. „Q1 sākumā”. */
  sourceText: text('source_text').notNull().default(''),
  createdAt: integer('created_at').notNull(),
}, (t) => ({
  byRecap: index('idx_calendar_recap').on(t.recapId),
  byStart: index('idx_calendar_start').on(t.startAt), // agenda orders by start_at
}));

export const audioChunks = sqliteTable('audio_chunks', {
  id: text('id').primaryKey(),
  recapId: text('recap_id')
    .notNull()
    .references(() => recaps.id, { onDelete: 'cascade' }),
  index: integer('index').notNull(),
  relativePath: text('relative_path').notNull(),
  startOffset: real('start_offset').notNull().default(0),
  duration: real('duration').notNull().default(0),
  byteSize: integer('byte_size').notNull().default(0),
  uploadStatus: text('upload_status').notNull().default('local'),
}, (t) => ({
  byRecap: index('idx_chunks_recap').on(t.recapId, t.index),
}));

export const transcriptSegments = sqliteTable('transcript_segments', {
  id: text('id').primaryKey(),
  recapId: text('recap_id')
    .notNull()
    .references(() => recaps.id, { onDelete: 'cascade' }),
  startTime: real('start_time').notNull(),
  endTime: real('end_time').notNull(),
  speakerLabel: text('speaker_label'),
  language: text('language'),
  text: text('text').notNull().default(''),
}, (t) => ({
  byRecap: index('idx_segments_recap').on(t.recapId, t.startTime), // listSegments(recapId) order by start_time
}));

export const contexts = sqliteTable('contexts', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  summary: text('summary').notNull().default(''),
  vocabulary: text('vocabulary', { mode: 'json' })
    .$type<string[]>()
    .notNull()
    .default(sql`'[]'`),
  instructions: text('instructions').notNull().default(''),
  isBuiltIn: integer('is_built_in', { mode: 'boolean' }).notNull().default(false),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const speakerProfiles = sqliteTable('speaker_profiles', {
  id: text('id').primaryKey(),
  displayName: text('display_name').notNull().default(''),
  voiceReferenceMetadata: blob('voice_reference_metadata'), // reserved; DISABLED in MVP
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const recapSpeakers = sqliteTable('recap_speakers', {
  id: text('id').primaryKey(),
  recapId: text('recap_id')
    .notNull()
    .references(() => recaps.id, { onDelete: 'cascade' }),
  diarizedLabel: text('diarized_label').notNull(),
  customDisplayName: text('custom_display_name'),
  speakerProfileId: text('speaker_profile_id'),
}, (t) => ({
  byRecap: index('idx_recap_speakers_recap').on(t.recapId),
}));

export const generatedArtifacts = sqliteTable('generated_artifacts', {
  id: text('id').primaryKey(),
  recapId: text('recap_id')
    .notNull()
    .references(() => recaps.id, { onDelete: 'cascade' }),
  type: text('type').notNull().default('summary'),
  model: text('model').notNull().default(''),
  promptVersion: text('prompt_version').notNull().default(''),
  contextVersion: text('context_version').notNull().default(''),
  /** JSON-serialized RecapDocument (stored as an opaque string; app owns (de)serialization). */
  content: text('content').notNull(),
  createdAt: integer('created_at').notNull(),
}, (t) => ({
  byRecap: index('idx_artifacts_recap').on(t.recapId, t.createdAt),
}));

export const attachments = sqliteTable('attachments', {
  id: text('id').primaryKey(),
  recapId: text('recap_id').references(() => recaps.id, { onDelete: 'cascade' }),
  filename: text('filename').notNull(),
  mimeType: text('mime_type').notNull(),
  relativePath: text('relative_path').notNull(),
  extractedText: text('extracted_text'),
  scope: text('scope').notNull().default('recap'),
}, (t) => ({
  byRecap: index('idx_attachments_recap').on(t.recapId),
}));

export const chatMessages = sqliteTable('chat_messages', {
  id: text('id').primaryKey(),
  recapId: text('recap_id')
    .notNull()
    .references(() => recaps.id, { onDelete: 'cascade' }),
  role: text('role').notNull().default('user'),
  content: text('content').notNull().default(''),
  citations: text('citations', { mode: 'json' }).$type<number[]>(),
  createdAt: integer('created_at').notNull(),
}, (t) => ({
  byRecap: index('idx_chat_recap').on(t.recapId, t.createdAt),
}));

export const usageRecords = sqliteTable('usage_records', {
  id: text('id').primaryKey(),
  recapId: text('recap_id'),
  recordingSeconds: real('recording_seconds').notNull().default(0),
  transcriptionSeconds: real('transcription_seconds').notNull().default(0),
  inputTokens: integer('input_tokens').notNull().default(0),
  outputTokens: integer('output_tokens').notNull().default(0),
  model: text('model').notNull().default(''),
  provider: text('provider').notNull().default(''),
  estimatedCostMicros: integer('estimated_cost_micros').notNull().default(0),
  occurredAt: integer('occurred_at').notNull(),
  syncedToBackend: integer('synced_to_backend', { mode: 'boolean' }).notNull().default(false),
}, (t) => ({
  byOccurred: index('idx_usage_occurred').on(t.occurredAt), // "usage this month" window
  bySynced: index('idx_usage_synced').on(t.syncedToBackend), // syncUsage() scans unsynced rows
}));

export const schema = {
  recaps,
  audioChunks,
  transcriptSegments,
  contexts,
  speakerProfiles,
  recapSpeakers,
  generatedArtifacts,
  attachments,
  chatMessages,
  usageRecords,
  calendarEvents,
};
