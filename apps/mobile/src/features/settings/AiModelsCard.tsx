/**
 * "AI modeļi" card (1.5.0) — lives in Kopsavilkumu iestatījumi. One look for every plan:
 *  • Free / Unlimited / BYOK without a key → our hosted models: summary Gemini · Claude · OpenAI · Mistral,
 *    transcription ElevenLabs · Gemini · OpenAI · Microsoft.
 *  • With an own OpenRouter key → the tested quick picks Gemini · OpenAI · Cits… (full catalogue; the
 *    parent opens the model picker, which lists only text models for summary and only audio-capable
 *    models for transcription).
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
  refreshKey = 0,
  onOpenCatalog,
}: {
  hasKey: boolean;
  refreshKey?: number;
  onOpenCatalog: (kind: 'summary' | 'transcription') => void;
}) {
  const { t } = useTranslation();
  const th = useTheme();
  const [summaryChoice, setSummaryChoice] = useState<HostedSummaryChoice>('google');
  const [transcriptionChoice, setTranscriptionChoice] = useState<HostedTranscriptionChoice>('elevenlabs');
  const [model, setModel] = useState(DEFAULT_SUMMARY_MODEL);
  const [transcriptionModel, setTranscriptionModelState] = useState(DEFAULT_TRANSCRIPTION_MODEL);

  useEffect(() => {
    void (async () => {
      setSummaryChoice(await getHostedSummaryChoice());
      setTranscriptionChoice(await getHostedTranscriptionChoice());
      setModel((await getSummaryModel()) ?? DEFAULT_SUMMARY_MODEL);
      setTranscriptionModelState((await getTranscriptionModel()) ?? DEFAULT_TRANSCRIPTION_MODEL);
    })();
  }, [refreshKey]);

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
              void setSummaryModel(BYOK_SUMMARY_PRESETS[v]);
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
              void setTranscriptionModel(BYOK_TRANSCRIPTION_PRESETS[v]);
            }}
          />
          {transcriptionPick === 'other' ? custom(transcriptionModel, 'transcription') : null}
        </View>
        <Text style={[Type.caption, { color: th.text2 }]}>{t('ui.byokModelHint')}</Text>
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
            void setHostedSummaryChoice(v);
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
            void setHostedTranscriptionChoice(v);
          }}
          options={[
            { value: 'elevenlabs', label: 'ElevenLabs' },
            { value: 'google', label: 'Gemini' },
            { value: 'openai', label: 'OpenAI' },
            { value: 'microsoft', label: 'Microsoft' },
          ]}
        />
      </View>
      <Text style={[Type.caption, { color: th.text2 }]}>{t('ui.aiModelHint')}</Text>
    </Card>
  );
}

const styles = StyleSheet.create({
  customModel: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 4 },
});
