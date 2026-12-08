/**
 * Deterministic clean-up after the calendar extractor — pure, so it is unit-testable.
 *
 * Models like to emit one calendar entry per to-do ("buy coffee", "buy dog food" …) next to the one real
 * occasion they belong to ("Depo, 21:00"). A calendar wants the occasion, not the shopping list, so on
 * any day that has a timed event, every all-day item of that same day is folded into the earliest timed
 * event's note instead of becoming its own row.
 */
export interface ConsolidatableEvent {
  title: string;
  startAt: number;
  allDay: boolean;
  note: string;
}

const NOTE_MAX = 280;

function dayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function norm(s: string): string {
  return s.toLowerCase().replace(/[\s"'„“”«».,:;!?-]+/g, ' ').trim();
}

export function consolidateEvents<T extends ConsolidatableEvent>(events: T[]): T[] {
  // Earliest timed event per day = the anchor that same-day all-day items fold into.
  const anchors = new Map<string, T>();
  for (const e of events) {
    if (e.allDay) continue;
    const k = dayKey(e.startAt);
    const cur = anchors.get(k);
    if (!cur || e.startAt < cur.startAt) anchors.set(k, e);
  }
  if (anchors.size === 0) return events;

  const folded = new Map<T, string[]>();
  const out: T[] = [];
  for (const e of events) {
    const anchor = e.allDay ? anchors.get(dayKey(e.startAt)) : undefined;
    if (!anchor) {
      out.push(e);
      continue;
    }
    const list = folded.get(anchor) ?? [];
    list.push(e.title);
    folded.set(anchor, list);
  }

  return out.map((e) => {
    const extra = folded.get(e);
    if (!extra || extra.length === 0) return e;
    // Skip titles the note already mentions (models often list the items in the note themselves).
    const haystack = norm(`${e.title} ${e.note}`);
    const missing = extra.filter((t) => !haystack.includes(norm(t)));
    if (missing.length === 0) return e;
    const note = [e.note.trim(), missing.join('; ')].filter(Boolean).join(' — ').slice(0, NOTE_MAX);
    return { ...e, note };
  });
}
