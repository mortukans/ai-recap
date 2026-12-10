/**
 * Date scan (v5 dates picker). Turns one recap into dated items — appointments, deadlines and other
 * planned dates — resolved against the recording's own date. Found dates are SUGGESTIONS: they reach a
 * calendar only when the user adds them (or the opt-in auto-add does). A rescan keeps everything the
 * user already added or dismissed and only brings in new dates (scanMerge.ts).
 */
import {
  type RecapDocument,
  parseRecapDocument,
} from '@ai-recap/core';
import { DEFAULT_SUMMARY_MODEL, getHostedLLMProvider, resolveLLMRoute } from '../../ai';
import type { LLMProvider } from '../../ai/types';
import { artifactsRepo, calendarRepo, recapsRepo, segmentsRepo } from '../../db';
import type { CalendarEvent } from '../../db';
import { getCalendarPrefs } from '../../lib/calendarPrefs';
import { reportHandledError } from '../../lib/crash';
import { newId } from '../../lib/ids';
import { getHostedSummaryChoice, getRecapModels, getSummaryModel } from '../../lib/prefs';
import { notifyCalendarDataChange, writeToIosNow } from './addDates';
import { getIosAccess } from './iosCalendar';
import { type RawScanDate, mergeScan, normalizeScan } from './scanMerge';

const EXTRACT_SYSTEM = [
  'You find the dates someone will plan around in a meeting recap, for a personal calendar.',
  'You are given the date, weekday, time and time zone the recording was MADE. Resolve every relative',
  'date against it: "tomorrow" = +1 day, "next Tuesday", "this Friday", "in two weeks", "end of the',
  'month", "the 15th", "rīt", "piektdien", "pēc nedēļas" — all become a concrete YYYY-MM-DD. Prefer the',
  'nearest sensible future date when a weekday is named without a year.',
  'ONLY PLANS COUNT: include a date only when someone will do something, or something will happen, on',
  'or by that day — appointments, meetings, calls, trips, deadlines, due dates, birthdays, renewals,',
  'payments. News, history, prices or rules "from the new year", past events and general remarks are',
  'NOT dates; leave them out (they belong in the summary, not the calendar).',
  'NEVER INVENT A DAY: when something is planned but no concrete day was said ("Q1 sākumā", "drīzumā",',
  '"next quarter"), return it with confidence "vague", date null, and the quoted phrase in sourceText.',
  'Never default a vague phrase to 1 January, to the recording date, or to any other made-up day.',
  'Do NOT create items for undated to-dos, habits or recurring routines ("every morning", "each week").',
  'ONE item per real-world occasion: when several tasks belong to one occasion (e.g. a shopping list for',
  'one store visit at 21:00) return ONE item for the occasion and list the tasks in its note. Action',
  'items are context only; one becomes a date only with its own separate deadline.',
  'kind: "event" (something happening at a time), "deadline" (something due by a date) or "date" (any',
  'other planned date, e.g. a birthday or renewal).',
  'title: a short name of the thing (max 6 words, ≤ 40 characters) in the language it was said in —',
  'e.g. "Budžeta pieprasījums finansēm", "Dentist appointment". Never a cut-off sentence.',
  'time: 24h HH:MM only when a time was said, else null (then allDay is true). note: one short helpful',
  'sentence, may be empty. location: a place when one was said, else null. sourceText: the exact phrase',
  'that gave the date. sourceOffsetSec: the transcript second where it was said, else null.',
  'When unsure, OMIT. An empty list is the correct answer when nothing is planned; never pad the list and',
  'never output the same item twice.',
  'Respond with ONLY a JSON object matching the provided schema. No markdown, no prose outside JSON.',
].join(' ');

const EXTRACT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['dates'],
  properties: {
    dates: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'kind', 'confidence', 'date', 'time', 'allDay', 'location', 'note', 'sourceText', 'sourceOffsetSec'],
        properties: {
          title: { type: 'string' },
          kind: { type: 'string', enum: ['event', 'deadline', 'date'] },
          confidence: { type: 'string', enum: ['exact', 'vague'] },
          date: { type: ['string', 'null'], description: 'Absolute date YYYY-MM-DD; null when vague' },
          time: { type: ['string', 'null'], description: '24h HH:MM when a specific time was said, else null' },
          allDay: { type: 'boolean' },
          location: { type: ['string', 'null'] },
          note: { type: 'string' },
          sourceText: { type: 'string' },
          sourceOffsetSec: { type: ['number', 'null'] },
        },
      },
    },
  },
} as const;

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
      `Action items (context only — NOT dates by themselves; see the rules):\n${doc.actionItems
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

/** "Recording made: Monday, 2026-12-07 14:05, time zone Europe/Riga". */
function referenceLine(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  let weekday = '';
  let zone = '';
  try {
    weekday = new Intl.DateTimeFormat('en-US', { weekday: 'long' }).format(d);
    zone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? '';
  } catch {
    /* ignore */
  }
  const iso = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return `Recording made: ${weekday ? `${weekday}, ` : ''}${iso}${zone ? `, time zone ${zone}` : ''}`;
}

export interface ExtractResult {
  /** Dates found for this recap (suggested + added, not dismissed). */
  count: number;
  /** False when no LLM route was available or every attempt failed (recap left unscanned → retried later). */
  scanned: boolean;
  /** Set when the AI call itself failed (not a missing key) — the UI says "try again", not "add a key". */
  failed?: boolean;
}

/**
 * Scan one recap for dates and merge the result into what is stored. Never throws for an LLM/parse
 * failure — returns a zero result so the batch scan keeps going.
 */
export async function extractCalendarEvents(recapId: string, opts?: { signal?: AbortSignal }): Promise<ExtractResult> {
  const recap = await recapsRepo.getRecap(recapId);
  if (!recap) return { count: 0, scanned: false };

  // Same model the recap itself uses: the per-recap override first, then the Settings choice.
  const override = await getRecapModels(recapId);
  const route = await resolveLLMRoute(override.summaryModel ?? (await getSummaryModel()) ?? DEFAULT_SUMMARY_MODEL, override.summaryChoice);
  if (!route) return { count: 0, scanned: false }; // no key / not Unlimited — leave unscanned, retry later

  const prefs = await getCalendarPrefs();
  const existing = await calendarRepo.listEventsForRecap(recapId);

  // Prefer the already-distilled recap document; fall back to the raw transcript when there's no summary.
  const summaries = (await artifactsRepo.listArtifacts(recapId)).filter((a) => a.type === 'summary');
  const doc = latestDoc(summaries.map((a) => a.content));
  let body: string;
  if (doc) {
    body = renderDocInput(doc);
  } else {
    const segments = await segmentsRepo.listSegments(recapId);
    body = segments.map((s) => `[@${Math.round(s.startTime)}s] ${s.text}`).join(' ').slice(0, 12000);
  }
  if (!body.trim()) {
    await calendarRepo.replaceEventsForRecap(recapId, existing.filter((e) => e.status !== 'suggested'));
    await calendarRepo.markScanned(recapId);
    return { count: existing.filter((e) => e.status === 'added').length, scanned: true };
  }

  const userMsg = [referenceLine(recap.startedAt), recap.title ? `Meeting: ${recap.title}` : '', '', body].join('\n');

  // Attempts, in order: the user's route with the strict JSON schema; the same model without it (some
  // OpenRouter models reject `response_format: json_schema` — the prompt already demands JSON and the
  // parser below tolerates prose around it); and for BYOK, our hosted model as a last resort so a
  // provider-side problem with the user's model never blocks date scanning.
  const attempts: { provider: LLMProvider; model: string; schema: boolean }[] = [
    { provider: route.provider, model: route.model, schema: true },
    { provider: route.provider, model: route.model, schema: false },
  ];
  if (route.kind === 'byok') {
    const hostedModel = override.summaryChoice ?? (await getHostedSummaryChoice());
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

  let raw: RawScanDate[] = [];
  try {
    const trimmed = text.trim();
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    const json = start >= 0 && end > start ? trimmed.slice(start, end + 1) : trimmed;
    const parsed = JSON.parse(json) as { dates?: unknown; events?: unknown };
    const list = Array.isArray(parsed.dates) ? parsed.dates : Array.isArray(parsed.events) ? parsed.events : [];
    raw = list as RawScanDate[];
  } catch {
    // Malformed JSON: treat as "scanned, nothing new" rather than retrying forever.
    raw = [];
  }

  const now = Date.now();
  const candidates = normalizeScan(raw, { kinds: prefs.scanKinds, now });
  const { keep, insert } = mergeScan(existing, candidates);
  const todayStart = new Date(new Date(now).setHours(0, 0, 0, 0)).getTime();
  const autoAdd = prefs.autoAdd !== 'no';
  const fresh: CalendarEvent[] = insert.map((c) => {
    const upcomingExact = c.confidence === 'exact' && c.startAt >= todayStart;
    return {
      id: newId(),
      recapId,
      title: c.title,
      startAt: c.startAt,
      allDay: c.allDay,
      type: c.type,
      note: c.note,
      timestampRef: c.timestampRef,
      reminderMinutes: c.allDay ? null : prefs.defaultReminderMinutes,
      status: autoAdd && upcomingExact ? 'added' : 'suggested',
      inApp: autoAdd && upcomingExact,
      iosEventId: null,
      confidence: c.confidence,
      sourceText: c.sourceText,
      createdAt: now,
    };
  });

  await calendarRepo.replaceEventsForRecap(recapId, [...keep, ...fresh]);
  await calendarRepo.markScanned(recapId);
  notifyCalendarDataChange();

  // Auto-add "Abi": write straight to the iPhone calendar — only with access already granted (a
  // background scan never shows a permission prompt).
  if (prefs.autoAdd === 'both' && prefs.iosEnabled) {
    const added = fresh.filter((e) => e.status === 'added').map((e) => e.id);
    if (added.length > 0 && (await getIosAccess()) === 'granted') void writeToIosNow(added);
  }

  return { count: [...keep, ...fresh].filter((e) => e.status !== 'dismissed').length, scanned: true };
}
