import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The real supabase-js client; only the network and the phone's storage are stand-ins.
const h = vi.hoisted(() => ({ store: new Map<string, string>(), online: true, signups: 0, revoked: false }));
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (k: string) => h.store.get(k) ?? null,
    setItem: async (k: string, v: string) => void h.store.set(k, v),
    removeItem: async (k: string) => void h.store.delete(k),
  },
}));
vi.mock('../config', () => ({ config: { supabaseUrl: 'https://test.supabase.co', supabaseAnonKey: 'anon' }, isBackendConfigured: () => true }));

const KEY = 'sb-test-auth-token';
const session = (user: string, expiresAt: number) => ({ access_token: `a.${user}.c`, refresh_token: `r-${user}`, token_type: 'bearer', expires_in: 3600, expires_at: expiresAt, user: { id: user, app_metadata: {}, user_metadata: {}, aud: 'authenticated', created_at: '' } });
const respond = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const now = () => Math.floor(Date.now() / 1000);

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  h.store.clear();
  h.online = true;
  h.signups = 0;
  h.revoked = false;
  vi.stubGlobal('fetch', async (url: string) => {
    if (!h.online) throw new TypeError('Network request failed');
    if (String(url).includes('/signup')) {
      h.signups += 1;
      return respond(session('new-user', now() + 3600));
    }
    return h.revoked ? respond({ code: 'refresh_token_not_found', message: 'gone' }, 400) : respond(session('paid-user', now() + 3600));
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const run = async (p: Promise<void>) => {
  const done = p.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(60_000);
  await done;
};
const user = () => (JSON.parse(h.store.get(KEY) ?? 'null') as { user: { id: string } } | null)?.user.id;

describe('ensureSession', () => {
  it('opened offline with an expired token, then online: stays the same (paying) account', async () => {
    h.store.set(KEY, JSON.stringify(session('paid-user', now() - 100)));
    h.online = false; // before the client starts: it tries to refresh at once
    const { ensureSession, supabase } = await import('./supabase');
    await supabase.auth.stopAutoRefresh();
    // The network returns the moment the refresh has given up.
    const real = supabase.auth.getSession.bind(supabase.auth);
    supabase.auth.getSession = (async () => {
      const r = await real();
      h.online = true;
      return r;
    }) as typeof supabase.auth.getSession;
    await run(ensureSession());
    expect(h.signups).toBe(0);
    await run(ensureSession());
    expect(h.signups).toBe(0);
    expect(user()).toBe('paid-user');
  });

  it('a first launch signs in, and so does an account whose session is really gone', async () => {
    const { ensureSession } = await import('./supabase');
    await run(ensureSession());
    expect(h.signups).toBe(1);
    h.store.set(KEY, JSON.stringify(session('dead', now() - 100)));
    h.revoked = true;
    await run(ensureSession());
    await run(ensureSession());
    expect(h.signups).toBe(2);
    expect(user()).toBe('new-user');
  });
});
