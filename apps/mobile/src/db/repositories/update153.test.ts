import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { drizzle } from 'drizzle-orm/sql-js';
import initSqlJs, { type Database } from 'sql.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Updating from the live version, 1.5.3, on a real SQLite: its database (built by the migrations it shipped
// with), filled and partly deleted the way 1.5.3 did it, then what 1.5.4 runs at launch. Every table and
// every stored entry of the recaps that still exist must be byte-for-byte what it was.
const h = vi.hoisted(() => ({ db: null as unknown, prefs: new Map<string, string>(), onListed: null as null | (() => Promise<void>) }));
vi.mock('../client', () => ({ getDatabase: () => h.db }));
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getAllKeys: async () => {
      const keys = [...h.prefs.keys()];
      await h.onListed?.();
      return keys;
    },
    multiRemove: async (keys: string[]) => keys.forEach((k) => h.prefs.delete(k)),
  },
}));

const recapsRepo = await import('./recaps');
const chunksRepo = await import('./chunks');
const segmentsRepo = await import('./segments');
const { clearOrphanedRecapPrefs } = await import('../../lib/prefs');

/** Migrations 1.5.3 shipped with. 1.5.4 added none; a later one must be appended after the 1.5.3 data. */
const SHIPPED_153 = ['0000_sudden_blindfold', '0001_previous_professor_monster', '0002_whole_raider', '0003_legal_leopardon', '0004_confused_wong'];
const STATUSES = ['recording', 'recorded', 'waitingForNetwork', 'transcribing', 'transcribed', 'summarizing', 'ready', 'transcriptionFailed', 'summaryFailed'];
const PREFIXES = ['transcriptResume.', 'doneTasks.', 'recapModels.', 'transcriptionCoverage.'].map((p) => `airecap.pref.${p}`);
let raw: Database;

function fill(id: string, status = 'ready') {
  raw.run(`INSERT INTO recaps (id, title, started_at, status, created_at, updated_at) VALUES ('${id}', 'T ${id}', 1, '${status}', 1, 1)`);
  for (const n of [1, 2]) {
    raw.run(`INSERT INTO transcript_segments (id, recap_id, start_time, end_time, text) VALUES ('s${n}-${id}', '${id}', ${n}, 9, 'text')`);
    raw.run(`INSERT INTO audio_chunks (id, recap_id, "index", relative_path, duration) VALUES ('c${n}-${id}', '${id}', ${n}, 'chunks/${n}.m4a', 60)`);
    raw.run(`INSERT INTO generated_artifacts (id, recap_id, content, created_at) VALUES ('g${n}-${id}', '${id}', '{}', ${n})`);
    raw.run(`INSERT INTO chat_messages (id, recap_id, content, created_at) VALUES ('m${n}-${id}', '${id}', 'q', ${n})`);
  }
  raw.run(`INSERT INTO attachments (id, recap_id, filename, mime_type, relative_path, extracted_text) VALUES ('a-${id}', '${id}', 'notes.txt', 'text/plain', 'inline', 'n')`);
  raw.run(`INSERT INTO recap_speakers (id, recap_id, diarized_label, custom_display_name) VALUES ('p-${id}', '${id}', 'Speaker 1', 'Anna')`);
  for (const s of ['suggested', 'added', 'dismissed']) raw.run(`INSERT INTO calendar_events (id, recap_id, start_at, created_at, status) VALUES ('e-${s}-${id}', '${id}', 1, 1, '${s}')`);
  raw.run(`INSERT INTO usage_records (id, recap_id, occurred_at) VALUES ('u-${id}', '${id}', 1)`);
  for (const p of PREFIXES) h.prefs.set(p + id, id);
}

/** Every row of every table, except those of the given recaps. */
function dump(except: string[]) {
  const tables = raw.exec(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`)[0]!.values.map((v) => String(v[0]));
  return tables.map((t) => {
    const r = raw.exec(`SELECT * FROM "${t}" ORDER BY 1`)[0];
    return [t, (r?.values ?? []).filter((v) => !except.some((id) => v.some((c) => typeof c === 'string' && (c === id || c.endsWith(`-${id}`)))))];
  });
}

beforeEach(async () => {
  h.prefs.clear();
  h.onListed = null;
  raw = new (await initSqlJs()).Database();
  for (const f of SHIPPED_153) {
    for (const stmt of readFileSync(join(__dirname, '..', 'migrations', `${f}.sql`), 'utf8').split('--> statement-breakpoint')) raw.run(stmt);
  }
  h.db = drizzle(raw);
});

describe('update from 1.5.3', () => {
  it('the clean-up removes only what deleted recaps left behind; recaps in every state keep everything', async () => {
    STATUSES.forEach((s) => fill(`live_${s}`, s));
    fill('gone1');
    fill('gone2', 'transcriptionFailed');
    raw.run(`DELETE FROM recaps WHERE id IN ('gone1', 'gone2')`); // all 1.5.3's delete did
    raw.run(`INSERT INTO contexts (id, name, created_at, updated_at) VALUES ('ctx', 'Mine', 1, 1)`);
    raw.run(`INSERT INTO speaker_profiles (id, display_name, created_at, updated_at) VALUES ('sp', 'Anna', 1, 1)`);
    raw.run(`INSERT INTO attachments (id, recap_id, filename, mime_type, relative_path) VALUES ('shared', NULL, 'n', 't', '')`);
    h.prefs.set('airecap.pref.summaryModel', 'x');
    const before = dump(['gone1', 'gone2']);
    const prefsBefore = [...h.prefs].filter(([k]) => !/gone\d$/.test(k));

    for (let launch = 0; launch < 2; launch++) {
      await recapsRepo.deleteOrphanedContent();
      await clearOrphanedRecapPrefs(recapsRepo.listRecapIds);
      expect(dump(['gone1', 'gone2'])).toEqual(before);
      expect([...h.prefs]).toEqual(prefsBefore);
    }
    const left = raw.exec(`SELECT id FROM transcript_segments WHERE recap_id LIKE 'gone%' UNION SELECT id FROM generated_artifacts WHERE recap_id LIKE 'gone%' UNION SELECT id FROM chat_messages WHERE recap_id LIKE 'gone%' UNION SELECT id FROM calendar_events WHERE recap_id LIKE 'gone%' ORDER BY 1`)[0]!.values.flat();
    expect(left).toEqual(['e-added-gone1', 'e-added-gone2']); // dates the user put in the calendar stay
  });

  it('a database without any deleted recap, and an empty one, are not touched', async () => {
    const empty = dump([]);
    await recapsRepo.deleteOrphanedContent();
    expect(dump([])).toEqual(empty);
    fill('only');
    const before = dump([]);
    await recapsRepo.deleteOrphanedContent();
    expect(dump([])).toEqual(before);
  });

  it('a recording started while the clean-up runs keeps its entries', async () => {
    fill('old');
    h.onListed = async () => fill('new', 'recording'); // lands between the two lists
    await clearOrphanedRecapPrefs(recapsRepo.listRecapIds);
    for (const p of PREFIXES) expect(h.prefs.get(p + 'new'), p).toBe('new');
    for (const p of PREFIXES) expect(h.prefs.get(p + 'old'), p).toBe('old');
  });
});

describe('chunks and transcripts on a real database', () => {
  const chunk = (id: string, index: number) => ({ id, recapId: 'r', index, relativePath: `chunks/${index}.m4a`, startOffset: 0, duration: 60, byteSize: 5, uploadStatus: 'local' as const });
  const seg = (i: number, v: string) => ({ id: `${v}${i}`, recapId: 'r', startTime: i, endTime: i + 1, speakerLabel: null, language: null, text: v });

  it('the same chunk registered twice (event + sweep) is one row: it is transcribed and billed once', async () => {
    await Promise.all([chunksRepo.addChunk(chunk('x', 1)), chunksRepo.addChunk(chunk('y', 1)), chunksRepo.addChunk(chunk('z', 2))]);
    const rows = await chunksRepo.listChunks('r');
    expect(rows).toEqual([chunk('x', 1), chunk('z', 2)]);
  });

  it('a 5-hour meeting with 6000 utterances can be saved, and replaced', async () => {
    await segmentsRepo.replaceSegments('r', Array.from({ length: 6000 }, (_, i) => seg(i, 'a')));
    await segmentsRepo.replaceSegments('r', Array.from({ length: 5000 }, (_, i) => seg(i, 'b')));
    const rows = await segmentsRepo.listSegments('r');
    expect(rows).toHaveLength(5000);
    expect(new Set(rows.map((s) => s.text))).toEqual(new Set(['b']));
  });

  it('a transcript that cannot be saved leaves the previous one in place', async () => {
    await segmentsRepo.replaceSegments('r', [seg(1, 'a'), seg(2, 'a')]);
    raw.run(`CREATE TRIGGER full BEFORE INSERT ON transcript_segments WHEN NEW.start_time > 700 BEGIN SELECT RAISE(FAIL, 'database or disk is full'); END`);
    await expect(segmentsRepo.replaceSegments('r', Array.from({ length: 900 }, (_, i) => seg(i, 'b')))).rejects.toThrow();
    expect((await segmentsRepo.listSegments('r')).map((s) => s.id)).toEqual(['a1', 'a2']);
  });
});
