import type { TranscriptSegment } from '@ai-recap/core';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../db', () => ({
  artifactsRepo: { addArtifact: async () => undefined },
  usageRepo: { addUsage: async () => undefined },
}));
vi.mock('../../lib/ids', () => ({ newId: () => 'id' }));

import { LONG_TRANSCRIPT_CHARS, PART_MAX_CHARS, generateRecap } from './generateRecap';

const DOC = JSON.stringify({ title: 'T', summary: 'S', decisions: [], actionItems: [], importantDates: [], openQuestions: [], topics: [] });

function fakeProvider() {
  const calls: { messages: { role: string; content: string }[]; json: boolean }[] = [];
  return {
    calls,
    provider: {
      name: 'fake',
      generate: async (req: { messages: { role: string; content: string }[]; responseJsonSchema?: unknown }) => {
        calls.push({ messages: req.messages, json: req.responseJsonSchema !== undefined });
        const text = req.responseJsonSchema ? DOC : `[0:10] note from ${req.messages[1]!.content.match(/Part \d+ of \d+/)?.[0]}`;
        return { text, model: 'm', usage: { inputTokens: 10, outputTokens: 5 } };
      },
    } as never,
  };
}

function transcriptOf(chars: number): TranscriptSegment[] {
  const n = Math.ceil(chars / 500);
  return Array.from({ length: n }, (_, i) => ({ id: `s${i}`, recapId: 'r', startTime: i * 30, endTime: i * 30 + 29, text: 'a'.repeat(490) }) as TranscriptSegment);
}

const base = { recapId: 'r', meta: { detectedLanguages: [], durationSeconds: 60 }, context: null, model: 'openai' };

describe('generateRecap', () => {
  it('short recording: one recap call on the verbatim transcript', async () => {
    const f = fakeProvider();
    const { doc } = await generateRecap({ ...base, transcript: transcriptOf(5_000), provider: f.provider });
    expect(doc.title).toBe('T');
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]!.json).toBe(true);
  });

  it('long recording: condenses each part, then one recap from the notes', async () => {
    const f = fakeProvider();
    const chars = LONG_TRANSCRIPT_CHARS * 3;
    await generateRecap({ ...base, transcript: transcriptOf(chars), provider: f.provider });
    const parts = f.calls.filter((c) => !c.json);
    const recap = f.calls.filter((c) => c.json);
    expect(parts.length).toBeGreaterThanOrEqual(Math.floor(chars / PART_MAX_CHARS));
    expect(recap).toHaveLength(1);
    const user = recap[0]!.messages[1]!.content;
    expect(user).toContain('condensed notes of a long recording');
    expect(user).toContain(`Part 1 of ${parts.length}`);
    expect(user).toContain(`Part ${parts.length} of ${parts.length}`);
    // Parts are in order even though they run concurrently.
    expect(user.indexOf('## Part 1 of')).toBeLessThan(user.indexOf('## Part 2 of'));
  });
});
