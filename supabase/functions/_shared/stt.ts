// Pure parsing for OpenRouter /audio/transcriptions responses (no Deno APIs — unit-tested with vitest).
//
// With `diarize: true` + `verbose_json`, speaker ids arrive on segments[].speaker and/or words[].speaker
// (integers per OpenRouter's docs; some providers use strings like "speaker_0"). We turn them into the
// app's "Speaker N" labels, numbered in order of first appearance within the chunk — the same per-chunk
// convention as the Gemini path.

export interface SttWord {
  word?: string;
  text?: string;
  start?: number;
  end?: number;
  speaker?: number | string | null;
  speaker_id?: number | string | null;
}
export interface SttSegment {
  start?: number;
  end?: number;
  text?: string;
  speaker?: number | string | null;
}
export interface SttJson {
  text?: string;
  language?: string | null;
  segments?: SttSegment[];
  words?: SttWord[];
}
export interface Utterance {
  start: number;
  end: number;
  text: string;
  speaker: string | null;
}

/** A new utterance starts after a pause this long, even with the same speaker. */
const PAUSE_SECONDS = 1.2;
/** …or at a sentence end once the utterance is this many words long. */
const MAX_WORDS = 28;

export function sttUtterances(j: SttJson): Utterance[] {
  const labels = new Map<string, string>();
  const label = (raw: unknown): string | null => {
    if (raw === null || raw === undefined || raw === '') return null;
    const key = String(raw);
    if (!labels.has(key)) labels.set(key, `Speaker ${labels.size + 1}`);
    return labels.get(key)!;
  };

  const segs = Array.isArray(j.segments) ? j.segments : [];
  const words = Array.isArray(j.words) ? j.words : [];
  const segsHaveSpeakers = segs.some((s) => s.speaker !== null && s.speaker !== undefined);
  const wordsHaveSpeakers = words.some((w) => (w.speaker ?? w.speaker_id) !== null && (w.speaker ?? w.speaker_id) !== undefined);

  // Word-level speakers only (e.g. ElevenLabs): rebuild utterances from the words.
  if (!segsHaveSpeakers && wordsHaveSpeakers) {
    const out: (Utterance & { n: number })[] = [];
    let cur: (Utterance & { n: number }) | null = null;
    for (const w of words) {
      const token = (w.word ?? w.text ?? '').trim();
      if (!token) continue; // spacing entries
      const speaker = label(w.speaker ?? w.speaker_id);
      const start = Number(w.start ?? cur?.end ?? 0);
      const end = Number(w.end ?? start);
      const breakHere =
        !cur || speaker !== cur.speaker || start - cur.end > PAUSE_SECONDS || (cur.n >= MAX_WORDS && /[.!?…]$/.test(cur.text));
      if (breakHere) {
        if (cur) out.push(cur);
        cur = { start, end, text: token, speaker, n: 1 };
      } else if (cur) {
        cur.text = /^[.,!?;:…)\]}%]/.test(token) ? cur.text + token : `${cur.text} ${token}`;
        cur.end = Math.max(cur.end, end);
        cur.n += 1;
      }
    }
    if (cur) out.push(cur);
    return out.map(({ n: _n, ...u }) => u).filter((u) => u.text.length > 0);
  }

  if (segs.length > 0) {
    return segs
      .map((s) => ({
        start: Number(s.start ?? 0),
        end: Number(s.end ?? 0),
        text: (s.text ?? '').trim(),
        speaker: label(s.speaker),
      }))
      .filter((s) => s.text.length > 0);
  }

  const text = (j.text ?? '').trim();
  return text ? [{ start: 0, end: 0, text, speaker: null }] : [];
}
