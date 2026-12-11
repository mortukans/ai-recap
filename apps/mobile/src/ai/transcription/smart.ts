/**
 * Chooses the transcription provider at run time (Product Plan §7):
 *   1. OpenRouter key set  → audio-capable chat / STT model via OpenRouter (BYOK; full model catalog)
 *   2. otherwise (Free + Unlimited) → hosted (our key, metered, via the `transcribe` Edge Function).
 *      The server picks the concrete model: Gemini by default, or the free user's OpenAI choice.
 * Keeps the coordinator agnostic of the provider. On-device (Apple Speech) was removed — it could not
 * transcribe Latvian and left new Free users with no transcript; hosted now serves every plan.
 */
import { getRecapModels, getTranscriptionModel } from '../../lib/prefs';
import { getActiveOpenRouterKey } from '../../security/activeKey';
import { getOpenRouterKey } from '../../security/byok-store';
import type { TranscriptionInput, TranscriptionProvider, TranscriptionResult } from '../types';
import { HostedTranscriber } from './hosted';
import { OpenRouterAudioTranscriber } from './openrouterAudio';

export class SmartTranscriber implements TranscriptionProvider {
  readonly supportsDiarization = false;
  readonly runsOnDevice = false;

  async transcribe(input: TranscriptionInput): Promise<TranscriptionResult> {
    let impl: TranscriptionProvider;
    const override = (await getRecapModels(input.recapId)).transcriptionModel;
    const activeKey = await getActiveOpenRouterKey();
    if (override && activeKey) {
      // Per-recap model experiment (quality tuning) — always through OpenRouter.
      impl = new OpenRouterAudioTranscriber(getOpenRouterKey, async () => override);
    } else if (activeKey) {
      impl = new OpenRouterAudioTranscriber(getOpenRouterKey, getTranscriptionModel);
    } else {
      // Free + Unlimited: hosted on our key (server defaults to Gemini; honours a free OpenAI choice).
      impl = new HostedTranscriber();
    }
    // Carry the concrete provider's on-device flag so usage accounting can distinguish free on-device
    // transcription from metered network providers (this wrapper's own runsOnDevice is always false).
    const result = await impl.transcribe(input);
    return { ...result, runsOnDevice: impl.runsOnDevice };
  }
}
