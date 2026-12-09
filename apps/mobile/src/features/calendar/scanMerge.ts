/**
 * Pure post-processing for the v5 date scan — no app imports, so it is unit-testable.
 *
 *  normalizeScan: model output → candidate dates (kinds filter, exact/vague, the "8 × 1 January" safety
 *                 net, same-day folding into the timed occasion).
 *  mergeScan:     a rescan keeps what the user already decided (added / dismissed rows stay exactly as
 *                 they are) and only brings in genuinely new dates as suggestions.
 */
import { consolidateEvents } from './consolidateEvents';
import { toInstant } from './resolveDate';

export type ScanKind = 'event' | 'deadline' | 'mention';

export interface RawScanDate {
  title?: unknown;
  kind?: unknown;
  confidence?: unknown;
  date?: unknown;
  time?: unknown;
  note?: unknown;
  location?: unknown;
  sourceText?: unknown;
  sourceOffsetSec?: unknown;
}

export interface ScanCandidate {
  title: string;
  type: ScanKind;
  confidence: 'exact' | 'vague';
  /** Epoch ms; 0 when vague. */
  startAt: number;
  allDay: boolean;
  note: string;
  sourceText: string;
  timestampRef: number | null;
}

/** Same-day exact dates without a time beyond this count are treated as invented (→ vague). */
export const SAME_DAY_UNTIMED_LIMIT = 3;
const TITLE_MAX = 60;

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function asKind(v: unknown): ScanKind {
  if (v === 'deadline') return 'deadline';
  if (v === 'date' || v === 'mention') return 'mention';
  return 'event';
}

export function dayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

export function normTitle(s: string): string {
  return s
    .toLowerCase()
    .replace(/[\s"'„“”«».,:;!?()-]+/g, ' ')
    .trim();
}

export function normalizeScan(raw: RawScanDate[], opts: { kinds: ScanKind[]; now?: number }): ScanCandidate[] {
  const now = opts.now ?? Date.now();
  const out: ScanCandidate[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    const title = str(r.title).slice(0, TITLE_MAX);
    if (!title) continue;
    const type = asKind(r.kind);
    if (!opts.kinds.includes(type)) continue;
    const location = str(r.location);
    const noteBase = str(r.note).slice(0, 280);
    const note = location && !noteBase.toLowerCase().includes(location.toLowerCase()) ? [noteBase, location].filter(Boolean).join(' · ') : noteBase;
    const offset = typeof r.sourceOffsetSec === 'number' && Number.isFinite(r.sourceOffsetSec) ? r.sourceOffsetSec : null;
    const instant = r.confidence === 'vague' ? null : toInstant(r.date, r.time, now);
    const cand: ScanCandidate = {
      title,
      type,
      confidence: instant ? 'exact' : 'vague',
      startAt: instant?.startAt ?? 0,
      allDay: instant?.allDay ?? true,
      note,
      sourceText: str(r.sourceText).slice(0, 140),
      timestampRef: offset,
    };
    const key = `${normTitle(title)}|${cand.confidence === 'exact' ? cand.startAt : 'vague'}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cand);
  }

  // Safety net: many untimed "exact" dates on the same day are almost always a model defaulting a
  // vague phrase ("no jaunā gada") to one date — demote them all to vague.
  const untimedByDay = new Map<string, number>();
  for (const c of out) if (c.confidence === 'exact' && c.allDay) untimedByDay.set(dayKey(c.startAt), (untimedByDay.get(dayKey(c.startAt)) ?? 0) + 1);
  for (const c of out) {
    if (c.confidence === 'exact' && c.allDay && (untimedByDay.get(dayKey(c.startAt)) ?? 0) > SAME_DAY_UNTIMED_LIMIT) {
      c.confidence = 'vague';
      c.startAt = 0;
    }
  }

  const exact = consolidateEvents(out.filter((c) => c.confidence === 'exact'));
  const vague = out.filter((c) => c.confidence === 'vague');
  return [...exact, ...vague];
}

export interface MergeableRow {
  title: string;
  startAt: number;
  confidence: 'exact' | 'vague';
  status: 'suggested' | 'added' | 'dismissed';
}

function matchKey(r: { title: string; startAt: number; confidence: 'exact' | 'vague' }): string {
  return `${normTitle(r.title)}|${r.confidence === 'exact' ? dayKey(r.startAt) : 'vague'}`;
}

/**
 * Rescan merge: keep every added/dismissed row untouched; drop old suggestions; add fresh candidates
 * that don't match a kept row (title + day). Returns the rows to keep and the candidates to insert.
 */
export function mergeScan<R extends MergeableRow, C extends { title: string; startAt: number; confidence: 'exact' | 'vague' }>(
  existing: R[],
  fresh: C[],
): { keep: R[]; insert: C[] } {
  const keep = existing.filter((r) => r.status !== 'suggested');
  const keys = new Set(keep.map(matchKey));
  // A vague row the user resolved to a real day still blocks the same vague phrase on rescan.
  const titles = new Set(keep.map((r) => normTitle(r.title)));
  const insert = fresh.filter((c) => !keys.has(matchKey(c)) && !(c.confidence === 'vague' && titles.has(normTitle(c.title))));
  return { keep, insert };
}

/** Latvian count form: 1, 21, 31 … (not 11) take the singular. */
export function lvSingular(n: number): boolean {
  return n % 10 === 1 && n % 100 !== 11;
}
