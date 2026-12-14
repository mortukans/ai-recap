/**
 * Recap generation service (MVP task M3-3). Transcript + context → structured RecapDocument, stored as
 * a GeneratedArtifact. Regeneration with a different context yields a new artifact (Product Plan §34).
 */
import {
  AiRecapError,
  type Context,
  type GeneratedArtifact,
  RECAP_DOCUMENT_JSON_SCHEMA,
  type RecapDocument,
  type TranscriptSegment,
  parseRecapDocument,
} from '@ai-recap/core';
import {
  RECAP_PROMPT_VERSION,
  buildPartNotesMessages,
  buildRecapMessages,
  renderedTranscriptLength,
  splitTranscriptForNotes,
} from '@ai-recap/prompts';
import { artifactsRepo, usageRepo } from '../../db';
import { newId } from '../../lib/ids';
import type { LLMProvider, LlmResult } from '../types';

export interface GenerateRecapInput {
  recapId: string;
  meta: { title?: string; detectedLanguages: string[]; durationSeconds: number; speakers?: string[]; recordedAt?: number; recapLanguage?: string; recapLength?: 'short' | 'standard' | 'detailed' };
  context: Context | null;
  transcript: TranscriptSegment[] | string;
  provider: LLMProvider;
  model: string;
  extraContext?: string;
  /** Cancels the model call when the user force-stops processing. */
  signal?: AbortSignal;
}

/** Extract a JSON object from model output, tolerating ```json fences or surrounding prose. */
function extractJson(text: string): unknown {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

/**
 * Long recordings (up to 300 min): above this many transcript characters (~70–90 min of speech) the
 * recap is written in two steps — each part of the transcript is condensed to notes, then one recap is
 * written from the notes. One giant call loses detail in the middle, can exceed smaller models' context
 * windows, and risks the server's 150 s limit.
 */
export const LONG_TRANSCRIPT_CHARS = 60_000;
/** Size of one part in the long-recording path (~45 min of speech). */
export const PART_MAX_CHARS = 40_000;
/** Parts condensed at the same time. */
const PART_CONCURRENCY = 3;

type Usage = NonNullable<LlmResult['usage']>;

function addUsage(a: Usage | undefined, b: LlmResult['usage']): Usage | undefined {
  if (!b) return a;
  if (!a) return { ...b };
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    costMicros: (a.costMicros ?? 0) + (b.costMicros ?? 0),
  };
}

/** Condenses a long transcript part by part. Returns the joined notes and the summed usage. */
async function condenseLongTranscript(
  input: GenerateRecapInput,
  transcript: TranscriptSegment[],
): Promise<{ notes: string; usage: Usage | undefined }> {
  const chunks = splitTranscriptForNotes(transcript, PART_MAX_CHARS);
  const results: string[] = new Array(chunks.length);
  let usage: Usage | undefined;
  let next = 0;
  const worker = async () => {
    while (next < chunks.length) {
      const i = next++;
      const r = await input.provider.generate({
        model: input.model,
        messages: buildPartNotesMessages({
          context: input.context,
          part: i + 1,
          parts: chunks.length,
          transcript: chunks[i]!,
          recordedAt: input.meta.recordedAt,
        }),
        temperature: 0.2,
        maxOutputTokens: 4000,
        signal: input.signal,
      });
      usage = addUsage(usage, r.usage);
      results[i] = `## Part ${i + 1} of ${chunks.length}\n${r.text.trim()}`;
    }
  };
  await Promise.all(Array.from({ length: Math.min(PART_CONCURRENCY, chunks.length) }, worker));
  return { notes: results.join('\n\n'), usage };
}

export async function generateRecap(
  input: GenerateRecapInput,
): Promise<{ artifact: GeneratedArtifact; doc: RecapDocument }> {
  let transcript = input.transcript;
  let transcriptIsNotes = false;
  let partsUsage: Usage | undefined;
  if (Array.isArray(transcript) && renderedTranscriptLength(transcript) > LONG_TRANSCRIPT_CHARS) {
    const condensed = await condenseLongTranscript(input, transcript);
    transcript = condensed.notes;
    transcriptIsNotes = true;
    partsUsage = condensed.usage;
  }

  const messages = buildRecapMessages({
    context: input.context,
    templateInstructions: input.context?.instructions ?? '',
    meta: input.meta,
    transcript,
    extraContext: input.extraContext,
    transcriptIsNotes,
  });

  const result = await input.provider.generate({
    model: input.model,
    messages,
    responseJsonSchema: RECAP_DOCUMENT_JSON_SCHEMA,
    temperature: 0.3,
    signal: input.signal,
  });

  const doc = parseRecapDocument(extractJson(result.text));
  if (!doc) {
    throw new AiRecapError({
      code: 'llm/invalid-json',
      message: 'The model did not return a valid recap. Try again or pick a different model.',
      retryable: true,
    });
  }

  const artifact: GeneratedArtifact = {
    id: newId(),
    recapId: input.recapId,
    type: 'summary',
    model: result.model,
    promptVersion: RECAP_PROMPT_VERSION,
    contextVersion: input.context?.id ?? 'none',
    content: JSON.stringify(doc),
    createdAt: Date.now(),
  };
  await artifactsRepo.addArtifact(artifact);
  const totalUsage = addUsage(partsUsage, result.usage);
  // Usage accounting (M5-5): tokens + model, never content. Mirrored to the backend by syncUsage().
  await usageRepo
    .addUsage({
      id: newId(),
      recapId: input.recapId,
      recordingSeconds: 0,
      transcriptionSeconds: 0,
      inputTokens: totalUsage?.inputTokens ?? 0,
      outputTokens: totalUsage?.outputTokens ?? 0,
      model: result.model,
      provider: input.provider.name,
      estimatedCostMicros: totalUsage?.costMicros ?? 0,
      occurredAt: Date.now(),
      syncedToBackend: false,
    })
    .catch(() => undefined);
  return { artifact, doc };
}
