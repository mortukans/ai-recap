import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { drizzle } from 'drizzle-orm/sql-js';
import initSqlJs, { type Database } from 'sql.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The real migrations on a real SQLite (sql.js), with SQLite's default: foreign keys NOT enforced — as in
// the app, where op-sqlite/SQLCipher is built without them and the client never switched them on.
const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('../client', () => ({ getDatabase: () => h.db }));

const { deleteOrphanedContent, deleteRecap, listRecapIds } = await import('./recaps');

const CONTENT = ['transcript_segments', 'generated_artifacts', 'chat_messages', 'attachments', 'recap_speakers', 'audio_chunks', 'calendar_events'];
let raw: Database;

const count = (table: string, recap: string) => Number(raw.exec(`SELECT count(*) FROM ${table} WHERE recap_id = '${recap}'`)[0]!.values[0]![0]);

function seed(id: string) {
  raw.run(`INSERT INTO recaps (id, started_at, created_at, updated_at) VALUES ('${id}', 1, 1, 1)`);
  raw.run(`INSERT INTO transcript_segments (id, recap_id, start_time, end_time, text) VALUES ('s-${id}', '${id}', 0, 1, 'secret')`);
  raw.run(`INSERT INTO generated_artifacts (id, recap_id, content, created_at) VALUES ('g-${id}', '${id}', 'secret', 1)`);
  raw.run(`INSERT INTO chat_messages (id, recap_id, content, created_at) VALUES ('m-${id}', '${id}', 'secret', 1)`);
  raw.run(`INSERT INTO attachments (id, recap_id, filename, mime_type, relative_path) VALUES ('a-${id}', '${id}', 'n', 't', '')`);
  raw.run(`INSERT INTO recap_speakers (id, recap_id, diarized_label) VALUES ('p-${id}', '${id}', 'Speaker 1')`);
  raw.run(`INSERT INTO audio_chunks (id, recap_id, "index", relative_path) VALUES ('c-${id}', '${id}', 1, 'x')`);
  raw.run(`INSERT INTO calendar_events (id, recap_id, start_at, created_at, status) VALUES ('e-${id}', '${id}', 1, 1, 'suggested')`);
}

beforeEach(async () => {
  raw = new (await initSqlJs()).Database();
  raw.run('PRAGMA foreign_keys = OFF');
  const dir = join(__dirname, '..', 'migrations');
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) {
    for (const stmt of readFileSync(join(dir, f), 'utf8').split('--> statement-breakpoint')) raw.run(stmt);
  }
  h.db = drizzle(raw);
});

describe('deleting a recap', () => {
  it('removes every trace of it and nothing of other recaps', async () => {
    seed('one');
    seed('two');
    await deleteRecap('one');
    expect(await listRecapIds()).toEqual(['two']);
    for (const t of CONTENT) {
      expect(count(t, 'one'), t).toBe(0);
      expect(count(t, 'two'), t).toBe(1);
    }
  });

  it('the launch sweep removes what earlier versions left behind, but keeps dates the user added', async () => {
    seed('old');
    seed('live');
    raw.run(`INSERT INTO calendar_events (id, recap_id, start_at, created_at, status) VALUES ('kept', 'old', 1, 1, 'added')`);
    raw.run(`INSERT INTO attachments (id, recap_id, filename, mime_type, relative_path) VALUES ('global', NULL, 'n', 't', '')`);
    raw.run(`DELETE FROM recaps WHERE id = 'old'`); // what deleting did before 1.5.4
    expect(count('transcript_segments', 'old')).toBe(1);
    await deleteOrphanedContent();
    for (const t of CONTENT) {
      expect(count(t, 'old'), t).toBe(t === 'calendar_events' ? 1 : 0);
      expect(count(t, 'live'), t).toBe(1);
    }
    expect(raw.exec(`SELECT count(*) FROM attachments WHERE id = 'global'`)[0]!.values[0]![0]).toBe(1);
  });
});
