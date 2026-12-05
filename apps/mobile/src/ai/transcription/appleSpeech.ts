/**
 * On-device transcription via Apple's Speech framework (Product Plan §7 Option C).
 * Transcribes each recorded audio chunk (≤ chunk length, within Apple's per-request limits) and
 * places the text on the recap timeline using chunk offsets. No external key or cost.
 *
 * NOTE: Latvian may not be supported by Apple on-device recognition; it falls back to en-US in the
 * native layer. A hosted provider (Speechmatics/Whisper) remains the path for production LV quality.
 */
import { Recorder } from '@ai-recap/recorder';
import { chunksRepo } from '../../db';
import { chunkUri } from '../../features/recap/audioUri';
import { throwIfAborted } from '../http';
import type {
  TranscriptionInput,
  TranscriptionProvider,
  TranscriptionResult,
  TranscriptionResultSegment,
} from '../types';

/** App language code → an Apple Speech locale id. Native falls back to en-US for anything unsupported. */
const APPLE_LOCALES: Record<string, string> = {
  en: 'en-US', lv: 'lv-LV', es: 'es-ES', pt: 'pt-BR', fr: 'fr-FR', de: 'de-DE', it: 'it-IT', nl: 'nl-NL',
  ru: 'ru-RU', uk: 'uk-UA', pl: 'pl-PL', cs: 'cs-CZ', sk: 'sk-SK', ro: 'ro-RO', hu: 'hu-HU', bg: 'bg-BG',
  el: 'el-GR', tr: 'tr-TR', sv: 'sv-SE', nb: 'nb-NO', da: 'da-DK', fi: 'fi-FI', et: 'et-EE', lt: 'lt-LT',
  hr: 'hr-HR', sr: 'sr-RS', sl: 'sl-SI', ca: 'ca-ES', 'zh-Hans': 'zh-CN', 'zh-Hant': 'zh-TW', ja: 'ja-JP',
  ko: 'ko-KR', th: 'th-TH', vi: 'vi-VN', id: 'id-ID', ms: 'ms-MY', hi: 'hi-IN',
};

function localeFor(hint: TranscriptionInput['languageHint']): string {
  if (!hint || hint === 'auto') return 'lv-LV'; // default; native falls back to en-US if unsupported
  return APPLE_LOCALES[hint] ?? 'en-US';
}

export class AppleSpeechTranscriber implements TranscriptionProvider {
  readonly supportsDiarization = false;
  readonly runsOnDevice = true;

  async transcribe(input: TranscriptionInput): Promise<TranscriptionResult> {
    const chunks = await chunksRepo.listChunks(input.recapId);
    const locale = localeFor(input.languageHint);
    const lang = locale.split('-')[0] ?? 'lv';

    const segments: TranscriptionResultSegment[] = [];
    let durationSeconds = 0;
    for (const chunk of chunks) {
      throwIfAborted(input.signal); // a force-stop takes effect at the next chunk (one native request cannot be cancelled)
      durationSeconds = Math.max(durationSeconds, chunk.startOffset + chunk.duration);
      let text = '';
      try {
        text = await Recorder.transcribeFile(chunkUri(input.recapId, chunk.relativePath), locale);
      } catch {
        text = '';
      }
      if (text.trim().length > 0) {
        segments.push({
          startTime: chunk.startOffset,
          endTime: chunk.startOffset + chunk.duration,
          speakerLabel: null,
          language: lang,
          text: text.trim(),
        });
      }
    }

    return { segments, detectedLanguages: [lang], durationSeconds };
  }
}
