/**
 * Web database — used ONLY by the web build, which exists for automated screenshots
 * (apps/mobile/scripts/screens). Metro picks this file instead of client.ts when bundling for web;
 * iOS/Android always use the encrypted op-sqlite database in client.ts.
 *
 * An in-memory SQLite (sql.js, WebAssembly) with the SAME bundled migrations as the native app, wrapped
 * by Drizzle — so every repository and screen runs unchanged. Nothing persists between page loads.
 * sql.js is served from /sql-wasm.js (copied into public/ by scripts/screens/serve-web.mjs), not
 * bundled, so the native bundle never contains it.
 */
import { drizzle } from 'drizzle-orm/sql-js';
import type { Database as SqlJsDatabase, SqlJsStatic } from 'sql.js';

import migrations from './migrations/migrations';
import { schema } from './schema';

let dbSingleton: ReturnType<typeof drizzle<typeof schema>> | null = null;

type InitSqlJs = (config: { locateFile: (file: string) => string }) => Promise<SqlJsStatic>;

async function loadSqlJs(): Promise<SqlJsStatic> {
  const w = window as unknown as { initSqlJs?: InitSqlJs };
  if (!w.initSqlJs) {
    await new Promise<void>((resolve, reject) => {
      const s = document.createElement('script');
      s.src = '/sql-wasm.js';
      s.onload = () => resolve();
      s.onerror = () => reject(new Error('/sql-wasm.js not found — start the web build with scripts/screens/serve-web.mjs'));
      document.head.appendChild(s);
    });
  }
  return w.initSqlJs!({ locateFile: (file) => `/${file}` });
}

/** Apply the bundled Drizzle migrations (same files the native migrator uses). */
function migrate(sqlite: SqlJsDatabase): void {
  const { journal, migrations: files } = migrations as unknown as {
    journal: { entries: { idx: number }[] };
    migrations: Record<string, string>;
  };
  for (const entry of journal.entries) {
    const sql = files[`m${String(entry.idx).padStart(4, '0')}`] ?? '';
    for (const statement of sql.split('--> statement-breakpoint')) {
      if (statement.trim()) sqlite.run(statement);
    }
  }
}

export async function initDatabase() {
  if (dbSingleton) return dbSingleton;
  const SQL = await loadSqlJs();
  const sqlite = new SQL.Database();
  migrate(sqlite);
  dbSingleton = drizzle(sqlite, { schema });
  return dbSingleton;
}

export function getDatabase() {
  if (!dbSingleton) throw new Error('Database not initialized. Call initDatabase() during app bootstrap.');
  return dbSingleton;
}

export type Database = ReturnType<typeof getDatabase>;
