import { describe, expect, it } from 'vitest';
import { FREE_CAPABILITIES, NO_ENTITLEMENTS, PAID_RECORDING_MINUTES, TESTING_MODE, resolveCapabilities } from './capabilities';

describe('resolveCapabilities', () => {
  it('returns the Free baseline with no entitlements', () => {
    expect(resolveCapabilities(NO_ENTITLEMENTS)).toEqual(FREE_CAPABILITIES);
    expect(FREE_CAPABILITIES.maxRecordingMinutes).toBe(TESTING_MODE ? 90 : 15);
    expect(FREE_CAPABILITIES.maxRecapsPerWeek).toBe(TESTING_MODE ? null : 5);
  });

  it('Unlimited lifts the caps and enables hosted AI', () => {
    const c = resolveCapabilities({ unlimitedActive: true, byokLifetime: false });
    expect(c.maxRecordingMinutes).toBe(PAID_RECORDING_MINUTES);
    expect(c.maxRecapsPerWeek).toBeNull();
    expect(c.hostedLLM).toBe(true);
    expect(c.export).toBe(true);
    expect(c.watch).toBe(true);
  });

  it('BYOK enables the key + advanced features and lifts the weekly cap (own key, own cost)', () => {
    const c = resolveCapabilities({ unlimitedActive: false, byokLifetime: true });
    expect(c.byokEnabled).toBe(true);
    expect(c.maxRecordingMinutes).toBe(PAID_RECORDING_MINUTES);
    expect(c.advancedTemplates).toBe(true);
    expect(c.maxRecapsPerWeek).toBeNull();
  });

  it('BYOK + Unlimited co-exist as the most-permissive union', () => {
    const c = resolveCapabilities({ unlimitedActive: true, byokLifetime: true });
    expect(c.byokEnabled).toBe(true);
    expect(c.hostedLLM).toBe(true);
    expect(c.maxRecapsPerWeek).toBeNull();
  });
});
