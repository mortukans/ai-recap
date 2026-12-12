// GET /admob-ssv — AdMob rewarded-ad Server-Side Verification callback (configured on the ad unit in
// AdMob). Google signs the query string with ECDSA P-256 / SHA-256; we verify against Google's
// published keys, then store the reward for `reward-grant` to claim. Public endpoint (verify_jwt off):
// trust comes from the signature, never from the caller.
// Docs: https://developers.google.com/admob/android/ssv
import { createClient } from 'npm:@supabase/supabase-js@2';

const KEYS_URL = 'https://www.gstatic.com/admob/reward/verifier-keys.json';
let keyCache: { at: number; keys: Map<string, CryptoKey> } | null = null;

function b64urlToBytes(s: string): Uint8Array {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

async function keys(): Promise<Map<string, CryptoKey>> {
  if (keyCache && Date.now() - keyCache.at < 6 * 3600_000) return keyCache.keys;
  const res = await fetch(KEYS_URL);
  const json = (await res.json()) as { keys: { keyId: number; base64: string }[] };
  const map = new Map<string, CryptoKey>();
  for (const k of json.keys) {
    const der = Uint8Array.from(atob(k.base64), (c) => c.charCodeAt(0)); // SPKI
    map.set(String(k.keyId), await crypto.subtle.importKey('spki', der, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']));
  }
  keyCache = { at: Date.now(), keys: map };
  return map;
}

/** DER ECDSA signature → raw r||s (64 bytes), which WebCrypto expects. */
function derToRaw(der: Uint8Array): Uint8Array {
  let i = 2; // 0x30 len
  if (der[1] & 0x80) i += der[1] & 0x7f;
  const read = () => {
    i++; // 0x02
    const len = der[i++];
    let v = der.slice(i, i + len);
    i += len;
    while (v.length > 32 && v[0] === 0) v = v.slice(1);
    const out = new Uint8Array(32);
    out.set(v, 32 - v.length);
    return out;
  };
  const r = read();
  const s = read();
  const raw = new Uint8Array(64);
  raw.set(r, 0);
  raw.set(s, 32);
  return raw;
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  const query = url.search.slice(1);
  const sigIdx = query.indexOf('&signature=');
  if (sigIdx < 0) return new Response('missing signature', { status: 400 });
  const message = query.slice(0, sigIdx); // everything before &signature= is what Google signed
  const params = url.searchParams;
  const signature = params.get('signature') ?? '';
  const keyId = params.get('key_id') ?? '';

  let ok = false;
  try {
    const key = (await keys()).get(keyId);
    if (key) {
      ok = await crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        key,
        derToRaw(b64urlToBytes(signature)),
        new TextEncoder().encode(message),
      );
    }
  } catch {
    ok = false;
  }
  if (!ok) return new Response('bad signature', { status: 403 });

  const userId = params.get('user_id');
  const tx = params.get('transaction_id');
  // AdMob's "verify URL" test sends no user_id — acknowledge it.
  if (!userId || !tx) return new Response('ok', { status: 200 });

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false },
  });
  const { error } = await admin.from('ad_rewards').upsert(
    {
      transaction_id: tx,
      user_id: userId,
      ad_unit: params.get('ad_unit'),
      reward_amount: Number(params.get('reward_amount') ?? '1') || 1,
    },
    { onConflict: 'transaction_id', ignoreDuplicates: true },
  );
  // Unknown user id (FK) etc.: still 200 so Google doesn't retry forever; nothing is granted.
  if (error) console.error('[admob-ssv] store failed:', error.message);
  return new Response('ok', { status: 200 });
});
