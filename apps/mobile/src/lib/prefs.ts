/**
 * Lightweight non-secret preferences (selected model, etc.) via AsyncStorage.
 * Secrets (BYOK keys) live in expo-secure-store, never here.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

const SUMMARY_MODEL_KEY = 'airecap.pref.summaryModel';
const TRANSCRIPTION_MODEL_KEY = 'airecap.pref.transcriptionModel';
const AUDIO_RETENTION_KEY = 'airecap.pref.audioRetentionDays';
const RATING_PROMPTED_KEY = 'airecap.pref.ratingPrompted';

/** Whether we've already asked for an App Store rating (we ask at most once, after a few good recaps). */
export async function getRatingPrompted(): Promise<boolean> {
  try {
    return (await AsyncStorage.getItem(RATING_PROMPTED_KEY)) === '1';
  } catch {
    return false;
  }
}

export async function setRatingPrompted(): Promise<void> {
  try {
    await AsyncStorage.setItem(RATING_PROMPTED_KEY, '1');
  } catch {
    /* ignore */
  }
}

/** Days to keep recorded audio after processing; null = keep forever (default). */
export async function getAudioRetentionDays(): Promise<number | null> {
  try {
    const v = await AsyncStorage.getItem(AUDIO_RETENTION_KEY);
    const n = v === null ? NaN : Number(v);
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

export async function setAudioRetentionDays(days: number | null): Promise<void> {
  try {
    if (days === null) await AsyncStorage.removeItem(AUDIO_RETENTION_KEY);
    else await AsyncStorage.setItem(AUDIO_RETENTION_KEY, String(days));
  } catch {
    /* non-fatal */
  }
}

/** OpenRouter model used for audio transcription (null → provider default). */
export async function getTranscriptionModel(): Promise<string | null> {
  try {
    return (await AsyncStorage.getItem(TRANSCRIPTION_MODEL_KEY)) || null;
  } catch {
    return null;
  }
}

export async function setTranscriptionModel(model: string): Promise<void> {
  try {
    await AsyncStorage.setItem(TRANSCRIPTION_MODEL_KEY, model.trim());
  } catch {
    /* non-fatal */
  }
}

export async function getSummaryModel(): Promise<string | null> {
  try {
    return await AsyncStorage.getItem(SUMMARY_MODEL_KEY);
  } catch {
    return null;
  }
}

const HOSTED_MODEL_KEY = 'airecap.pref.hostedModel';
/**
 * Free-tier provider choice for the hosted path (our key). Google (Gemini) is the default; the user may
 * switch to OpenAI or Anthropic as a fallback. Concrete model ids are resolved server-side so they can
 * change without an app release. Not used by BYOK (own key → full catalog) or Unlimited (tiers).
 */
export type HostedModelChoice = 'google' | 'openai' | 'anthropic';

export async function getHostedModelChoice(): Promise<HostedModelChoice> {
  try {
    const v = await AsyncStorage.getItem(HOSTED_MODEL_KEY);
    return v === 'openai' || v === 'anthropic' ? v : 'google';
  } catch {
    return 'google';
  }
}

export async function setHostedModelChoice(choice: HostedModelChoice): Promise<void> {
  try {
    await AsyncStorage.setItem(HOSTED_MODEL_KEY, choice);
  } catch {
    /* non-fatal */
  }
}

const HOSTED_SUMMARY_KEY = 'airecap.pref.hostedSummaryChoice';
const HOSTED_TRANSCRIPTION_KEY = 'airecap.pref.hostedTranscriptionChoice';
/** Free-tier recap/summary provider. Displayed as Gemini (google, default) / Claude (anthropic) / OpenAI.
 * The server resolves each to a concrete model (changeable without an app release). */
/** Hosted summary model (Free + Unlimited): Gemini / Claude / OpenAI / Mistral (fast, cheap). */
export type HostedSummaryChoice = 'google' | 'anthropic' | 'openai' | 'mistral';
/** Hosted transcription provider. Displayed as ElevenLabs (Scribe v2 — the default since 1.4.1: best
 * quality, speaker labels) / Gemini / OpenAI (Whisper) / Microsoft (MAI-Transcribe). Claude is NOT offered
 * — it can't do speech-to-text. Free and Unlimited both pick here (same pickers since 1.5.0). */
export type HostedTranscriptionChoice = 'elevenlabs' | 'google' | 'openai' | 'microsoft';

export async function getHostedSummaryChoice(): Promise<HostedSummaryChoice> {
  try {
    const v = await AsyncStorage.getItem(HOSTED_SUMMARY_KEY);
    // Default since 1.5.0 (user-tested best results): OpenAI.
    return v === 'google' || v === 'anthropic' || v === 'mistral' ? v : 'openai';
  } catch {
    return 'openai';
  }
}

export async function setHostedSummaryChoice(choice: HostedSummaryChoice): Promise<void> {
  try {
    await AsyncStorage.setItem(HOSTED_SUMMARY_KEY, choice);
  } catch {
    /* non-fatal */
  }
}

export async function getHostedTranscriptionChoice(): Promise<HostedTranscriptionChoice> {
  try {
    const v = await AsyncStorage.getItem(HOSTED_TRANSCRIPTION_KEY);
    // Default since 1.5.0 (user-tested best results): OpenAI Whisper large-v3-turbo.
    return v === 'elevenlabs' || v === 'google' || v === 'microsoft' ? v : 'openai';
  } catch {
    return 'openai';
  }
}

export async function setHostedTranscriptionChoice(choice: HostedTranscriptionChoice): Promise<void> {
  try {
    await AsyncStorage.setItem(HOSTED_TRANSCRIPTION_KEY, choice);
  } catch {
    /* non-fatal */
  }
}

const LIVE_TRANSCRIPTION_KEY = 'airecap.pref.liveTranscriptionMinutes';
/**
 * Default live-transcription batch while recording (minutes of audio). 0 = off (transcribe after Finish).
 * 1 = every fragment as soon as it closes (fragments are 60 s), so after Finish only the last minute is
 * left. Costs no extra tokens — each fragment is still transcribed exactly once (resume cache); the only
 * extra spend is on recordings that are later discarded.
 */
export const DEFAULT_LIVE_TRANSCRIPTION_MINUTES = 1;

/**
 * How often (in minutes of recorded audio) the recording is transcribed in the background while it is
 * still being recorded. No Settings UI yet — on the roadmap (1 / 3 / 5 / 10 / 30 min); the setter is ready.
 */
export async function getLiveTranscriptionMinutes(): Promise<number> {
  try {
    const raw = await AsyncStorage.getItem(LIVE_TRANSCRIPTION_KEY);
    const v = raw === null ? NaN : Number(raw);
    return Number.isFinite(v) && v >= 0 && v <= 120 ? v : DEFAULT_LIVE_TRANSCRIPTION_MINUTES;
  } catch {
    return DEFAULT_LIVE_TRANSCRIPTION_MINUTES;
  }
}

export async function setLiveTranscriptionMinutes(minutes: number): Promise<void> {
  try {
    await AsyncStorage.setItem(LIVE_TRANSCRIPTION_KEY, String(Math.max(0, Math.round(minutes))));
  } catch {
    /* non-fatal */
  }
}

export async function setSummaryModel(model: string): Promise<void> {
  try {
    await AsyncStorage.setItem(SUMMARY_MODEL_KEY, model.trim());
  } catch {
    /* non-fatal */
  }
}

const DEFAULT_CONTEXT_KEY = 'airecap.pref.defaultContextId';
const ONBOARDED_KEY = 'airecap.pref.onboarded';

/** Last context the user picked; applied to new recordings (Product Plan §4 "ask after recording"). */
export async function getDefaultContextId(): Promise<string | null> {
  try {
    return (await AsyncStorage.getItem(DEFAULT_CONTEXT_KEY)) || null;
  } catch {
    return null;
  }
}

export async function setDefaultContextId(id: string | null): Promise<void> {
  try {
    if (id) await AsyncStorage.setItem(DEFAULT_CONTEXT_KEY, id);
    else await AsyncStorage.removeItem(DEFAULT_CONTEXT_KEY);
  } catch {
    /* non-fatal */
  }
}

export async function isOnboarded(): Promise<boolean> {
  try {
    return (await AsyncStorage.getItem(ONBOARDED_KEY)) === '1';
  } catch {
    return true; // never trap the user in onboarding if storage is unavailable
  }
}

export async function setOnboarded(): Promise<void> {
  try {
    await AsyncStorage.setItem(ONBOARDED_KEY, '1');
  } catch {
    /* non-fatal */
  }
}

const DONE_TASKS_PREFIX = 'airecap.pref.doneTasks.';

/** Indices of action items the user ticked off on a recap (UI state only; the recap itself is immutable). */
export async function getDoneTasks(recapId: string): Promise<number[]> {
  try {
    const raw = await AsyncStorage.getItem(DONE_TASKS_PREFIX + recapId);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((n): n is number => typeof n === 'number') : [];
  } catch {
    return [];
  }
}

export async function setDoneTasks(recapId: string, indices: number[]): Promise<void> {
  try {
    await AsyncStorage.setItem(DONE_TASKS_PREFIX + recapId, JSON.stringify(indices));
  } catch {
    /* non-fatal */
  }
}

const RECAP_MODELS_PREFIX = 'airecap.pref.recapModels.';

/** Per-recap model overrides for quality experiments (both optional → global defaults apply). */
/**
 * Models for ONE recording (Kopsavilkumu iestatījumi on the recap screen), overriding the defaults from
 * the Settings tab when it is regenerated / re-transcribed. `summaryModel` / `transcriptionModel` are
 * OpenRouter ids (own key); `summaryChoice` / `transcriptionChoice` are our hosted choices.
 */
export interface RecapModels {
  summaryModel?: string;
  transcriptionModel?: string;
  summaryChoice?: HostedSummaryChoice;
  transcriptionChoice?: HostedTranscriptionChoice;
  /** Language pinned for this recording (set when it was recorded with the real-time live transcript). */
  language?: string;
}

export async function getRecapModels(recapId: string): Promise<RecapModels> {
  try {
    const raw = await AsyncStorage.getItem(RECAP_MODELS_PREFIX + recapId);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? (parsed as RecapModels) : {};
  } catch {
    return {};
  }
}

export async function setRecapModels(recapId: string, models: RecapModels): Promise<void> {
  try {
    await AsyncStorage.setItem(RECAP_MODELS_PREFIX + recapId, JSON.stringify(models));
  } catch {
    /* non-fatal */
  }
}

const TRANSCRIPTION_COVERAGE_PREFIX = 'airecap.pref.transcriptionCoverage.';

/** How much of a recap's audio could not be transcribed (skipped chunks), for the "part missing" note. */
export interface TranscriptionCoverage {
  failedSeconds: number;
  failedChunks: number;
}

export async function getTranscriptionCoverage(recapId: string): Promise<TranscriptionCoverage> {
  try {
    const raw = await AsyncStorage.getItem(TRANSCRIPTION_COVERAGE_PREFIX + recapId);
    const p: unknown = raw ? JSON.parse(raw) : null;
    if (p && typeof p === 'object') {
      const o = p as Partial<TranscriptionCoverage>;
      return { failedSeconds: Number(o.failedSeconds) || 0, failedChunks: Number(o.failedChunks) || 0 };
    }
  } catch {
    /* ignore */
  }
  return { failedSeconds: 0, failedChunks: 0 };
}

export async function setTranscriptionCoverage(recapId: string, c: TranscriptionCoverage): Promise<void> {
  try {
    if (c.failedChunks > 0 || c.failedSeconds > 0) await AsyncStorage.setItem(TRANSCRIPTION_COVERAGE_PREFIX + recapId, JSON.stringify(c));
    else await AsyncStorage.removeItem(TRANSCRIPTION_COVERAGE_PREFIX + recapId); // a clean re-run clears the note
  } catch {
    /* non-fatal */
  }
}

const PROCESSING_PAUSED_KEY = 'airecap.pref.processingPaused';

/** True after a force-stop: the queue must not restart itself on the next launch. */
export async function getProcessingPaused(): Promise<boolean> {
  try {
    return (await AsyncStorage.getItem(PROCESSING_PAUSED_KEY)) === '1';
  } catch {
    return false;
  }
}

export async function setProcessingPaused(paused: boolean): Promise<void> {
  try {
    if (paused) await AsyncStorage.setItem(PROCESSING_PAUSED_KEY, '1');
    else await AsyncStorage.removeItem(PROCESSING_PAUSED_KEY);
  } catch {
    /* non-fatal */
  }
}

const AD_UNLOCK_KEY = 'airecap.pref.adUnlock';

/**
 * A recording earned with a rewarded ad and not used yet. Set when the ad's credit is spent, cleared when
 * a recording is finished — so discarding a recording, or one that couldn't start, doesn't cost the reward.
 */
export async function getAdUnlock(): Promise<boolean> {
  try {
    return (await AsyncStorage.getItem(AD_UNLOCK_KEY)) === '1';
  } catch {
    return false;
  }
}

export async function setAdUnlock(unlocked: boolean): Promise<void> {
  try {
    if (unlocked) await AsyncStorage.setItem(AD_UNLOCK_KEY, '1');
    else await AsyncStorage.removeItem(AD_UNLOCK_KEY);
  } catch {
    /* non-fatal */
  }
}

const DEV_TIER_OVERRIDE_KEY = 'airecap.pref.devTierOverride';
/** Developer-only forced plan for testing gating. null = no override (use real entitlements). */
export type DevTierOverride = 'free' | 'unlimited' | 'byok' | null;

export async function getDevTierOverride(): Promise<DevTierOverride> {
  try {
    const v = await AsyncStorage.getItem(DEV_TIER_OVERRIDE_KEY);
    return v === 'free' || v === 'unlimited' || v === 'byok' ? v : null;
  } catch {
    return null;
  }
}

export async function setDevTierOverride(tier: DevTierOverride): Promise<void> {
  try {
    if (tier === null) await AsyncStorage.removeItem(DEV_TIER_OVERRIDE_KEY);
    else await AsyncStorage.setItem(DEV_TIER_OVERRIDE_KEY, tier);
  } catch {
    /* non-fatal */
  }
}

const APP_LANGUAGE_KEY = 'airecap.pref.appLanguage';
/** 'auto' follows the device; otherwise a supported language code (validated in resolveLanguage). */
export type AppLanguage = 'auto' | (string & {});

export async function getAppLanguage(): Promise<AppLanguage> {
  try {
    const v = await AsyncStorage.getItem(APP_LANGUAGE_KEY);
    return v && v.length > 0 ? v : 'auto';
  } catch {
    return 'auto';
  }
}

export async function setAppLanguage(lang: AppLanguage): Promise<void> {
  try {
    await AsyncStorage.setItem(APP_LANGUAGE_KEY, lang);
  } catch {
    /* non-fatal */
  }
}

const AUDIO_QUALITY_KEY = 'airecap.pref.audioQuality';
/** Recording audio quality. 'standard' = 64 kbps AAC (smaller); 'high' = 128 kbps (richer). */
export type AudioQuality = 'standard' | 'high';
/** Maps a quality to the AAC encoder bitrate (bits/s) passed to the native recorder. */
export const AUDIO_QUALITY_BITRATE: Record<AudioQuality, number> = { standard: 64000, high: 128000 };

export async function getAudioQuality(): Promise<AudioQuality> {
  try {
    return (await AsyncStorage.getItem(AUDIO_QUALITY_KEY)) === 'high' ? 'high' : 'standard';
  } catch {
    return 'standard';
  }
}

export async function setAudioQuality(q: AudioQuality): Promise<void> {
  try {
    await AsyncStorage.setItem(AUDIO_QUALITY_KEY, q);
  } catch {
    /* non-fatal */
  }
}

const RECORDING_LANGUAGE_KEY = 'airecap.pref.recordingLanguage';
/** Transcription language hint for new recordings. 'auto' = let the model detect (default). Otherwise a
 * supported language code (same codes as the UI languages); passed to transcription as the language hint. */
export type RecordingLanguage = 'auto' | (string & {});

export async function getRecordingLanguage(): Promise<RecordingLanguage> {
  try {
    const v = await AsyncStorage.getItem(RECORDING_LANGUAGE_KEY);
    return v && v.length > 0 ? v : 'auto';
  } catch {
    return 'auto';
  }
}

/** Per-recap entries: the transcript cache (features/recap/transcriptResume) holds spoken text. */
const PER_RECAP_PREFIXES = ['airecap.pref.transcriptResume.', DONE_TASKS_PREFIX, RECAP_MODELS_PREFIX, TRANSCRIPTION_COVERAGE_PREFIX];

/** Forget everything stored about one recap (it is being deleted). */
export async function clearRecapPrefs(recapId: string): Promise<void> {
  try {
    await AsyncStorage.multiRemove(PER_RECAP_PREFIXES.map((p) => p + recapId));
  } catch {
    /* non-fatal: clearOrphanedRecapPrefs() removes it on the next launch */
  }
}

/**
 * Remove entries of recaps that no longer exist. The entries are listed BEFORE the recaps: the other way
 * round, a recap created in between would look deleted and lose its entries.
 */
export async function clearOrphanedRecapPrefs(listExistingIds: () => Promise<string[]>): Promise<void> {
  try {
    const keys = await AsyncStorage.getAllKeys();
    const existing = new Set(await listExistingIds());
    const stale = keys.filter((k) => {
      const prefix = PER_RECAP_PREFIXES.find((p) => k.startsWith(p));
      return prefix !== undefined && !existing.has(k.slice(prefix.length));
    });
    if (stale.length > 0) await AsyncStorage.multiRemove(stale);
  } catch {
    /* non-fatal */
  }
}

/** Transcription language for one recap: its pinned language if any, else the global setting. */
export async function getRecapLanguage(recapId: string): Promise<RecordingLanguage> {
  return (await getRecapModels(recapId)).language || (await getRecordingLanguage());
}

export async function setRecordingLanguage(lang: RecordingLanguage): Promise<void> {
  try {
    await AsyncStorage.setItem(RECORDING_LANGUAGE_KEY, lang);
  } catch {
    /* non-fatal */
  }
}

const LIVE_TRANSCRIPT_MODE_KEY = 'airecap.pref.liveTranscriptMode';
/** "standard" = transcript after recording (as before); "realtime" = words on screen while recording. */
export type LiveTranscriptPref = 'standard' | 'realtime';

export async function getLiveTranscriptPref(): Promise<LiveTranscriptPref> {
  try {
    return (await AsyncStorage.getItem(LIVE_TRANSCRIPT_MODE_KEY)) === 'realtime' ? 'realtime' : 'standard';
  } catch {
    return 'standard';
  }
}

export async function setLiveTranscriptPref(v: LiveTranscriptPref): Promise<void> {
  try {
    await AsyncStorage.setItem(LIVE_TRANSCRIPT_MODE_KEY, v);
  } catch {
    /* non-fatal */
  }
}
