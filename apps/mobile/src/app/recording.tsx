/**
 * Ieraksta — the recording screen (HANDOFF.md §5.2). Live indicator + context chip on top, the big
 * Newsreader timer with an amber halo, a live waveform, chunk/language line, Pauzēt + Pabeigt.
 */
import { formatTimestamp, recordingLimitState } from '@ai-recap/core';
import { useKeepAwake } from 'expo-keep-awake';
import { useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, AppState, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { contextsRepo } from '../db';
import { Button, Chip, Dot, IconButton, LiveIndicator } from '../design/components';
import { LiveWaveform, VoiceHalo } from '../design/LiveWaveform';
import { Layout } from '../design/tokens';
import { Type } from '../design/typography';
import { useTheme } from '../design/useTheme';
import { builtinName } from '../features/contexts/builtinMeta';
import { ContextPicker } from '../features/contexts/ContextPicker';
import { useLiveTranscript } from '../features/recording/useLiveTranscript';
import { useRecording } from '../features/recording/useRecording';
import { languageNativeName } from '../i18n/languages';
import { registerRecordingControls } from '../features/recording/watchBridge';
import { processingCoordinator } from '../processing/coordinator';
import { useCapabilities } from '../purchases/useCapabilities';

export default function RecordingScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const th = useTheme();
  useKeepAwake();
  const { status, seconds, error, start, pause, resume, finish, cancel, chunkCount, contextId, setContext, level, recapId } = useRecording();
  const insets = useSafeAreaInsets();
  const caps = useCapabilities();
  const limit = recordingLimitState(seconds, caps.maxRecordingMinutes);
  const autoStopped = useRef(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [contextName, setContextName] = useState<string>('');

  useEffect(() => {
    void start(caps.maxRecordingMinutes * 60);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // syncs the displayed context name to the selected contextId (an external value)
    if (!contextId) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- clears the name when no context is selected
      setContextName('');
      return;
    }
    contextsRepo
      .getContext(contextId)
      // Built-in contexts are stored with their English names; show the UI-language name.
      .then((c) => setContextName(c ? builtinName(c.id, t) || c.name : ''))
      .catch(() => setContextName(''));
  }, [contextId, t]);

  const isPaused = status === 'paused';
  const isActive = status === 'recording' || status === 'paused';
  const live = useLiveTranscript(isActive, recapId);
  const liveScroll = useRef<ScrollView>(null);
  const liveOn = live.enabled;

  const leaving = useRef(false);
  const onFinish = async () => {
    const id = await finish();
    if (leaving.current) return; // a second Finish while the first was still saving
    leaving.current = true;
    if (id) void processingCoordinator.enqueue(id);
    const navigate = () => (id ? router.replace({ pathname: '/recap/[id]', params: { id } }) : router.back());
    // Finished from the Dynamic Island / Lock Screen: the app is in the background. Navigating then left a
    // black screen on return — wait until the app is in front again, then open the recap.
    if (AppState.currentState === 'active') {
      navigate();
      return;
    }
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      sub.remove();
      navigate();
    });
  };

  const onCancel = () => {
    Alert.alert(t('ui.discardTitle'), t('ui.discardMessage'), [
      { text: t('ui.cancel'), style: 'cancel' },
      {
        text: t('ui.discard'),
        style: 'destructive',
        onPress: () => {
          void cancel().then(() => router.back());
        },
      },
    ]);
  };

  useEffect(() => {
    registerRecordingControls({ pause, resume, finish: onFinish });
    return () => registerRecordingControls(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pause, resume, status]);

  useEffect(() => {
    if (limit.shouldStop && !autoStopped.current && isActive) {
      autoStopped.current = true;
      void onFinish();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [limit.shouldStop, isActive]);

  return (
    <SafeAreaView style={[styles.fill, { backgroundColor: th.bg, paddingTop: Math.max(insets.top, 20) + 8 }]} edges={['bottom']}>
      {/* Soft amber halo behind the timer. */}
      <View pointerEvents="none" style={styles.halo}>
        <VoiceHalo level={level} active={status === 'recording'} size={380} />
      </View>

      <View style={styles.top}>
        <IconButton name="close" accessibilityLabel={t('ui.discard')} onPress={onCancel} style={{ marginLeft: -10 }} strokeWidth={2} />
        <Chip label={contextName || t('contexts.selectLabel')} chevron size="md" onPress={() => setPickerOpen(true)} />
      </View>

      <View style={styles.center}>
        <View style={{ alignItems: 'center', gap: 10 }}>
          <LiveIndicator label={isPaused ? t('recording.paused') : t('recording.recording')} />
          <Text style={[Type.timer, { color: th.text }]} maxFontSizeMultiplier={1}>
            {formatTimestamp(seconds)}
          </Text>
          {limit.warn || limit.strongWarn ? (
            <Text style={[Type.metaStrong, { color: limit.strongWarn ? th.record : th.accentText }]}>
              {t('free.limitIn', { time: formatTimestamp(limit.remainingSeconds) })}
            </Text>
          ) : (
            <Text style={[Type.meta, { color: th.text2 }]}>{t('ui.ofMaxContinuous', { min: caps.maxRecordingMinutes })}</Text>
          )}
        </View>

        <View style={[styles.wave, liveOn && { height: 56 }]}>
          <LiveWaveform level={level} active={status === 'recording'} width={350} height={liveOn ? 56 : 120} />
        </View>

        <View style={styles.meta}>
          <Text style={[Type.meta, { color: th.text2 }]}>{t('ui.fragmentsSent', { count: chunkCount })}</Text>
          {liveOn && live.language ? (
            <>
              <Dot size={4} />
              <Text style={[Type.meta, { color: th.text2 }]}>{languageNativeName(live.language) || live.language}</Text>
            </>
          ) : null}
        </View>

        {liveOn ? (
          <View style={[styles.livePanel, { backgroundColor: th.surface, borderColor: th.line }]}>
            {live.mode === 'unsupported' || live.mode === 'denied' ? (
              <View style={{ flex: 1, justifyContent: 'center' }}>
                <Text style={[Type.caption, { color: th.text2, textAlign: 'center' }]}>
                  {live.mode === 'denied' ? t('live.denied') : t('live.unsupported')}
                </Text>
              </View>
            ) : (
              // Fills from the bottom like captions; once full, older lines scroll up so the words being
              // spoken now (and the last few sentences) are always in view.
              <ScrollView
                ref={liveScroll}
                style={{ flex: 1 }}
                contentContainerStyle={{ flexGrow: 1, justifyContent: 'flex-end' }}
                showsVerticalScrollIndicator={false}
                onContentSizeChange={() => liveScroll.current?.scrollToEnd({ animated: true })}
              >
                {live.turns && live.turns.length > 0 ? (
                  <View style={{ gap: 10 }}>
                    {live.turns.map((turn, i) => (
                      <Text key={i} style={[Type.body, { color: th.text, fontSize: 17, lineHeight: 24 }]}>
                        {turn.speaker !== null && (i === 0 || live.turns![i - 1].speaker !== turn.speaker) ? (
                          <Text style={{ color: th.accentText, fontWeight: '600' }}>{`${t('ui.speakerN', { n: turn.speaker })}: `}</Text>
                        ) : null}
                        {turn.text}
                      </Text>
                    ))}
                    {live.partial ? <Text style={[Type.body, { color: th.text2, fontSize: 17, lineHeight: 24 }]}>{live.partial}</Text> : null}
                  </View>
                ) : live.committed || live.partial ? (
                  <Text style={[Type.body, { color: th.text, fontSize: 17, lineHeight: 24 }]}>
                    {live.committed}
                    {live.committed && live.partial ? ' ' : ''}
                    <Text style={{ color: th.text2 }}>{live.partial}</Text>
                  </Text>
                ) : (
                  <Text style={[Type.caption, { color: th.text2, textAlign: 'center' }]}>{t('live.listening')}</Text>
                )}
              </ScrollView>
            )}
          </View>
        ) : null}

        {error === 'permission' ? (
          <Text style={[Type.meta, { color: th.record, textAlign: 'center' }]}>{t('recording.permissionNeeded')}</Text>
        ) : error === 'audio' ? (
          <View style={{ alignItems: 'center', gap: 14 }}>
            <Text style={[Type.caption, { color: th.record, textAlign: 'center', paddingHorizontal: 24 }]}>{t('recording.audioBusy')}</Text>
            {/* The failed attempt left nothing behind — try again right here instead of going back. */}
            <Button label={t('processing.retry')} variant="secondary" height={44} onPress={() => void start(caps.maxRecordingMinutes * 60)} />
          </View>
        ) : error === 'storage' || error === 'interrupted' ? (
          <Text style={[Type.caption, { color: th.record, textAlign: 'center', paddingHorizontal: 24 }]}>
            {error === 'storage' ? t('recording.storageFull') : t('recording.interrupted')}
          </Text>
        ) : error ? (
          <Text style={[Type.caption, { color: th.record, textAlign: 'center', paddingHorizontal: 24 }]}>{error}</Text>
        ) : null}
      </View>

      <View style={styles.controls}>
        <Button
          label={isPaused ? t('recording.resume') : t('recording.pause')}
          icon={isPaused ? 'play' : 'pause'}
          variant="secondary"
          height={64}
          flex={1}
          disabled={!isActive}
          onPress={() => void (isPaused ? resume() : pause())}
        />
        <Button label={t('recording.finish')} icon="stop" variant="primary" height={64} flex={1.4} disabled={status === 'requesting' || status === 'finishing'} onPress={() => void onFinish()} />
      </View>

      <ContextPicker visible={pickerOpen} onClose={() => setPickerOpen(false)} selectedId={contextId} onSelect={(id) => void setContext(id)} />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, paddingHorizontal: Layout.screenPadding, paddingBottom: 14 },
  halo: { position: 'absolute', left: 0, right: 0, top: '22%', alignItems: 'center' },
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 28 },
  wave: { height: 120, alignItems: 'center', justifyContent: 'center' },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  livePanel: { alignSelf: 'stretch', height: 200, borderRadius: 18, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 16, paddingVertical: 14, overflow: 'hidden' },
  controls: { flexDirection: 'row', gap: 12 },
});
