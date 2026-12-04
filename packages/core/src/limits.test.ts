import { describe, expect, it } from 'vitest';
import { recordingLimitState, startOfDay, startOfWeek, weeklyQuotaState } from './limits';

describe('recordingLimitState (15-min Free plan)', () => {
  it('is calm early on', () => {
    const s = recordingLimitState(60, 15);
    expect(s.warn).toBe(false);
    expect(s.strongWarn).toBe(false);
    expect(s.shouldStop).toBe(false);
    expect(s.remainingSeconds).toBe(840);
  });

  it('warns at 13:00 (2 minutes left)', () => {
    const s = recordingLimitState(13 * 60, 15);
    expect(s.warn).toBe(true);
    expect(s.strongWarn).toBe(false);
  });

  it('strong-warns at 14:00 (1 minute left)', () => {
    const s = recordingLimitState(14 * 60, 15);
    expect(s.warn).toBe(false);
    expect(s.strongWarn).toBe(true);
  });

  it('stops at 15:00', () => {
    const s = recordingLimitState(15 * 60, 15);
    expect(s.shouldStop).toBe(true);
    expect(s.remainingSeconds).toBe(0);
  });
});

describe('weeklyQuotaState', () => {
  it('allows starts under the cap', () => {
    const s = weeklyQuotaState(3, 5);
    expect(s.canStart).toBe(true);
    expect(s.remaining).toBe(2);
  });

  it('blocks at the cap', () => {
    const s = weeklyQuotaState(5, 5);
    expect(s.canStart).toBe(false);
    expect(s.remaining).toBe(0);
  });

  it('is unlimited when max is null', () => {
    const s = weeklyQuotaState(999, null);
    expect(s.canStart).toBe(true);
    expect(s.remaining).toBeNull();
  });
});

describe('startOfDay', () => {
  it('zeroes the time-of-day', () => {
    const start = startOfDay(new Date(2026, 8, 12, 15, 42, 7).getTime());
    const d = new Date(start);
    expect(d.getHours()).toBe(0);
    expect(d.getMinutes()).toBe(0);
    expect(d.getSeconds()).toBe(0);
  });
});

describe('startOfWeek', () => {
  it('rolls back to Monday 00:00', () => {
    // 2026-09-12 is a Saturday → Monday is 2026-09-07.
    const start = startOfWeek(new Date(2026, 8, 12, 15, 42, 7).getTime());
    const d = new Date(start);
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(8);
    expect(d.getDate()).toBe(7);
    expect(d.getDay()).toBe(1); // Monday
    expect(d.getHours()).toBe(0);
    expect(d.getMinutes()).toBe(0);
    expect(d.getSeconds()).toBe(0);
  });

  it('keeps Monday as the start of its own week', () => {
    // 2026-09-07 is a Monday.
    const start = startOfWeek(new Date(2026, 8, 7, 9, 0, 0).getTime());
    const d = new Date(start);
    expect(d.getDate()).toBe(7);
    expect(d.getDay()).toBe(1);
  });

  it('treats Sunday as the end of the week (rolls back 6 days)', () => {
    // 2026-09-13 is a Sunday → Monday is 2026-09-07.
    const start = startOfWeek(new Date(2026, 8, 13, 23, 0, 0).getTime());
    const d = new Date(start);
    expect(d.getDate()).toBe(7);
    expect(d.getDay()).toBe(1);
  });
});
