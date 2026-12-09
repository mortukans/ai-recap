import { describe, expect, it } from 'vitest';
import { lvSingular, mergeScan, normalizeScan, type RawScanDate } from './scanMerge';

const ALL = ['event', 'deadline', 'mention'] as const;
const NOW = new Date(2026, 11, 7, 12).getTime();

describe('normalizeScan', () => {
  it('demotes the "8 × 1 January" case to vague', () => {
    const raw: RawScanDate[] = Array.from({ length: 8 }, (_, i) => ({
      title: `Ziņa ${i}`,
      kind: 'date',
      confidence: 'exact',
      date: '2027-01-01',
      time: null,
      sourceText: 'no jaunā gada',
    }));
    const out = normalizeScan(raw, { kinds: [...ALL], now: NOW });
    expect(out).toHaveLength(8);
    expect(out.every((c) => c.confidence === 'vague' && c.startAt === 0)).toBe(true);
  });

  it('keeps three untimed dates on one day exact', () => {
    const raw: RawScanDate[] = ['A', 'B', 'C'].map((t) => ({ title: t, kind: 'deadline', confidence: 'exact', date: '2026-12-15', time: null }));
    const out = normalizeScan(raw, { kinds: [...ALL], now: NOW });
    expect(out.filter((c) => c.confidence === 'exact')).toHaveLength(3);
  });

  it('treats a missing or bad date as vague and honours the kinds filter', () => {
    const out = normalizeScan(
      [
        { title: 'Mobilās lietotnes palaišana', kind: 'event', confidence: 'exact', date: null, sourceText: 'Q1 sākumā' },
        { title: 'Budžets', kind: 'deadline', confidence: 'exact', date: '2026-12-15' },
        { title: 'Vēsture', kind: 'date', confidence: 'exact', date: '2026-12-20' },
      ],
      { kinds: ['event', 'deadline'], now: NOW },
    );
    expect(out.map((c) => [c.title, c.confidence])).toEqual([
      ['Budžets', 'exact'],
      ['Mobilās lietotnes palaišana', 'vague'],
    ]);
  });
});

describe('mergeScan', () => {
  const d = (day: number) => new Date(2026, 11, day).getTime();
  it('keeps added + dismissed rows, drops old suggestions, adds only new dates', () => {
    const existing = [
      { id: '1', title: 'Budžets', startAt: d(15), confidence: 'exact' as const, status: 'added' as const },
      { id: '2', title: 'Ziņas', startAt: d(20), confidence: 'exact' as const, status: 'dismissed' as const },
      { id: '3', title: 'Vecs ieteikums', startAt: d(21), confidence: 'exact' as const, status: 'suggested' as const },
    ];
    const fresh = [
      { title: 'budžets', startAt: d(15) + 3_600_000, confidence: 'exact' as const },
      { title: 'Ziņas', startAt: d(20), confidence: 'exact' as const },
      { title: 'Jauns', startAt: d(22), confidence: 'exact' as const },
    ];
    const { keep, insert } = mergeScan(existing, fresh);
    expect(keep.map((r) => r.id)).toEqual(['1', '2']);
    expect(insert.map((c) => c.title)).toEqual(['Jauns']);
  });
});

describe('lvSingular', () => {
  it('follows Latvian plural rules', () => {
    expect([1, 2, 5, 11, 21, 31, 111].map(lvSingular)).toEqual([true, false, false, false, true, true, false]);
  });
});
