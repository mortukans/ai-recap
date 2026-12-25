import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  cache: null as string | null,
  server: null as { unlimitedActive: boolean; byokLifetime: boolean } | null,
  store: null as { unlimitedActive: boolean; byokLifetime: boolean } | null,
}));
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async () => h.cache,
    setItem: async (_: string, v: string) => {
      h.cache = v;
    },
  },
}));
vi.mock('../config', () => ({ isBackendConfigured: () => true }));
vi.mock('../api/supabase', () => ({
  ensureSession: async () => undefined,
  supabase: { functions: { invoke: async () => (h.server ? { data: h.server, error: null } : { data: null, error: new Error('offline') }) } },
}));
vi.mock('../lib/devtools', () => ({ DEV_TOOLS_ENABLED: false }));
vi.mock('../lib/prefs', () => ({ getDevTierOverride: async () => null }));
vi.mock('./revenuecat', () => ({ getStoreEntitlements: async () => h.store, onCustomerInfoChange: () => undefined }));

const PAID = { unlimitedActive: true, byokLifetime: false };
const FREE = { unlimitedActive: false, byokLifetime: false };
const load = () => {
  vi.resetModules();
  return import('./entitlements');
};

describe('entitlements', () => {
  beforeEach(() => {
    h.cache = null;
    h.server = null;
    h.store = null;
  });

  it('offline (server and store unreachable): a paying user keeps the plan, also in the cache', async () => {
    h.cache = JSON.stringify(PAID);
    const e = await load();
    await e.loadCachedEntitlements();
    expect(e.getEntitlements()).toEqual(PAID); // before any network step
    await e.initEntitlements();
    expect(e.getEntitlements()).toEqual(PAID);
    expect(JSON.parse(h.cache!)).toEqual(PAID);
  });

  it('an ended subscription still falls back to Free once somebody can be asked', async () => {
    h.cache = JSON.stringify(PAID);
    h.server = FREE;
    h.store = FREE;
    const e = await load();
    await e.initEntitlements();
    expect(e.getEntitlements()).toEqual(FREE);
  });
});
