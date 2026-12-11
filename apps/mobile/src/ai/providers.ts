/**
 * Provider selection (Arch §11). Two ways to get an LLM:
 *   • BYOK — the user's OpenRouter key, called directly from the device (full model catalog)
 *   • Hosted — our Edge Function with our key, metered (Free + Unlimited)
 * A user with a key gets BYOK (their key, their model choice). Everyone else is hosted: Unlimited by
 * tier (fast/balanced/best), Free by a simple Google/OpenAI/Anthropic choice (Google by default).
 */
import { type HostedSummaryChoice, getHostedSummaryChoice } from '../lib/prefs';
import { getActiveOpenRouterKey } from '../security/activeKey';
import { getOpenRouterKey } from '../security/byok-store';
import { HostedLLMProvider } from './llm/hosted';
import { OpenRouterLLMProvider, isSttModel } from './llm/openrouter';
import type { LLMProvider } from './types';

/** A sensible, cheap, JSON-capable default for recap generation (user-overridable in Settings). */
export const DEFAULT_SUMMARY_MODEL = 'google/gemini-2.5-flash-lite';
/** Hosted tier used when the user's model preference is a BYOK model id. */
export const HOSTED_DEFAULT_TIER = 'balanced';

/**
 * BYOK quick picks (Settings → AI modeļi, with an own key): the models we have tested, plus "Cits…" for
 * the full OpenRouter catalogue. Summary picks are chat models; transcription picks can hear audio.
 */
export const BYOK_SUMMARY_PRESETS = { gemini: 'google/gemini-2.5-flash-lite', openai: 'openai/gpt-4o-mini' } as const;
export const BYOK_TRANSCRIPTION_PRESETS = { gemini: 'google/gemini-2.5-flash-lite', openai: 'openai/whisper-large-v3-turbo' } as const;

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
export async function resolveLLMRoute(preferredModel: string, hostedChoice?: HostedSummaryChoice): Promise<LlmRoute> {
  if ((await getActiveOpenRouterKey()) !== null) {
    // A speech-to-text model (e.g. elevenlabs/scribe-v2) picked as the summary model can't do text
    // tasks — every recap/date/chat call would fail. Fall back to the default chat model instead.
    const model = isSttModel(preferredModel) ? DEFAULT_SUMMARY_MODEL : preferredModel;
    return { provider: getByokLLMProvider(), kind: 'byok', model };
  }
  // Free and Unlimited: hosted on our key with the user's summary choice (same pickers since 1.5.0). The
  // server resolves 'google' | 'anthropic' | 'openai' | 'mistral' to a concrete model.
  return { provider: getHostedLLMProvider(), kind: 'hosted', model: hostedChoice ?? (await getHostedSummaryChoice()) };
}
