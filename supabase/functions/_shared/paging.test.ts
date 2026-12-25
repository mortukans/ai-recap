import { describe, expect, it } from 'vitest';

import { fetchAllRows } from './paging';

const table = (n: number) => Array.from({ length: n }, () => ({ s: 25 }));
const api = (rows: { s: number }[]) => async (from: number, to: number) => ({ data: rows.slice(from, Math.min(to + 1, from + 1000)) });

describe('fetchAllRows', () => {
  it('sums a day of 1500 live sessions instead of the first 1000', async () => {
    const rows = await fetchAllRows(api(table(1500)));
    expect(rows.reduce((a, r) => a + r.s, 0) / 60).toBe(625); // over the 600-minute limit; 1000 rows = 417
  });
  it('stops after a short or exactly full last page, and on an error', async () => {
    expect(await fetchAllRows(api(table(3)))).toHaveLength(3);
    expect(await fetchAllRows(api(table(1000)))).toHaveLength(1000);
    expect(await fetchAllRows(async () => ({ data: null, error: new Error('x') }))).toEqual([]);
  });
});
