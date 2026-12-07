import { describe, expect, it } from 'vitest';

import { sttUtterances } from './stt.ts';

describe('sttUtterances', () => {
  it('uses segment speakers (integers) as "Speaker N" in order of first appearance', () => {
    const u = sttUtterances({
      segments: [
        { start: 0, end: 2, text: ' Labrīt! ', speaker: 1 },
        { start: 2, end: 4, text: 'Sveiki.', speaker: 0 },
        { start: 4, end: 6, text: 'Sākam?', speaker: 1 },
      ],
    });
    expect(u).toEqual([
      { start: 0, end: 2, text: 'Labrīt!', speaker: 'Speaker 1' },
      { start: 2, end: 4, text: 'Sveiki.', speaker: 'Speaker 2' },
      { start: 4, end: 6, text: 'Sākam?', speaker: 'Speaker 1' },
    ]);
  });

  it('rebuilds diarized utterances from word-level speakers (ElevenLabs style)', () => {
    const u = sttUtterances({
      segments: [{ start: 0, end: 5, text: 'Labrīt visiem. Paldies, sākam.' }], // no speakers on segments
      words: [
        { word: 'Labrīt', start: 0, end: 0.5, speaker_id: 'speaker_0' },
        { word: ' ', start: 0.5, end: 0.6, speaker_id: 'speaker_0' }, // spacing entry
        { word: 'visiem', start: 0.6, end: 1.0, speaker_id: 'speaker_0' },
        { word: '.', start: 1.0, end: 1.0, speaker_id: 'speaker_0' },
        { word: 'Paldies', start: 1.4, end: 1.9, speaker_id: 'speaker_1' },
        { word: ',', start: 1.9, end: 1.9, speaker_id: 'speaker_1' },
        { word: 'sākam', start: 2.0, end: 2.5, speaker_id: 'speaker_1' },
      ],
    });
    expect(u).toEqual([
      { start: 0, end: 1.0, text: 'Labrīt visiem.', speaker: 'Speaker 1' },
      { start: 1.4, end: 2.5, text: 'Paldies, sākam', speaker: 'Speaker 2' },
    ]);
  });

  it('splits one speaker at a long pause', () => {
    const u = sttUtterances({
      words: [
        { word: 'Viens', start: 0, end: 0.4, speaker: 0 },
        { word: 'divi', start: 3.0, end: 3.4, speaker: 0 },
      ],
    });
    expect(u.map((x) => x.text)).toEqual(['Viens', 'divi']);
    expect(u.every((x) => x.speaker === 'Speaker 1')).toBe(true);
  });

  it('keeps segments without any speaker info (no diarization)', () => {
    expect(sttUtterances({ segments: [{ start: 1, end: 2, text: 'Hello' }] })).toEqual([
      { start: 1, end: 2, text: 'Hello', speaker: null },
    ]);
  });

  it('falls back to the whole text as one utterance (plain json)', () => {
    expect(sttUtterances({ text: '  Sveiki  ' })).toEqual([{ start: 0, end: 0, text: 'Sveiki', speaker: null }]);
    expect(sttUtterances({ text: '' })).toEqual([]);
  });
});
