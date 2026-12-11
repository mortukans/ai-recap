/**
 * Re-transcribe a recap (all plans), keeping every transcript version as a `transcript` artifact so
 * outputs can be compared and an older version re-activated.
 */
import type { GeneratedArtifact, TranscriptSegment } from '@ai-recap/core';
import { AiRecapError } from '@ai-recap/core';

import { DEFAULT_TRANSCRIPTION_MODEL, SmartTranscriber } from '../../ai';
import { artifactsRepo, chunksRepo, recapsRepo, segmentsRepo } from '../../db';
import { newId } from '../../lib/ids';
import { getHostedTranscriptionChoice, getRecapModels, getRecordingLanguage, getTranscriptionModel } from '../../lib/prefs';
import { clearResume } from './transcriptResume';
import { getActiveOpenRouterKey } from '../../security/activeKey';

export interface TranscriptVersion {
  artifact: GeneratedArtifact;
  segments: TranscriptSegment[];
  language: string | null;
}

export function parseTranscriptArtifact(a: GeneratedArtifact): TranscriptVersion {
  try {
    const parsed = JSON.parse(a.content) as { segments?: TranscriptSegment[]; language?: string | null };
    return { artifact: a, segments: parsed.segments ?? [], language: parsed.language ?? null };
  } catch {
    return { artifact: a, segments: [], language: null };
  }
}

export async function listTranscriptVersions(recapId: string): Promise<TranscriptVersion[]> {
  return (await artifactsRepo.listArtifacts(recapId)).filter((a) => a.type === 'transcript').map(parseTranscriptArtifact);
}

async function archive(recapId: string, segments: TranscriptSegment[], model: string, language: string | null): Promise<GeneratedArtifact> {
  const artifact: GeneratedArtifact = {
    id: newId(),
    recapId,
    type: 'transcript',
    model,
    promptVersion: '',
    contextVersion: '',
    content: JSON.stringify({ segments, language }),
    createdAt: Date.now(),
  };
  await artifactsRepo.addArtifact(artifact);
  return artifact;
}

/** Make an archived transcript version the live transcript (used by the recap + chat). */
export async function activateTranscriptVersion(recapId: string, version: TranscriptVersion): Promise<void> {
  const segments = version.segments.map((s) => ({ ...s, id: newId(), recapId }));
  await segmentsRepo.replaceSegments(recapId, segments);
  if (version.language) await recapsRepo.updateRecap(recapId, { detectedLanguages: [version.language] });
}

/** Label stored with a transcript version: the BYOK model id, or "hosted:<choice>" for our models. */
async function currentTranscriptionLabel(recapId: string): Promise<string> {
  const override = await getRecapModels(recapId);
  if ((await getActiveOpenRouterKey()) !== null) return override.transcriptionModel ?? (await getTranscriptionModel()) ?? DEFAULT_TRANSCRIPTION_MODEL;
  return `hosted:${override.transcriptionChoice ?? (await getHostedTranscriptionChoice())}`;
}

/**
 * Transcribe again — every plan (1.5.0): with an own key it uses the BYOK transcription model, otherwise
 * our hosted transcription — this recording's choice (Kopsavilkumu iestatījumi) or the Settings default. The current
 * transcript is archived first (if it isn't already a version), then replaced. Returns the new version.
 */
export async function retranscribe(recapId: string, opts?: { onProgress?: (done: number, total: number) => void }): Promise<TranscriptVersion> {
  const current = await segmentsRepo.listSegments(recapId);
  const versions = await listTranscriptVersions(recapId);
  const recap = await recapsRepo.getRecap(recapId);
  if (current.length > 0 && versions.length === 0) {
    // The original transcript's model isn't recorded; label it "original" so the version chip is honest.
    await archive(recapId, current, 'original', recap?.detectedLanguages[0] ?? null);
  }

  // The hosted transcriber resumes from a per-recap cache — clear it, or it would hand back the old text.
  await clearResume(recapId);
  const label = await currentTranscriptionLabel(recapId);
  const chunks = await chunksRepo.listChunks(recapId);
  const result = await new SmartTranscriber().transcribe({
    recapId,
    audioUris: chunks.map((ch) => ch.relativePath),
    languageHint: await getRecordingLanguage(),
    onProgress: opts?.onProgress,
  });
  if (result.segments.length === 0) {
    throw new AiRecapError({ code: 'transcription/failed', message: 'Transcription returned no text.' });
  }
  const segments: TranscriptSegment[] = result.segments.map((s) => ({
    id: newId(),
    recapId,
    startTime: s.startTime,
    endTime: s.endTime,
    speakerLabel: s.speakerLabel,
    language: s.language,
    text: s.text,
  }));
  await segmentsRepo.replaceSegments(recapId, segments);
  await recapsRepo.updateRecap(recapId, { detectedLanguages: result.detectedLanguages });
  await clearResume(recapId).catch(() => undefined);
  const artifact = await archive(recapId, segments, label, result.detectedLanguages[0] ?? null);
  return { artifact, segments, language: result.detectedLanguages[0] ?? null };
}

/** Short display name for a model id ("google/gemini-2.5-flash" → "gemini-2.5-flash"). */
export function shortModel(id: string): string {
  return id.includes('/') ? id.slice(id.indexOf('/') + 1) : id;
}
