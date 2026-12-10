/**
 * Web variant (screenshot build only — scripts/screens). expo-secure-store has no web implementation and
 * throws, which aborted screens that read the key first (Settings, recap). The web build never holds a
 * real key: report "no key" and ignore writes. iOS/Android use the keychain in byok-store.ts.
 */
export async function getOpenRouterKey(): Promise<string | null> {
  // Screenshot harness can simulate "a key is saved" (BYOK with key) — never a real key.
  try {
    return globalThis.localStorage?.getItem('airecap.demo.byokKey') === '1' ? 'sk-or-demo' : null;
  } catch {
    return null;
  }
}

export async function setOpenRouterKey(_key: string): Promise<void> {}

export async function clearOpenRouterKey(): Promise<void> {}
