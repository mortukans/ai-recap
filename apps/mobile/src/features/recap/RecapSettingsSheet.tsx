/**
 * "Kopsavilkumu iestatījumi" (v5 plan §4.5), opened from the round sliders button on the recap screen.
 * Applies to ALL recaps; changing a setting never rewrites an existing recap. Contains its own second
 * page — the summary-language picker — so no Modal is ever stacked on another (iOS shows one at a time).
 */
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FlatList, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';

import { Button, SearchField, Segmented } from '../../design/components';
import { Icon } from '../../design/icons';
import { Sheet } from '../../design/Sheet';
import { Type } from '../../design/typography';
import { useTheme } from '../../design/useTheme';
import { LANGUAGES } from '../../i18n/languages';
import { AiModelsCard } from '../settings/AiModelsCard';
import {
  DEFAULT_RECAP_PREFS,
  type RecapLength,
  type RecapPrefs,
  type RecapSections,
  getRecapPrefs,
  onRecapPrefsChange,
  updateRecapPrefs,
} from '../../lib/recapPrefs';

const FREQUENT = ['lv', 'en', 'ru'];
const SECTION_KEYS: (keyof RecapSections)[] = ['decisions', 'actionItems', 'openQuestions', 'topics', 'dates', 'timestamps'];

/** Language name in the UI language (e.g. "vācu"), falling back to the English name. */
function localName(code: string, uiLang: string, fallback: string): string {
  try {
    const dn = new Intl.DisplayNames([uiLang], { type: 'language' });
    return dn.of(code) ?? fallback;
  } catch {
    return fallback;
  }
}

export function summaryLanguageLabel(value: string, uiLang: string, t: (k: string) => string): string {
  if (value === 'recording') return t('recapSettings.langRecording');
  const l = LANGUAGES.find((x) => x.code === value);
  return l ? l.native : value;
}

export function RecapSettingsSheet({
  visible,
  contextLabel,
  onPickContext,
  hasKey,
  recapId,
  modelsRefreshKey,
  onOpenCatalog,
  onClose,
}: {
  visible: boolean;
  /** An own OpenRouter key is saved → BYOK quick picks; otherwise our hosted models. */
  hasKey: boolean;
  /** The open recording — its AI models are set here (the defaults live in the Settings tab). */
  recapId: string;
  modelsRefreshKey: number;
  /** Parent closes this sheet, opens the full model catalogue, then reopens this sheet. */
  onOpenCatalog: (kind: 'summary' | 'transcription') => void;
  /** Name of the default context (shown as a chip). */
  contextLabel: string;
  /** Parent closes this sheet, opens the context picker, then reopens this sheet. */
  onPickContext: () => void;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const th = useTheme();
  const [prefs, setPrefs] = useState<RecapPrefs>(DEFAULT_RECAP_PREFS);
  const [page, setPage] = useState<'main' | 'language'>('main');
  const [query, setQuery] = useState('');

  useEffect(() => {
    void getRecapPrefs().then(setPrefs);
    return onRecapPrefsChange(setPrefs);
  }, []);
  const close = () => {
    setPage('main');
    setQuery('');
    onClose();
  };

  const lengthHint = t(`recapSettings.lengthHint.${prefs.length}`);

  const langRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const all = LANGUAGES.map((l) => ({ ...l, local: localName(l.code, i18n.language, l.en) }))
      .filter((l) => !q || l.native.toLowerCase().includes(q) || l.local.toLowerCase().includes(q) || l.en.toLowerCase().includes(q))
      .sort((a, b) => a.native.localeCompare(b.native));
    return { frequent: q ? [] : all.filter((l) => FREQUENT.includes(l.code)).sort((a, b) => FREQUENT.indexOf(a.code) - FREQUENT.indexOf(b.code)), all };
  }, [query, i18n.language]);

  const pickLanguage = (code: string) => {
    void updateRecapPrefs({ summaryLanguage: code });
    setPage('main');
    setQuery('');
  };

  if (page === 'language') {
    const check = (code: string) => (prefs.summaryLanguage === code ? <Icon name="check" size={18} color={th.accentText} strokeWidth={2.4} /> : null);
    return (
      <Sheet visible={visible} onClose={close}>
        <View style={styles.langHead}>
          <Pressable onPress={() => setPage('main')} hitSlop={10} accessibilityRole="button" accessibilityLabel={t('ui.back')} style={styles.back}>
            <Icon name="chevronLeft" size={22} color={th.text} strokeWidth={2} />
          </Pressable>
          <Text style={[Type.detailTitle, { fontSize: 22, lineHeight: 26, color: th.text }]}>{t('recapSettings.language')}</Text>
        </View>
        <SearchField value={query} onChangeText={setQuery} placeholder={t('recapSettings.searchLanguage')} />
        <FlatList
          style={{ maxHeight: 460 }}
          keyboardShouldPersistTaps="handled"
          data={langRows.all}
          keyExtractor={(l) => l.code}
          ListHeaderComponent={
            <View style={{ gap: 14, marginBottom: 14 }}>
              {!query ? (
                <Pressable onPress={() => pickLanguage('recording')} style={[styles.langCard, { backgroundColor: th.surface, borderColor: th.line }]}>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={[Type.metaStrong, { color: th.text, fontSize: 16 }]}>{t('recapSettings.langRecording')}</Text>
                    <Text style={[Type.meta, { color: th.text2 }]}>{t('recapSettings.langRecordingSub')}</Text>
                  </View>
                  {check('recording')}
                </Pressable>
              ) : null}
              {langRows.frequent.length > 0 ? (
                <View style={{ gap: 8 }}>
                  <Text style={[Type.sectionLabel, { color: th.text2 }]}>{t('recapSettings.frequent')}</Text>
                  <View style={[styles.langList, { backgroundColor: th.surface, borderColor: th.line }]}>
                    {langRows.frequent.map((l, i) => (
                      <Pressable key={l.code} onPress={() => pickLanguage(l.code)} style={[styles.langRow, { borderTopColor: th.line, borderTopWidth: i === 0 ? 0 : 1 }]}>
                        <Text style={[Type.body, { color: th.text, flex: 1 }]}>
                          {l.native} <Text style={{ color: th.text3 }}>· {l.local}</Text>
                        </Text>
                        {check(l.code)}
                      </Pressable>
                    ))}
                  </View>
                </View>
              ) : null}
              <Text style={[Type.sectionLabel, { color: th.text2 }]}>{t('recapSettings.allLanguages')}</Text>
            </View>
          }
          renderItem={({ item: l, index }) => (
            <Pressable
              onPress={() => pickLanguage(l.code)}
              style={[styles.langRow, styles.langFlat, { backgroundColor: th.surface, borderColor: th.line, borderTopWidth: index === 0 ? 1 : 0 }]}>
              <Text style={[Type.body, { color: th.text, flex: 1 }]}>
                {l.native} <Text style={{ color: th.text3 }}>· {l.local}</Text>
              </Text>
              {check(l.code)}
            </Pressable>
          )}
        />
      </Sheet>
    );
  }

  return (
    <Sheet visible={visible} onClose={close} title={t('recapSettings.title')}>
      <ScrollView style={{ maxHeight: 620 }} contentContainerStyle={{ gap: 16 }}>
      <Text style={[Type.meta, { color: th.text2, marginTop: -8 }]}>{t('recapSettings.caption')}</Text>

      <Pressable onPress={onPickContext} style={[styles.rowCard, { backgroundColor: th.surface, borderColor: th.line }]} accessibilityRole="button">
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={[Type.metaStrong, { color: th.text, fontSize: 16 }]}>{t('recapSettings.defaultContext')}</Text>
          <Text style={[Type.meta, { color: th.text2 }]}>{t('recapSettings.defaultContextSub')}</Text>
        </View>
        {contextLabel ? (
          <View style={[styles.ctxChip, { backgroundColor: th.accentTint }]}>
            <Text style={[Type.captionStrong, { color: th.accentText }]} numberOfLines={1}>
              {contextLabel}
            </Text>
          </View>
        ) : null}
        <Icon name="chevronRight" size={16} color={th.text3} />
      </Pressable>

      <View style={{ gap: 8 }}>
        <Text style={[Type.sectionLabel, { color: th.text2 }]}>{t('recapSettings.length')}</Text>
        <Segmented<RecapLength>
          options={[
            { value: 'short', label: t('recapSettings.lengthShort') },
            { value: 'standard', label: t('recapSettings.lengthStandard') },
            { value: 'detailed', label: t('recapSettings.lengthDetailed') },
          ]}
          value={prefs.length}
          onChange={(v) => void updateRecapPrefs({ length: v })}
        />
        <Text style={[Type.caption, { color: th.text3 }]}>{lengthHint}</Text>
      </View>

      <Pressable onPress={() => setPage('language')} style={[styles.rowCard, { backgroundColor: th.surface, borderColor: th.line }]} accessibilityRole="button">
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={[Type.metaStrong, { color: th.text, fontSize: 16 }]}>{t('recapSettings.language')}</Text>
          <Text style={[Type.meta, { color: th.text2 }]}>{t('recapSettings.languageSub')}</Text>
        </View>
        <Text style={[Type.input15, { color: th.text2 }]} numberOfLines={1}>
          {summaryLanguageLabel(prefs.summaryLanguage, i18n.language, t)}
        </Text>
        <Icon name="chevronRight" size={16} color={th.text3} />
      </Pressable>

      <View style={{ gap: 8 }}>
        <Text style={[Type.sectionLabel, { color: th.text2 }]}>{t('ui.models')}</Text>
        <AiModelsCard hasKey={hasKey} recapId={recapId} refreshKey={modelsRefreshKey} onOpenCatalog={onOpenCatalog} />
      </View>

      <View style={{ gap: 8 }}>
        <Text style={[Type.sectionLabel, { color: th.text2 }]}>{t('recapSettings.show')}</Text>
        <View style={[styles.switchCard, { backgroundColor: th.surface, borderColor: th.line }]}>
          {SECTION_KEYS.map((k, i) => (
            <View key={k} style={[styles.switchRow, { borderTopColor: th.line, borderTopWidth: i === 0 ? 0 : 1 }]}>
              <Text style={[Type.body, { color: th.text, flex: 1 }]}>{t(`recapSettings.section.${k}`)}</Text>
              <Switch
                value={prefs.sections[k]}
                onValueChange={(v) => void updateRecapPrefs({ sections: { ...prefs.sections, [k]: v } })}
                trackColor={{ true: th.accent, false: th.surface2 }}
                accessibilityLabel={t(`recapSettings.section.${k}`)}
              />
            </View>
          ))}
        </View>
      </View>

      </ScrollView>
      <Button label={t('recapSettings.done')} height={48} onPress={close} />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  rowCard: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 14, borderRadius: 16, borderWidth: 1 },
  ctxChip: { paddingHorizontal: 10, height: 26, borderRadius: 13, justifyContent: 'center', maxWidth: 140 },
  switchCard: { borderRadius: 16, borderWidth: 1, overflow: 'hidden' },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, height: 50 },
  langHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  back: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center', marginLeft: -8 },
  langCard: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 14, borderRadius: 16, borderWidth: 1 },
  langList: { borderRadius: 16, borderWidth: 1, overflow: 'hidden' },
  langRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, height: 50 },
  langFlat: { borderLeftWidth: 1, borderRightWidth: 1, borderBottomWidth: 1 },
});
