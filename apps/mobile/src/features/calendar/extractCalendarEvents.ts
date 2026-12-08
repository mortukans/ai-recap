/**
 * Calendar extraction (beta). Turns one recap into concrete calendar events: appointments, deadlines
 * and dated references. The key job is resolving *relative* dates ("next Tuesday", "in two weeks",
 * "the 15th") to absolute dates — the main recap prompt has no date anchor, so we do it here against
 * the recap's own `startedAt`. Events are stored via calendarRepo; the recap is marked scanned so the
 * launch-time batch scan is idempotent.
 */
import {
  type RecapDocument,
  parseRecapDocument,
} from '@ai-recap/core';
import { DEFAULT_SUMMARY_MODEL, HOSTED_DEFAULT_TIER, getHostedLLMProvider, resolveLLMRoute } from '../../ai';
import type { LLMProvider } from '../../ai/types';
import { artifactsRepo, calendarRepo, recapsRepo, segmentsRepo } from '../../db';
import type { CalendarEvent } from '../../db';
import { newId } from '../../lib/ids';
import { reportHandledError } from '../../lib/crash';
import { getHostedSummaryChoice, getRecapModels, getSummaryModel } from '../../lib/prefs';
import { getEntitlements } from '../../purchases/entitlements';
import { consolidateEvents } from './consolidateEvents';
import { asEventType, toInstant } from './resolveDate';

const EXTRACT_SYSTEM = [
  'You extract real calendar events from a meeting recap for a personal calendar.',
  'You are given the date the meeting was RECORDED. Resolve relative dates to an absolute calendar date',
  'against that recording date: "tomorrow" = +1 day, "next Tuesday", "this Friday", "in two weeks",',
  '"end of the month", "the 15th" — all become a concrete YYYY-MM-DD. Prefer the nearest sensible future',
  'date when a weekday is named without a year.',
  'Create an event ONLY when the recap gives an EXPLICIT date, or a relative date reference that clearly',
  'resolves to one: appointments, meetings, calls, trips, deadlines, due dates, birthdays, renewals, or',
  'payments with a stated date.',
  'Do NOT create an event for a task, to-do, intention or reminder that has no stated date — an undated',
  'to-do is NOT a calendar event. NEVER assign the recording date to an item just because it has none; if',
  'no date was actually said, leave it out.',
  'Do NOT create events for recurring or habitual routines ("every morning", "daily", "each week") — a',
  'habit is not a single calendar date.',
  'ONE event per real-world occasion. When several tasks or items belong to the same occasion — e.g. a',
  'shopping list for one store visit ("today at 21:00 go to Depo, buy toilet paper, dog food and coffee")',
  '— create ONE event for the occasion (the visit, with its time) and list the items in its note. Never',
  'create one event per action item. Action items are given only as context: an action item becomes an',
  'event only when it has its own, separate deadline that is not already covered by another event.',
  'An errand or to-do that merely has to happen "today" with no time is not a calendar event.',
  'When unsure, OMIT. An empty list is the correct answer when nothing has an explicit date; never pad the',
  'list, and never output the same item twice.',
  'Classify each as "event" (something happening at a time) or "deadline" (something due by a date).',
  'Each title is a short noun phrase (max 8 words) in the language it was said in — e.g. "Dentist',
  'appointment", "Projekta deadline", "Flight to Riga". Never invent events that were not mentioned.',
  'Respond with ONLY a JSON object matching the provided schema. No markdown, no prose outside JSON.',
].join(' ');

const EXTRACT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['events'],
  properties: {
    events: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'date', 'time', 'type', 'note', 'timestampRef'],
        properties: {
          title: { type: 'string' },
          date: { type: 'string', description: 'Absolute date, YYYY-MM-DD' },
          time: { type: ['string', 'null'], description: '24h HH:MM when a specific time was said, else null' },
          type: { type: 'string', enum: ['event', 'deadline'] },
          note: { type: 'string', description: 'Optional short detail, may be empty' },
          timestampRef: { type: ['number', 'null'], description: 'Transcript second where mentioned, else null' },
        },
      },
    },
  },
} as const;

interface RawEvent {
  title?: unknown;
  date?: unknown;
  time?: unknown;
  type?: unknown;
  note?: unknown;
  timestampRef?: unknown;
}

/** Compact, distilled input for the model: the recap's structured facts (cheaper than the transcript). */
function renderDocInput(doc: RecapDocument): string {
  const parts: string[] = [];
  if (doc.summary) parts.push(`Summary:\n${doc.summary}`);
  if (doc.importantDates.length > 0) {
    parts.push(
      `Important dates mentioned:\n${doc.importantDates
        .map((d) => `- ${d.text}${d.date ? ` (${d.date})` : ''}${d.timestampRefs[0] != null ? ` [@${Math.round(d.timestampRefs[0])}s]` : ''}`)
        .join('\n')}`,
    );
  }
  if (doc.actionItems.length > 0) {
    parts.push(
      `Action items (context only — NOT events by themselves; see the rules):\n${doc.actionItems
        .map((a) => `- ${a.task}${a.owner ? ` (${a.owner})` : ''}${a.deadline ? ` — due ${a.deadline}` : ''}${a.timestampRefs[0] != null ? ` [@${Math.round(a.timestampRefs[0])}s]` : ''}`)
        .join('\n')}`,
    );
  }
  if (doc.decisions.length > 0) {
    parts.push(`Decisions:\n${doc.decisions.map((d) => `- ${d.text}`).join('\n')}`);
  }
  return parts.join('\n\n');
}

function latestDoc(contents: string[]): RecapDocument | null {
  for (const content of contents) {
    try {
      const doc = parseRecapDocument(JSON.parse(content));
      if (doc) return doc;
    } catch {
      /* skip malformed */
    }
  }
  return null;
}

export interface ExtractResult {
  /** Number of events written. */
  count: number;
  /** False when no LLM route was available or every attempt failed (recap left unscanned → retried later). */
  scanned: boolean;
  /** Set when the AI call itself failed (not a missing key) — the UI says "try again", not "add a key". */
  failed?: boolean;
}

/**
 * Extract and persist calendar events for one recap. Idempotent: replaces any existing events for the
 * recap and marks it scanned. Never throws for an LLM/parse failure — returns a zero result instead so
 * the batch scan keeps going; marks the recap scanned so a genuine "no dates" result isn't retried.
 */
export async function extractCalendarEvents(recapId: string, opts?: { signal?: AbortSignal }): Promise<ExtractResult> {
  const recap = await recapsRepo.getRecap(recapId);
  if (!recap) return { count: 0, scanned: false };

  // Same model the recap itself uses: the per-recap override first, then the Settings choice.
  const override = (await getRecapModels(recapId)).summaryModel;
  const route = await resolveLLMRoute(override ?? (await getSummaryModel()) ?? DEFAULT_SUMMARY_MODEL);
  if (!route) return { count: 0, scanned: false }; // no key / not Unlimited — leave unscanned, retry later

  // Prefer the already-distilled recap document; fall back to the raw transcript when there's no summary.
  const summaries = (await artifactsRepo.listArtifacts(recapId)).filter((a) => a.type === 'summary');
  const doc = latestDoc(summaries.map((a) => a.content));
  let body: string;
  if (doc) {
    body = renderDocInput(doc);
  } else {
    const segments = await segmentsRepo.listSegments(recapId);
    body = segments.map((s) => s.text).join(' ').slice(0, 8000);
  }
  if (!body.trim()) {
    await calendarRepo.replaceEventsForRecap(recapId, []);
    await calendarRepo.markScanned(recapId);
    return { count: 0, scanned: true };
  }

  const recordedOn = new Date(recap.startedAt);
  const weekday = (() => {
    try {
      return new Intl.DateTimeFormat('en-US', { weekday: 'long' }).format(recordedOn);
    } catch {
      return '';
    }
  })();
  const iso = `${recordedOn.getFullYear()}-${String(recordedOn.getMonth() + 1).padStart(2, '0')}-${String(recordedOn.getDate()).padStart(2, '0')}`;
  const userMsg = [
    `Recording date: ${weekday ? `${weekday}, ` : ''}${iso}`,
    recap.title ? `Meeting: ${recap.title}` : '',
    '',
    body,
  ]
    .filter((l) => l !== null && l !== undefined)
    .join('\n');

  // Attempts, in order: the user's route with the strict JSON schema; the same model without it (some
  // OpenRouter models reject `response_format: json_schema` — the prompt already demands JSON and the
  // parser below tolerates prose around it); and for BYOK, our hosted model as a last resort so a
  // provider-side problem with the user's model never blocks date scanning.
  const attempts: { provider: LLMProvider; model: string; schema: boolean }[] = [
    { provider: route.provider, model: route.model, schema: true },
    { provider: route.provider, model: route.model, schema: false },
  ];
  if (route.kind === 'byok') {
    const hostedModel = getEntitlements().unlimitedActive ? HOSTED_DEFAULT_TIER : await getHostedSummaryChoice();
    attempts.push({ provider: getHostedLLMProvider(), model: hostedModel, schema: true });
  }

  let text: string | null = null;
  let lastError: unknown = null;
  for (const a of attempts) {
    if (opts?.signal?.aborted) break;
    try {
      const result = await a.provider.generate({
        model: a.model,
        messages: [
          { role: 'system', content: EXTRACT_SYSTEM },
          { role: 'user', content: userMsg },
        ],
        ...(a.schema ? { responseJsonSchema: EXTRACT_SCHEMA } : {}),
        temperature: 0.1,
        signal: opts?.signal,
      });
      text = result.text;
      break;
    } catch (e) {
      lastError = e;
    }
  }
  if (text === null) {
    // Content-free: provider error text + model id only, so the real reason shows up in error_events.
    if (lastError && !opts?.signal?.aborted) reportHandledError(lastError, `calendar-scan ${route.kind} ${route.model}`);
    return { count: 0, scanned: false, failed: true }; // network/model error — retry on a later launch
  }

  let rawEvents: RawEvent[] = [];
  try {
    const trimmed = text.trim();
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    const json = start >= 0 && end > start ? trimmed.slice(start, end + 1) : trimmed;
    const parsed = JSON.parse(json) as { events?: unknown };
    if (Array.isArray(parsed.events)) rawEvents = parsed.events as RawEvent[];
  } catch {
    // Malformed JSON: treat as "scanned, nothing found" rather than retrying forever.
    await calendarRepo.replaceEventsForRecap(recapId, []);
    await calendarRepo.markScanned(recapId);
    return { count: 0, scanned: true };
  }

  const now = Date.now();
  const seen = new Set<string>();
  const events: CalendarEvent[] = [];
  for (const raw of rawEvents) {
    const title = typeof raw.title === 'string' ? raw.title.trim() : '';
    if (!title) continue;
    const instant = toInstant(raw.date, raw.time);
    if (!instant) continue;
    // De-dupe on normalised title (case + whitespace folded) + instant, so near-identical repeats of the
    // same thing on the same day collapse to one row.
    const normTitle = title.toLowerCase().replace(/\s+/g, ' ').trim();
    const key = `${normTitle}|${instant.startAt}`;
    if (seen.has(key)) continue;
    seen.add(key);
    events.push({
      id: newId(),
      recapId,
      title: title.slice(0, 140),
      startAt: instant.startAt,
      allDay: instant.allDay,
      type: asEventType(raw.type),
      note: typeof raw.note === 'string' ? raw.note.trim().slice(0, 280) : '',
      timestampRef: typeof raw.timestampRef === 'number' && Number.isFinite(raw.timestampRef) ? raw.timestampRef : null,
      reminderMinutes: null,
      createdAt: now,
    });
  }

  // Safety net for models that still list every to-do: fold same-day all-day items into the day's
  // timed occasion (see consolidateEvents).
  const finalEvents = consolidateEvents(events);
  await calendarRepo.replaceEventsForRecap(recapId, finalEvents);
  await calendarRepo.markScanned(recapId);
  return { count: finalEvents.length, scanned: true };
}
