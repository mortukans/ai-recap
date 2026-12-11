/**
 * "AI modeļi" card (1.5.0) — lives in Kopsavilkumu iestatījumi. One look for every plan:
 *  • Free / Unlimited / BYOK without a key → our hosted models: summary Gemini · Claude · OpenAI · Mistral,
 *    transcription ElevenLabs · Gemini · OpenAI · Microsoft.
 *  • With an own OpenRouter key → the tested quick picks Gemini · OpenAI · Cits… (full catalogue; the
 *    parent opens the model picker, which lists only text models for summary and only audio-capable
 *    models for transcription).
 * Two places, two meanings:
 *  • Settings tab (no `recapId`) — the DEFAULT models for every new recording.
 *  • Kopsavilkumu iestatījumi on a recap (`recapId`) — models for THAT recording only, used when it is
 *    regenerated / re-transcribed; shows the default until changed, and "Kā noklusējumā" resets it.
 * Reads and saves the prefs itself; the parent bumps `refreshKey` after the catalogue picker changes one.
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { BYOK_SUMMARY_PRESETS, BYOK_TRANSCRIPTION_PRESETS, DEFAULT_SUMMARY_MODEL, DEFAULT_TRANSCRIPTION_MODEL } from '../../ai';
import { Card, Segmented } from '../../design/components';
import { Type } from '../../design/typography';
import { useTheme } from '../../design/useTheme';
import {
  type HostedSummaryChoice,
  type RecapModels,
  getRecapModels,
  setRecapModels,
  type HostedTranscriptionChoice,
  getHostedSummaryChoice,
  getHostedTranscriptionChoice,
  getSummaryModel,
  getTranscriptionModel,
  setHostedSummaryChoice,
  setHostedTranscriptionChoice,
  setSummaryModel,
  setTranscriptionModel,
} from '../../lib/prefs';

type Pick = 'gemini' | 'openai' | 'other';

export function AiModelsCard({
  hasKey,
  recapId,
  refreshKey = 0,
  onOpenCatalog,
}: {
  hasKey: boolean;
  /** Set → this recording's models (overrides); unset → the Settings defaults. */
  recapId?: string;
  refreshKey?: number;
  onOpenCatalog: (kind: 'summary' | 'transcription') => void;
}) {
  const { t } = useTranslation();
  const th = useTheme();
  const [summaryChoice, setSummaryChoice] = useState<HostedSummaryChoice>('openai');
  const [transcriptionChoice, setTranscriptionChoice] = useState<HostedTranscriptionChoice>('openai');
  const [model, setModel] = useState(DEFAULT_SUMMARY_MODEL);
  const [transcriptionModel, setTranscriptionModelState] = useState(DEFAULT_TRANSCRIPTION_MODEL);

  const [override, setOverride] = useState<RecapModels>({});
  const [localBump, setLocalBump] = useState(0);

  useEffect(() => {
    void (async () => {
      const o = recapId ? await getRecapModels(recapId) : {};
      setOverride(o);
      setSummaryChoice(o.summaryChoice ?? (await getHostedSummaryChoice()));
      setTranscriptionChoice(o.transcriptionChoice ?? (await getHostedTranscriptionChoice()));
      setModel(o.summaryModel ?? (await getSummaryModel()) ?? DEFAULT_SUMMARY_MODEL);
      setTranscriptionModelState(o.transcriptionModel ?? (await getTranscriptionModel()) ?? DEFAULT_TRANSCRIPTION_MODEL);
    })();
  }, [refreshKey, recapId, localBump]);

  // Saves go to this recording's overrides (recap mode) or to the defaults (Settings).
  const save = (patch: RecapModels) => {
    if (recapId) {
      const next = { ...override, ...patch };
      setOverride(next);
      void setRecapModels(recapId, next);
      return;
    }
    if (patch.summaryChoice) void setHostedSummaryChoice(patch.summaryChoice);
    if (patch.transcriptionChoice) void setHostedTranscriptionChoice(patch.transcriptionChoice);
    if (patch.summaryModel) void setSummaryModel(patch.summaryModel);
    if (patch.transcriptionModel) void setTranscriptionModel(patch.transcriptionModel);
  };
  const hasOverride = !!recapId && Object.values(override).some(Boolean);
  const resetLink = hasOverride ? (
    <Pressable
      onPress={() => {
        if (!recapId) return;
        void setRecapModels(recapId, {}).then(() => setLocalBump((b) => b + 1));
      }}
      accessibilityRole="button"
      hitSlop={6}>
      <Text style={[Type.buttonMini, { color: th.accentText }]}>{t('ui.useDefaultModels')}</Text>
    </Pressable>
  ) : null;
  const hint = recapId ? t('ui.recapModelsHint') : null;

  const summaryPick: Pick = model === BYOK_SUMMARY_PRESETS.gemini ? 'gemini' : model === BYOK_SUMMARY_PRESETS.openai ? 'openai' : 'other';
  const transcriptionPick: Pick =
    transcriptionModel === BYOK_TRANSCRIPTION_PRESETS.gemini ? 'gemini' : transcriptionModel === BYOK_TRANSCRIPTION_PRESETS.openai ? 'openai' : 'other';
  const pickOptions: { value: Pick; label: string }[] = [
    { value: 'gemini', label: 'Gemini' },
    { value: 'openai', label: 'OpenAI' },
    { value: 'other', label: t('ui.otherModel') },
  ];

  const custom = (value: string, kind: 'summary' | 'transcription') => (
    <Pressable onPress={() => onOpenCatalog(kind)} accessibilityRole="button" style={styles.customModel} hitSlop={6}>
      <Text style={[Type.meta, { color: th.text2, flex: 1 }]} numberOfLines={1}>
        {value}
      </Text>
      <Text style={[Type.buttonMini, { color: th.accentText }]}>{t('ui.change')}</Text>
    </Pressable>
  );

  if (hasKey) {
    return (
      <Card style={{ gap: 16 }}>
        <View style={{ gap: 8 }}>
          <Text style={[Type.metaStrong, { color: th.text }]}>{t('ui.summaryModelRow')}</Text>
          <Segmented<Pick>
            value={summaryPick}
            options={pickOptions}
            onChange={(v) => {
              if (v === 'other') return onOpenCatalog('summary');
              setModel(BYOK_SUMMARY_PRESETS[v]);
              save({ summaryModel: BYOK_SUMMARY_PRESETS[v] });
            }}
          />
          {summaryPick === 'other' ? custom(model, 'summary') : null}
        </View>
        <View style={{ gap: 8 }}>
          <Text style={[Type.metaStrong, { color: th.text }]}>{t('ui.transcriptionModelRow')}</Text>
          <Segmented<Pick>
            value={transcriptionPick}
            options={pickOptions}
            onChange={(v) => {
              if (v === 'other') return onOpenCatalog('transcription');
              setTranscriptionModelState(BYOK_TRANSCRIPTION_PRESETS[v]);
              save({ transcriptionModel: BYOK_TRANSCRIPTION_PRESETS[v] });
            }}
          />
          {transcriptionPick === 'other' ? custom(transcriptionModel, 'transcription') : null}
        </View>
        {/* Settings: no explanation text (user decision); a recording's sheet says it is for this recording only. */}
        {hint ? <Text style={[Type.caption, { color: th.text2 }]}>{hint}</Text> : null}
        {resetLink}
      </Card>
    );
  }

  return (
    <Card style={{ gap: 16 }}>
      <View style={{ gap: 8 }}>
        <Text style={[Type.metaStrong, { color: th.text }]}>{t('ui.summaryModelRow')}</Text>
        <Segmented<HostedSummaryChoice>
          value={summaryChoice}
          onChange={(v) => {
            setSummaryChoice(v);
            save({ summaryChoice: v });
          }}
          options={[
            { value: 'google', label: 'Gemini' },
            { value: 'anthropic', label: 'Claude' },
            { value: 'openai', label: 'OpenAI' },
            { value: 'mistral', label: 'Mistral' },
          ]}
        />
      </View>
      <View style={{ gap: 8 }}>
        <Text style={[Type.metaStrong, { color: th.text }]}>{t('ui.transcriptionModelRow')}</Text>
        <Segmented<HostedTranscriptionChoice>
          value={transcriptionChoice}
          onChange={(v) => {
            setTranscriptionChoice(v);
            save({ transcriptionChoice: v });
          }}
          options={[
            { value: 'elevenlabs', label: 'ElevenLabs' },
            { value: 'google', label: 'Gemini' },
            { value: 'openai', label: 'OpenAI' },
            { value: 'microsoft', label: 'Microsoft' },
          ]}
        />
      </View>
      {hint ? <Text style={[Type.caption, { color: th.text2 }]}>{hint}</Text> : null}
      {resetLink}
    </Card>
  );
}

const styles = StyleSheet.create({
  customModel: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 4 },
});
