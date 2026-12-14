import type { Context, TranscriptSegment } from '@ai-recap/core';
import { describe, expect, it } from 'vitest';
import { buildChatMessages, buildPartNotesMessages, buildRecapMessages, splitTranscriptForNotes } from './assembler';
import { PRESET_DEFINITIONS, builtInContexts, presetContextId } from './presets';

describe('presets', () => {
  it('exposes 5 built-in presets with deterministic ids', () => {
    expect(PRESET_DEFINITIONS).toHaveLength(5);
    const ctx = builtInContexts(1000);
    expect(ctx).toHaveLength(5);
    expect(ctx.map((c) => c.id)).toContain('builtin:workMeeting');
    expect(presetContextId('salesCall')).toBe('builtin:salesCall');
    expect(ctx.every((c) => c.isBuiltIn)).toBe(true);
  });
});

const segments: TranscriptSegment[] = [
  { id: '1', recapId: 'r', startTime: 10, endTime: 12, speakerLabel: 'Speaker 1', language: 'lv', text: 'Sales7 integrācija' },
];

describe('buildRecapMessages', () => {
  it('emits a system + user message with transcript, timestamps and schema', () => {
    const msgs = buildRecapMessages({
      context: null,
      templateInstructions: 'Summarize.',
      meta: { detectedLanguages: ['lv', 'en'], durationSeconds: 100 },
      transcript: segments,
    });
    expect(msgs[0]?.role).toBe('system');
    expect(msgs[1]?.role).toBe('user');
    expect(msgs[1]?.content).toContain('[0:10]');
    expect(msgs[1]?.content).toContain('Sales7 integrācija');
    expect(msgs[1]?.content).toContain('Output JSON schema');
  });

  it('renders selected context vocabulary and plain-string transcript', () => {
    const ctx: Context = {
      id: 'c',
      name: 'Capital – IT',
      summary: 'Internal IT',
      vocabulary: ['Sales7 = internal ERP'],
      instructions: 'Focus on automation.',
      isBuiltIn: false,
      createdAt: 0,
      updatedAt: 0,
    };
    const msgs = buildRecapMessages({
      context: ctx,
      templateInstructions: 't',
      meta: { detectedLanguages: [], durationSeconds: 0 },
      transcript: 'plain transcript text',
    });
    expect(msgs[1]?.content).toContain('Sales7 = internal ERP');
    expect(msgs[1]?.content).toContain('plain transcript text');
  });
});

describe('buildChatMessages', () => {
  it('grounds in transcript and ends with the question', () => {
    const msgs = buildChatMessages({
      context: null,
      meta: { detectedLanguages: ['lv'], durationSeconds: 0 },
      transcript: 'Transcript body',
      history: [{ role: 'user', content: 'hi' }],
      question: 'What was decided?',
    });
    expect(msgs[0]?.role).toBe('system');
    expect(msgs[0]?.content).toContain('Transcript body');
    expect(msgs.at(-1)?.content).toBe('What was decided?');
  });
});

describe('long recordings', () => {
  const seg = (i: number, text: string): TranscriptSegment => ({
    id: `s${i}`,
    recapId: 'r',
    startTime: i * 60,
    endTime: i * 60 + 59,
    text,
  } as TranscriptSegment);

  it('splits into consecutive parts under the size cap, never splitting a segment', () => {
    const t = Array.from({ length: 10 }, (_, i) => seg(i, 'x'.repeat(90)));
    const parts = splitTranscriptForNotes(t, 300);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.flat()).toEqual(t);
    for (const p of parts) expect(p.length).toBeGreaterThan(0);
  });

  it('keeps a short transcript as one part', () => {
    const t = [seg(0, 'hi'), seg(1, 'there')];
    expect(splitTranscriptForNotes(t, 10_000)).toEqual([t]);
  });

  it('part notes carry the part number and original [time] markers', () => {
    const msgs = buildPartNotesMessages({ context: null, part: 2, parts: 3, transcript: [seg(65, 'Budget is 5k')] });
    expect(msgs[1]?.content).toContain('Part 2 of 3');
    expect(msgs[1]?.content).toContain('[1:05:00]');
  });

  it('recap from notes says the markers are original audio times', () => {
    const msgs = buildRecapMessages({
      context: null,
      templateInstructions: '',
      meta: { detectedLanguages: [], durationSeconds: 18000 },
      transcript: '## Part 1 of 2\n[0:10] Decided X',
      transcriptIsNotes: true,
    });
    expect(msgs[1]?.content).toContain('condensed notes of a long recording');
    expect(msgs[1]?.content).toContain('[0:10] Decided X');
  });
});
