/**
 * Provider selection (Arch §11). Two ways to get an LLM:
 *   • BYOK — the user's OpenRouter key, called directly from the device (full model catalog)
 *   • Hosted — our Edge Function with our key, metered (Free + Unlimited)
 * A user with a key gets BYOK (their key, their model choice). Everyone else is hosted: Unlimited by
 * tier (fast/balanced/best), Free by a simple Google/OpenAI/Anthropic choice (Google by default).
 */
import { getEntitlements } from '../purchases/entitlements';
import { getHostedSummaryChoice } from '../lib/prefs';
import { getOpenRouterKey } from '../security/byok-store';
import { HostedLLMProvider } from './llm/hosted';
import { OpenRouterLLMProvider, isSttModel } from './llm/openrouter';
import type { LLMProvider } from './types';

/** A sensible, cheap, JSON-capable default for recap generation (user-overridable in Settings). */
export const DEFAULT_SUMMARY_MODEL = 'google/gemini-2.5-flash-lite';
/** Hosted tier used when the user's model preference is a BYOK model id. */
export const HOSTED_DEFAULT_TIER = 'balanced';

export function getByokLLMProvider(): LLMProvider {
  return new OpenRouterLLMProvider({ getKey: getOpenRouterKey });
}

export function getHostedLLMProvider(): LLMProvider {
  return new HostedLLMProvider();
}

export type LlmRoute = { provider: LLMProvider; kind: 'byok' | 'hosted'; model: string } | null;

/**
 * Pick the LLM route for this user. BYOK uses the key + `preferredModel` (Settings choice). Everyone
 * else is hosted (our key): Unlimited maps to a tier, Free to its Google/OpenAI/Anthropic choice.
 * Never returns null now that Free has hosted access — the `| null` stays for legacy callers.
 */
export async function resolveLLMRoute(preferredModel: string): Promise<LlmRoute> {
  if ((await getOpenRouterKey()) !== null) {
    // A speech-to-text model (e.g. elevenlabs/scribe-v2) picked as the summary model can't do text
    // tasks — every recap/date/chat call would fail. Fall back to the default chat model instead.
    const model = isSttModel(preferredModel) ? DEFAULT_SUMMARY_MODEL : preferredModel;
    return { provider: getByokLLMProvider(), kind: 'byok', model };
  }
  if (getEntitlements().unlimitedActive) {
    const tier = ['fast', 'balanced', 'best'].includes(preferredModel) ? preferredModel : HOSTED_DEFAULT_TIER;
    return { provider: getHostedLLMProvider(), kind: 'hosted', model: tier };
  }
  // Free: hosted on our key. The server resolves the summary choice 'google'|'anthropic'|'openai' to a model.
  return { provider: getHostedLLMProvider(), kind: 'hosted', model: await getHostedSummaryChoice() };
}
