/**
 * Versioned prompt assembly (AI_RECAP_TECHNICAL_ARCHITECTURE.md §13, Product Plan §30).
 * Components: SYSTEM + USER CONTEXT + MEETING METADATA + TRANSCRIPT + RECAP TEMPLATE + OUTPUT SCHEMA.
 * `promptVersion` is stored with every generated artifact for reproducibility.
 */
import type { Context, TranscriptSegment } from '@ai-recap/core';
import { RECAP_DOCUMENT_JSON_SCHEMA, formatTimestamp } from '@ai-recap/core';

export const RECAP_PROMPT_VERSION = 'recap/2026-12-14.1';
export const CHAT_PROMPT_VERSION = 'chat/2026-09-10.1';

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface MeetingMeta {
  title?: string;
  detectedLanguages: string[];
  durationSeconds: number;
  speakers?: string[];
  /** When the meeting was recorded (epoch ms). Anchors relative dates ("next Tuesday") to real dates. */
  recordedAt?: number;
  /** Preferred recap output language, as an English name (e.g. "German"). The model still understands
   * any spoken language; this only controls the language the recap is written in. */
  recapLanguage?: string;
  /** Recap length from the user's recap settings; 'standard' (or absent) = the default behaviour. */
  recapLength?: 'short' | 'standard' | 'detailed';
}

export interface RecapPromptInput {
  /** Selected saved context (may be null). */
  context: Context | null;
  /** Preset/template instructions (from PRESET_DEFINITIONS or a custom template). */
  templateInstructions: string;
  meta: MeetingMeta;
  /** Full segments, or pre-reduced summary text for very long meetings (§ long-meeting strategy). */
  transcript: TranscriptSegment[] | string;
  /** Extra reusable context text (e.g. extracted attachment text). */
  extraContext?: string;
  /**
   * The transcript is condensed per-part notes of a long recording (see buildPartNotesMessages), not
   * the verbatim transcript. Their [mm:ss] / [h:mm:ss] markers still refer to the original audio.
   */
  transcriptIsNotes?: boolean;
}

const RECAP_SYSTEM = [
  'You are AI Recap, an assistant that turns meeting transcripts into a structured, reusable recap.',
  'The audio may be in any language and may mix languages (for example Latvian and English) within the',
  'same sentence; understand every language fluently and keep names and terms in their original language',
  'when that is how they were said.',
  'When the metadata gives a "Recap language", write the ENTIRE recap — every field — in that language,',
  'regardless of the spoken language; when it does not, write the recap in the meeting’s main language.',
  'Action items must be EXHAUSTIVE: every task, to-do, intention, promise or "we need to / I have to" mentioned',
  'becomes its own item, including short, informal or personal ones; never merge several into one item',
  'and never drop one because it seems minor. Count them before answering.',
  'Every factual claim in decisions, action items, and important dates MUST include timestampRefs:',
  'the transcript offsets in seconds where it was said, so the app can link back to the audio.',
  'The "title" must be a short, specific name for this recording (3–7 words, in the meeting’s main language):',
  'what it was about, e.g. "Q3 budget review with finance" — never generic like "Meeting" or "Recording".',
  'If a title was provided in the metadata, keep it unless it is empty or "(untitled)".',
  'When a recording date is given in the metadata, resolve every relative date — today, tomorrow, next',
  'Tuesday, this Friday, in two weeks, the 15th — to an absolute YYYY-MM-DD against that date, and use',
  'that for every "date" and "deadline" field. Never output a date in a different year than the',
  'recording unless the text explicitly says so.',
  'Put an entry in important dates ONLY when the transcript actually states a date for it. Never invent a',
  'date for an undated task, never stamp an item with the recording date just because it has no date, and',
  'never treat a recurring habit ("every morning", "every week") as a dated item. No duplicate dates.',
  'Important dates are OCCASIONS, not tasks: one entry per appointment, visit, call, trip or deadline.',
  'When several action items belong to one occasion (e.g. a shopping list for one store visit at 21:00),',
  'that is ONE important date (the visit), never one per item.',
  'When the metadata gives a "Recap length": short = a 2–3 sentence summary and only the decisions and',
  'action items that matter (fewer, tighter items; keep openQuestions and topics brief); standard = the',
  'normal recap; detailed = a longer summary (a few paragraphs) and more detail in every item.',
  'Respond with ONLY a JSON object matching the provided schema. No markdown, no prose outside JSON.',
].join(' ');

/** Recording date as "Monday, 2026-11-11" for the metadata block; empty when unknown. */
function renderRecordedAt(ms?: number): string {
  if (!ms) return '';
  const d = new Date(ms);
  const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  let weekday = '';
  try {
    weekday = new Intl.DateTimeFormat('en-US', { weekday: 'long' }).format(d);
  } catch {
    /* ignore */
  }
  return `\nRecording date: ${weekday ? `${weekday}, ` : ''}${iso}`;
}

function renderTranscript(transcript: TranscriptSegment[] | string): string {
  if (typeof transcript === 'string') return transcript;
  return transcript
    .map((s) => {
      const who = s.speakerLabel ? `${s.speakerLabel}: ` : '';
      return `[${formatTimestamp(s.startTime)}] ${who}${s.text}`;
    })
    .join('\n');
}

function renderContext(context: Context | null): string {
  if (!context) return '';
  const vocab = context.vocabulary.length > 0 ? `\nKnown terms:\n- ${context.vocabulary.join('\n- ')}` : '';
  return `Context: ${context.name}\n${context.summary}${vocab}\n${context.instructions}`.trim();
}

export function buildRecapMessages(input: RecapPromptInput): LlmMessage[] {
  const langs = input.meta.detectedLanguages.length > 0 ? input.meta.detectedLanguages.join(', ') : 'auto';
  const parts: string[] = [];

  const ctx = renderContext(input.context);
  if (ctx) parts.push(`# User context\n${ctx}`);
  if (input.extraContext && input.extraContext.trim()) parts.push(`# Additional context\n${input.extraContext.trim()}`);

  const recapLang = input.meta.recapLanguage ? `\nRecap language: ${input.meta.recapLanguage}` : '';
  const recapLength = input.meta.recapLength && input.meta.recapLength !== 'standard' ? `\nRecap length: ${input.meta.recapLength}` : '';
  parts.push(
    `# Meeting metadata\nTitle: ${input.meta.title ?? '(untitled)'}\nLanguages: ${langs}\nDuration (s): ${Math.round(
      input.meta.durationSeconds,
    )}${renderRecordedAt(input.meta.recordedAt)}${recapLang}${recapLength}`,
  );
  if (input.meta.speakers && input.meta.speakers.length > 0) {
    parts.push(`Speakers: ${input.meta.speakers.join(', ')}`);
  }

  parts.push(`# Recap template\n${input.templateInstructions}`);
  parts.push(`# Output JSON schema\n${JSON.stringify(RECAP_DOCUMENT_JSON_SCHEMA)}`);
  parts.push(
    input.transcriptIsNotes
      ? `# Transcript (condensed notes of a long recording, written part by part; every [time] marker is the\noriginal audio time — convert it to seconds for timestampRefs)\n${renderTranscript(input.transcript)}`
      : `# Transcript\n${renderTranscript(input.transcript)}`,
  );

  return [
    { role: 'system', content: RECAP_SYSTEM },
    { role: 'user', content: parts.join('\n\n') },
  ];
}

const CHAT_SYSTEM = [
  'You are AI Recap answering questions about one recorded meeting.',
  'Ground every answer in the transcript and provided context. If the answer is not in the material,',
  'say so plainly. When you state something from the meeting, cite the transcript time as [mm:ss].',
  'The meeting may mix Latvian and English; answer in the language the user asks in.',
].join(' ');

export interface ChatPromptInput {
  context: Context | null;
  meta: MeetingMeta;
  transcript: TranscriptSegment[] | string;
  history: LlmMessage[];
  question: string;
}

export function buildChatMessages(input: ChatPromptInput): LlmMessage[] {
  const grounding = [
    renderContext(input.context),
    `# Transcript\n${renderTranscript(input.transcript)}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  return [
    { role: 'system', content: `${CHAT_SYSTEM}\n\n${grounding}` },
    ...input.history,
    { role: 'user', content: input.question },
  ];
}

/* ── Long recordings: condense the transcript part by part, then recap the notes ─────────────────── */

export interface PartNotesInput {
  context: Context | null;
  /** 1-based part number and total, e.g. part 2 of 5. */
  part: number;
  parts: number;
  /** This part's transcript segments (times are the original audio times). */
  transcript: TranscriptSegment[];
  recordedAt?: number;
}

const PART_NOTES_SYSTEM = [
  'You are AI Recap. You receive ONE part of a long meeting transcript. Condense it into dense notes that',
  'a later step will turn into the final recap, so nothing important may be lost.',
  'Keep, each on its own line starting with the [time] marker of the transcript line it came from:',
  'every action item, task, promise or "we need to / I have to" (with who and any deadline); every',
  'decision; every date, time, deadline, appointment or event mentioned; every open question; key numbers,',
  'names, products and figures; and the main points of each discussion topic. Prefix the speaker when known.',
  'Copy [time] markers exactly as they appear in the transcript; never invent or shift times.',
  'Write in the language the meeting was spoken in; keep names and terms as said. Plain text lines only —',
  'no JSON, no headings, no commentary. Be concise: drop small talk and repetition, not substance.',
].join(' ');

export function buildPartNotesMessages(input: PartNotesInput): LlmMessage[] {
  const parts: string[] = [];
  const ctx = renderContext(input.context);
  if (ctx) parts.push(`# User context\n${ctx}`);
  parts.push(`# Part\nPart ${input.part} of ${input.parts}${renderRecordedAt(input.recordedAt)}`);
  parts.push(`# Transcript (this part)\n${renderTranscript(input.transcript)}`);
  return [
    { role: 'system', content: PART_NOTES_SYSTEM },
    { role: 'user', content: parts.join('\n\n') },
  ];
}

/**
 * Splits a transcript into consecutive parts of at most ~`maxChars` rendered characters (never splitting
 * a segment). One part when it already fits.
 */
export function splitTranscriptForNotes(transcript: TranscriptSegment[], maxChars: number): TranscriptSegment[][] {
  const out: TranscriptSegment[][] = [];
  let cur: TranscriptSegment[] = [];
  let size = 0;
  for (const s of transcript) {
    const len = s.text.length + (s.speakerLabel?.length ?? 0) + 12;
    if (cur.length > 0 && size + len > maxChars) {
      out.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(s);
    size += len;
  }
  if (cur.length > 0) out.push(cur);
  return out;
}

/** Rendered transcript length in characters (what the recap prompt would carry). */
export function renderedTranscriptLength(transcript: TranscriptSegment[] | string): number {
  return renderTranscript(transcript).length;
}
