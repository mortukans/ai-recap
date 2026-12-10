/**
 * Iestatījumi (HANDOFF.md §5.7): dark plan card with stat tiles, "AI modeļi · OpenRouter" group,
 * "Ierakstīšana" group, usage tiles, storage card with retention segmented control, destructive
 * delete, and About. Key management lives in sheets behind the key rows.
 */
import { DEFAULT_SETTINGS, startOfWeek, weeklyQuotaState } from '@ai-recap/core';
import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Colors } from '@/constants/theme';
import { BYOK_SUMMARY_PRESETS, BYOK_TRANSCRIPTION_PRESETS, DEFAULT_SUMMARY_MODEL, DEFAULT_TRANSCRIPTION_MODEL, type LlmModel, getByokLLMProvider } from '../../ai';
import { supabase } from '../../api/supabase';
import { recapsRepo, usageRepo } from '../../db';
import type { UsageSummary } from '../../db/repositories/usage';
import { Button, Card, Group, Input, Rise, Row, SectionLabel, Segmented } from '../../design/components';
import { startOfMonth } from '../../design/format';
import { Icon, LogoMark } from '../../design/icons';
import { Lottie } from '../../design/Lottie';
import { Sheet } from '../../design/Sheet';
import { BRAND, Layout } from '../../design/tokens';
import { Type } from '../../design/typography';
import { useTheme } from '../../design/useTheme';
import { LanguagePicker } from '../../features/settings/LanguagePicker';
import { ModelPicker } from '../../features/settings/ModelPicker';
import { WatchAdSheet } from '../../features/paywall/WatchAdSheet';
import { applyAudioRetention, deleteAllRecordings, formatBytes, getAudioStorageBytes } from '../../features/storage/audioStorage';
import i18n, { resolveLanguage } from '../../i18n';
import { languageNativeName } from '../../i18n/languages';
import { DEV_TOOLS_ENABLED } from '../../lib/devtools';
import {
  type AppLanguage,
  type AudioQuality,
  type DevTierOverride,
  type HostedSummaryChoice,
  type HostedTranscriptionChoice,
  type RecordingLanguage,
  getAppLanguage,
  setAppLanguage,
  getAudioQuality,
  getAudioRetentionDays,
  getDevTierOverride,
  getHostedSummaryChoice,
  getHostedTranscriptionChoice,
  getRecordingLanguage,
  getSummaryModel,
  getTranscriptionModel,
  setAudioQuality,
  setAudioRetentionDays,
  setDevTierOverride,
  setHostedSummaryChoice,
  setHostedTranscriptionChoice,
  setRecordingLanguage,
  setSummaryModel,
  setTranscriptionModel,
} from '../../lib/prefs';
import { processingCoordinator } from '../../processing/coordinator';
import { applyDevTierOverride } from '../../purchases/entitlements';
import { useCapabilities } from '../../purchases/useCapabilities';
import { clearOpenRouterKey, getOpenRouterKey, setOpenRouterKey } from '../../security/byok-store';

type Retention = '7' | '30' | '90' | 'always';
type DevTierSeg = 'off' | 'free' | 'unlimited' | 'byok';

export default function SettingsScreen() {
  const { t } = useTranslation();
  const th = useTheme();
  const legacy = Colors[th.scheme];
  const router = useRouter();
  const caps = useCapabilities();
  // BYOK and Unlimited both lift the weekly cap now, so check the key path first to keep the label right.
  const planName = caps.byokEnabled ? 'BYOK' : caps.maxRecapsPerWeek === null ? 'Unlimited' : t('ui.planFree');

  const [hasKey, setHasKey] = useState(false);
  const [keyVerified, setKeyVerified] = useState(false);
  const [accountId, setAccountId] = useState<string | null>(null);
  const [keyInput, setKeyInput] = useState('');
  const [model, setModel] = useState(DEFAULT_SUMMARY_MODEL);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [transcriptionModel, setTranscriptionModelState] = useState(DEFAULT_TRANSCRIPTION_MODEL);
  const [models, setModels] = useState<LlmModel[]>([]);
  const [picker, setPicker] = useState<'summary' | 'transcription' | null>(null);
  const [langPicker, setLangPicker] = useState(false);
  const [sheet, setSheet] = useState<'key' | null>(null);
  const [audioBytes, setAudioBytes] = useState<number | null>(null);
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [retentionDays, setRetentionDays] = useState<number | null>(null);
  const [appLanguage, setAppLanguageState] = useState<AppLanguage>('auto');
  const [summaryChoice, setSummaryChoice] = useState<HostedSummaryChoice>('google');
  const [transcriptionChoice, setTranscriptionChoice] = useState<HostedTranscriptionChoice>('elevenlabs');
  const [startedThisWeek, setStartedThisWeek] = useState(0);
  const [devTier, setDevTier] = useState<DevTierSeg>('off');
  const [adPreview, setAdPreview] = useState(false);
  const [audioQuality, setAudioQualityState] = useState<AudioQuality>('standard');
  const [recordingLanguage, setRecordingLanguageState] = useState<RecordingLanguage>('auto');
  const [recLangPicker, setRecLangPicker] = useState(false);

  const refreshStorage = useCallback(async () => setAudioBytes(await getAudioStorageBytes()), []);

  const loadModels = useCallback(async () => {
    try {
      const list = await getByokLLMProvider().availableModels();
      setModels(list);
      setKeyVerified(list.length > 0);
    } catch {
      setModels([]);
      setKeyVerified(false);
    }
  }, []);

  useEffect(() => {
    (async () => {
      const keyPresent = (await getOpenRouterKey()) !== null;
      setHasKey(keyPresent);
      setModel((await getSummaryModel()) ?? DEFAULT_SUMMARY_MODEL);
      setTranscriptionModelState((await getTranscriptionModel()) ?? DEFAULT_TRANSCRIPTION_MODEL);
      setRetentionDays(await getAudioRetentionDays());
      setAppLanguageState(await getAppLanguage());
      setSummaryChoice(await getHostedSummaryChoice());
      setTranscriptionChoice(await getHostedTranscriptionChoice());
      setStartedThisWeek(await recapsRepo.countNonFailedSince(startOfWeek(Date.now())));
      setAudioQualityState(await getAudioQuality());
      setRecordingLanguageState(await getRecordingLanguage());
      if (DEV_TOOLS_ENABLED) setDevTier((await getDevTierOverride()) ?? 'off');
      void refreshStorage();
      usageRepo.summarizeUsageSince(startOfMonth()).then(setUsage).catch(() => undefined);
      if (keyPresent) void loadModels();
    })();
    supabase.auth
      .getSession()
      .then(({ data }) => setAccountId(data.session?.user.id ?? null))
      .catch(() => setAccountId(null));
  }, [loadModels, refreshStorage]);

  const onRetention = async (value: Retention) => {
    const days = value === 'always' ? null : Number(value);
    setRetentionDays(days);
    await setAudioRetentionDays(days);
    await applyAudioRetention();
    await refreshStorage();
  };

  const onDeleteAll = () => {
    Alert.alert(t('ui.deleteAll'), t('home.deleteMessage'), [
      { text: t('ui.cancel'), style: 'cancel' },
      { text: t('home.delete'), style: 'destructive', onPress: () => void deleteAllRecordings().then(refreshStorage) },
    ]);
  };

  const onSaveKey = async () => {
    if (keyInput.trim()) {
      await setOpenRouterKey(keyInput.trim());
      setHasKey(true);
      setKeyInput('');
      void loadModels();
    }
    setSheet(null);
  };

  const onTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const list = await getByokLLMProvider().availableModels();
      setModels(list);
      setKeyVerified(list.length > 0);
      setTestResult(list.length > 0 ? t('ui.testOk', { count: list.length }) : t('ui.noModels'));
    } catch (e) {
      setKeyVerified(false);
      setTestResult(e instanceof Error ? e.message : t('ui.connectionFailed'));
    } finally {
      setTesting(false);
    }
  };

  const onRemoveKey = async () => {
    await clearOpenRouterKey();
    setHasKey(false);
    setKeyVerified(false);
    setModels([]);
    setSheet(null);
  };

  const onPickModel = async (id: string) => {
    if (picker === 'transcription') {
      setTranscriptionModelState(id);
      await setTranscriptionModel(id || DEFAULT_TRANSCRIPTION_MODEL);
    } else {
      setModel(id);
      await setSummaryModel(id);
    }
  };

  const onDevTier = async (v: DevTierSeg) => {
    const tier: DevTierOverride = v === 'off' ? null : v;
    setDevTier(v);
    await setDevTierOverride(tier);
    applyDevTierOverride(tier); // caps update live via the entitlements subscription
  };

  const onAudioQuality = async (v: AudioQuality) => {
    setAudioQualityState(v);
    await setAudioQuality(v);
  };

  const retentionValue: Retention = retentionDays === null ? 'always' : (String(retentionDays) as Retention);
  const costEur = usage ? usage.estimatedCostMicros / 1_000_000 : 0;
  // AI models (1.5.0): one card for every plan. Free and Unlimited (and BYOK without a key) pick our hosted
  // models; with an own key the same card shows the key row and the tested quick picks + "Cits…" (full
  // OpenRouter catalogue — summary lists only chat models, transcription only models that hear audio).
  const showKeyRow = caps.byokEnabled || hasKey;
  type Pick = 'gemini' | 'openai' | 'other';
  const summaryPick: Pick = model === BYOK_SUMMARY_PRESETS.gemini ? 'gemini' : model === BYOK_SUMMARY_PRESETS.openai ? 'openai' : 'other';
  const transcriptionPick: Pick =
    transcriptionModel === BYOK_TRANSCRIPTION_PRESETS.gemini ? 'gemini' : transcriptionModel === BYOK_TRANSCRIPTION_PRESETS.openai ? 'openai' : 'other';
  const pickOptions: { value: Pick; label: string }[] = [
    { value: 'gemini', label: 'Gemini' },
    { value: 'openai', label: 'OpenAI' },
    { value: 'other', label: t('ui.otherModel') },
  ];
  const onSummaryPick = (v: Pick) => {
    if (v === 'other') return setPicker('summary');
    const id = BYOK_SUMMARY_PRESETS[v];
    setModel(id);
    void setSummaryModel(id);
  };
  const onTranscriptionPick = (v: Pick) => {
    if (v === 'other') return setPicker('transcription');
    const id = BYOK_TRANSCRIPTION_PRESETS[v];
    setTranscriptionModelState(id);
    void setTranscriptionModel(id);
  };
  const quota = weeklyQuotaState(startedThisWeek, caps.maxRecapsPerWeek);
  let rise = 0;

  return (
    <SafeAreaView style={[styles.fill, { backgroundColor: th.bg }]} edges={['top']}>
      <ScrollView contentContainerStyle={styles.content}>
        <Rise index={rise++}>
          <Text style={[Type.screenTitle, { color: th.text }]}>{t('tabs.settings')}</Text>
        </Rise>

        {/* Plan card — ink in both themes. */}
        <Rise index={rise++}>
          <Pressable onPress={() => router.push('/paywall')} style={[styles.plan, th.shadows.float]}>
            <View style={styles.between}>
              <View style={{ gap: 2 }}>
                <Text style={[Type.meta, { color: '#A6A29B' }]}>{t('ui.plan')}</Text>
                <Text style={[Type.detailTitle, { color: BRAND.amber, fontFamily: 'Newsreader_400Regular' }]}>{planName}</Text>
              </View>
              <View style={{ width: 44, height: 44 }}>
                <Lottie name="logo-mark" style={{ width: 44, height: 44 }} />
              </View>
            </View>
            <View style={styles.tiles}>
              <View style={styles.planTile}>
                <Text style={[Type.body, { fontSize: 20, lineHeight: 24, fontFamily: 'HankenGrotesk_600SemiBold', color: BRAND.bone }]}>{caps.maxRecordingMinutes} min</Text>
                <Text style={[Type.caption, { color: '#A6A29B' }]}>{t('ui.maxDuration')}</Text>
              </View>
              <View style={styles.planTile}>
                <Text style={[Type.body, { fontSize: 20, lineHeight: 24, fontFamily: 'HankenGrotesk_600SemiBold', color: BRAND.bone }]}>
                  {caps.maxRecapsPerWeek === null ? t('ui.noLimit') : String(quota.remaining ?? caps.maxRecapsPerWeek)}
                </Text>
                <Text style={[Type.caption, { color: '#A6A29B' }]}>{t('ui.recapsLeft')}</Text>
              </View>
            </View>
          </Pressable>
        </Rise>

        <Rise index={rise++} style={{ gap: 8 }}>
          <SectionLabel>{t('ui.general')}</SectionLabel>
          <Group>
            <Row
              title={t('ui.appLanguage')}
              value={appLanguage === 'auto' ? t('ui.langAuto') : languageNativeName(appLanguage)}
              onPress={() => setLangPicker(true)}
              chevron
            />
            <Row
              title={t('ui.forceStop')}
              subtitle={t('ui.forceStopHint')}
              onPress={() => void processingCoordinator.forceStop()}
              right={<View style={{ width: 10, height: 10, borderRadius: 2, backgroundColor: th.record }} />}
              last
            />
          </Group>
        </Rise>

        <Rise index={rise++} style={{ gap: 8 }}>
          <SectionLabel>{t('ui.aiModels')}</SectionLabel>
          <Card style={{ gap: 16 }}>
            {showKeyRow ? (
              <Pressable onPress={() => setSheet('key')} accessibilityRole="button" style={[styles.keyRow, { borderBottomColor: th.line }]}>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={[Type.metaStrong, { color: th.text }]}>{t('ui.ownKey')}</Text>
                  <Text style={[Type.meta, { color: th.text2 }]} numberOfLines={1}>
                    {hasKey ? t('ui.keyInKeychain') : t('ui.keyNotAdded')}
                  </Text>
                </View>
                {hasKey && keyVerified ? (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Icon name="check" size={14} color={th.success} strokeWidth={2.5} />
                    <Text style={[Type.metaStrong, { color: th.success }]}>{t('ui.connected')}</Text>
                  </View>
                ) : (
                  <Text style={[Type.buttonMini, { color: th.accentText }]}>{hasKey ? t('ui.manageKey') : t('ui.add')}</Text>
                )}
              </Pressable>
            ) : null}

            {hasKey ? (
              <>
                <View style={{ gap: 8 }}>
                  <Text style={[Type.metaStrong, { color: th.text }]}>{t('ui.summaryModelRow')}</Text>
                  <Segmented<Pick> value={summaryPick} onChange={onSummaryPick} options={pickOptions} />
                  {summaryPick === 'other' ? (
                    <Pressable onPress={() => setPicker('summary')} accessibilityRole="button" style={styles.customModel} hitSlop={6}>
                      <Text style={[Type.meta, { color: th.text2, flex: 1 }]} numberOfLines={1}>
                        {model}
                      </Text>
                      <Text style={[Type.buttonMini, { color: th.accentText }]}>{t('ui.change')}</Text>
                    </Pressable>
                  ) : null}
                </View>
                <View style={{ gap: 8 }}>
                  <Text style={[Type.metaStrong, { color: th.text }]}>{t('ui.transcriptionModelRow')}</Text>
                  <Segmented<Pick> value={transcriptionPick} onChange={onTranscriptionPick} options={pickOptions} />
                  {transcriptionPick === 'other' ? (
                    <Pressable onPress={() => setPicker('transcription')} accessibilityRole="button" style={styles.customModel} hitSlop={6}>
                      <Text style={[Type.meta, { color: th.text2, flex: 1 }]} numberOfLines={1}>
                        {transcriptionModel}
                      </Text>
                      <Text style={[Type.buttonMini, { color: th.accentText }]}>{t('ui.change')}</Text>
                    </Pressable>
                  ) : null}
                </View>
                <Text style={[Type.caption, { color: th.text2 }]}>{t('ui.byokModelHint')}</Text>
              </>
            ) : (
              <>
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
              </>
            )}
          </Card>
        </Rise>

        <Rise index={rise++} style={{ gap: 8 }}>
          <SectionLabel>{t('ui.recordingSection')}</SectionLabel>
          <Group>
            <Row
              title={t('ui.language')}
              value={recordingLanguage === 'auto' ? t('ui.languageAuto') : languageNativeName(recordingLanguage)}
              onPress={() => setRecLangPicker(true)}
              chevron
            />
            {/* Chunk length is a fixed pipeline constant — read-only, no chevron. */}
            <Row title={t('ui.chunkLength')} value={`${DEFAULT_SETTINGS.chunkDurationSeconds} s`} last />
          </Group>
          <Card style={{ gap: 10 }}>
            <Text style={[Type.body, { fontSize: 16, lineHeight: 20, color: th.text }]}>{t('ui.audioQuality')}</Text>
            <Segmented<AudioQuality>
              value={audioQuality}
              onChange={(v) => void onAudioQuality(v)}
              options={[
                { value: 'standard', label: t('ui.standard') },
                { value: 'high', label: t('ui.audioHigh') },
              ]}
            />
            <Text style={[Type.caption, { color: th.text2 }]}>{t('ui.audioQualityHint')}</Text>
          </Card>
        </Rise>

        <Rise index={rise++} style={{ gap: 8 }}>
          <SectionLabel>{t('ui.usage')}</SectionLabel>
          <View style={styles.tiles}>
            <Card style={styles.tile}>
              <Text style={[Type.tileNumber, { color: th.text }]}>{usage ? Math.round(usage.recordingSeconds / 60) : '…'}</Text>
              <Text style={[Type.caption, { color: th.text2 }]}>{t('ui.minRecorded')}</Text>
            </Card>
            <Card style={styles.tile}>
              <Text style={[Type.tileNumber, { color: th.text }]}>{usage ? `${((usage.inputTokens + usage.outputTokens) / 1000).toFixed(1)}k` : '…'}</Text>
              <Text style={[Type.caption, { color: th.text2 }]}>{t('ui.aiTokens')}</Text>
            </Card>
            <Card style={styles.tile}>
              <Text style={[Type.tileNumber, { color: th.accentText }]}>{usage ? `€${costEur.toFixed(2)}` : '…'}</Text>
              <Text style={[Type.caption, { color: th.text2 }]}>{t('ui.ownKeyCost')}</Text>
            </Card>
          </View>
        </Rise>

        <Rise index={rise++} style={{ gap: 8 }}>
          <SectionLabel>{t('ui.storage')}</SectionLabel>
          <Card style={{ gap: 14 }}>
            <View style={styles.between}>
              <Text style={[Type.body, { fontSize: 16, lineHeight: 20, color: th.text }]}>{t('ui.audioOnDevice')}</Text>
              <Text style={[Type.input15, { color: th.text2 }]}>{audioBytes === null ? '…' : formatBytes(audioBytes)}</Text>
            </View>
            <View style={{ gap: 8 }}>
              <Text style={[Type.meta, { color: th.text2 }]}>{t('ui.retentionHint')}</Text>
              <Segmented<Retention>
                value={retentionValue}
                onChange={(v) => void onRetention(v)}
                options={[
                  { value: '7', label: t('ui.days', { n: 7 }) },
                  { value: '30', label: t('ui.days', { n: 30 }) },
                  { value: '90', label: t('ui.days', { n: 90 }) },
                  { value: 'always', label: t('ui.always') },
                ]}
              />
            </View>
          </Card>
          <Button label={t('ui.deleteAll')} variant="destructive" height={48} onPress={onDeleteAll} textStyle={Type.buttonSmall} />
        </Rise>

        {DEV_TOOLS_ENABLED ? (
          <Rise index={rise++} style={{ gap: 8 }}>
            {/* Developer-only; English, never user-facing. Absent from the public App Store binary. */}
            <SectionLabel>Developer</SectionLabel>
            <Card style={{ gap: 10 }}>
              <Text style={[Type.meta, { color: th.text2 }]}>
                Force a plan for testing gating. Internal/dev builds only — not in the App Store release.
              </Text>
              <Segmented<DevTierSeg>
                value={devTier}
                onChange={(v) => void onDevTier(v)}
                options={[
                  { value: 'off', label: 'Off' },
                  { value: 'free', label: 'Free' },
                  { value: 'unlimited', label: 'Unltd' },
                  { value: 'byok', label: 'BYOK' },
                ]}
              />
              <Text style={[Type.caption, { color: th.text3 }]}>
                {devTier === 'off' ? 'Using real entitlements.' : `Forcing ${devTier}. BYOK still needs a key for actual calls.`}
              </Text>
              <Button label="Preview rewarded-ad sheet" variant="secondary" height={44} onPress={() => setAdPreview(true)} textStyle={Type.buttonSmall} />
              <Text style={[Type.caption, { color: th.text3 }]}>Opens the watch-an-ad sheet and plays a test ad — no need to hit the weekly limit.</Text>
            </Card>
          </Rise>
        ) : null}

        <Rise index={rise++} style={{ gap: 8 }}>
          <SectionLabel>{t('ui.about')}</SectionLabel>
          <Group>
            <Row title={t('settings.version')} value={`${Constants.expoConfig?.version ?? '0.0.1'} (${Constants.nativeBuildVersion ?? '-'})`} />
            <Row title={t('settings.accountId')} subtitle={accountId ?? '—'} last />
          </Group>
          <Text style={[Type.caption, { color: th.text2, paddingHorizontal: 2 }]}>{t('settings.accountIdHint')}</Text>
          <View style={{ alignItems: 'center', paddingTop: 12, gap: 6 }}>
            <LogoMark size={28} dot={th.record} />
            <Text style={[Type.caption, { color: th.text3 }]}>AI Recap</Text>
          </View>
        </Rise>
      </ScrollView>

      <ModelPicker
        visible={picker !== null}
        title={picker === 'transcription' ? t('settings.transcriptionModel') : t('settings.summaryModel')}
        models={models}
        selectedId={picker === 'transcription' ? transcriptionModel : model}
        requireModality={picker === 'transcription' ? 'audio' : undefined}
        palette={legacy}
        onSelect={(mid) => void onPickModel(mid)}
        onClose={() => setPicker(null)}
      />

      <LanguagePicker
        visible={langPicker}
        selectedCode={appLanguage}
        palette={legacy}
        onSelect={(code) => {
          setAppLanguageState(code);
          void setAppLanguage(code);
          void i18n.changeLanguage(resolveLanguage(code));
        }}
        onClose={() => setLangPicker(false)}
      />

      <LanguagePicker
        visible={recLangPicker}
        selectedCode={recordingLanguage}
        palette={legacy}
        title={t('ui.recordingLanguageTitle')}
        onSelect={(code) => {
          setRecordingLanguageState(code);
          void setRecordingLanguage(code);
        }}
        onClose={() => setRecLangPicker(false)}
      />

      <Sheet visible={sheet === 'key'} onClose={() => setSheet(null)} title={t('ui.keySheetTitle')}>
        <Text style={[Type.meta, { color: th.text2 }]}>{t('ui.keySheetText')}</Text>
        <Input
          value={keyInput}
          onChangeText={setKeyInput}
          placeholder={hasKey ? t('settings.keySavedPlaceholder') : 'sk-or-...'}
          autoCapitalize="none"
          autoCorrect={false}
          secureTextEntry
        />
        {testResult ? <Text style={[Type.meta, { color: th.text2 }]}>{testResult}</Text> : null}
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <Button label={t('ui.save')} height={48} flex={1} onPress={() => void onSaveKey()} disabled={!keyInput.trim() && !hasKey} />
          {hasKey ? (
            <Pressable onPress={() => void onTest()} disabled={testing} style={[styles.secondaryBtn, { backgroundColor: th.surface, borderColor: th.line }]}>
              {testing ? <ActivityIndicator color={th.text} /> : <Text style={[Type.buttonSmall, { color: th.text }]}>{t('ui.testConnection')}</Text>}
            </Pressable>
          ) : null}
        </View>
        {hasKey ? <Button label={t('ui.removeKey')} variant="destructive" height={44} onPress={() => void onRemoveKey()} /> : null}
      </Sheet>

      {DEV_TOOLS_ENABLED ? (
        <WatchAdSheet
          visible={adPreview}
          onClose={() => setAdPreview(false)}
          onSeePlans={() => {
            setAdPreview(false);
            router.push('/paywall');
          }}
          onUnlock={async () => {
            setAdPreview(false);
            Alert.alert('Reward granted ✓', 'The rewarded-ad flow completed. (Dev preview — no recording started.)');
            return true;
          }}
        />
      ) : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  keyRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingBottom: 14, marginBottom: -2, borderBottomWidth: 1 },
  customModel: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 4 },
  fill: { flex: 1 },
  content: { paddingHorizontal: Layout.screenPadding, paddingTop: 12, paddingBottom: Layout.tabBarClearance, gap: 22 },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  plan: { backgroundColor: '#16181D', borderRadius: 20, padding: 18, gap: 14, overflow: 'hidden' },
  tiles: { flexDirection: 'row', gap: 10 },
  planTile: { flex: 1, gap: 2, padding: 12, paddingHorizontal: 14, borderRadius: 12, backgroundColor: 'rgba(255,255,255,0.08)' },
  tile: { flex: 1, gap: 4, padding: 14, borderRadius: 16 },
  secondaryBtn: { flex: 1, height: 48, borderRadius: 24, borderWidth: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
});
