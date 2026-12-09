/**
 * "Kalendāra iestatījumi" (v5 plan §8) — opened ONLY from the sliders button in the Calendar tab, never
 * from the Settings tab. iPhone calendar switch (+ access status), auto-add, default reminder, and which
 * kinds the scan looks for (an inline checklist, so no Modal is stacked on this one). Saves on change.
 */
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AppState, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';

import type { CalendarEventType } from '../../db';
import { Button, Segmented } from '../../design/components';
import { Icon } from '../../design/icons';
import { Sheet } from '../../design/Sheet';
import { Type } from '../../design/typography';
import { useTheme } from '../../design/useTheme';
import { type AutoAddMode, type CalendarPrefs, updateCalendarPrefs } from '../../lib/calendarPrefs';
import { ReminderChips } from './datesUi';
import { type IosAccess, getIosAccess, openIosSettings, requestIosAccess } from './iosCalendar';

const KINDS: CalendarEventType[] = ['event', 'deadline', 'mention'];

export function CalendarSettingsSheet({ visible, prefs, onClose }: { visible: boolean; prefs: CalendarPrefs; onClose: () => void }) {
  const { t } = useTranslation();
  const th = useTheme();
  const [access, setAccess] = useState<IosAccess>('undetermined');
  const [kindsOpen, setKindsOpen] = useState(false);

  const refreshAccess = useCallback(() => void getIosAccess().then(setAccess), []);
  useEffect(() => {
    if (!visible) return;
    refreshAccess();
    // Coming back from iOS Settings → re-read the access state.
    const sub = AppState.addEventListener('change', (s) => s === 'active' && refreshAccess());
    return () => sub.remove();
  }, [visible, refreshAccess]);

  const close = () => {
    setKindsOpen(false);
    onClose();
  };

  const onIosSwitch = async (on: boolean) => {
    if (on && access === 'undetermined') setAccess(await requestIosAccess());
    await updateCalendarPrefs({ iosEnabled: on });
  };

  const autoOptions: { value: AutoAddMode; label: string }[] = [
    { value: 'no', label: t('calSettings.autoNo') },
    { value: 'app', label: t('dates.destApp') },
    ...(prefs.iosEnabled ? [{ value: 'both' as const, label: t('dates.destBoth') }] : []),
  ];

  const toggleKind = (k: CalendarEventType) => {
    const has = prefs.scanKinds.includes(k);
    const next = has ? prefs.scanKinds.filter((x) => x !== k) : [...prefs.scanKinds, k];
    if (next.length === 0) return; // at least one kind
    void updateCalendarPrefs({ scanKinds: next });
  };

  const kindsLabel = KINDS.filter((k) => prefs.scanKinds.includes(k))
    .map((k) => t(`calSettings.kind.${k}`))
    .join(', ');

  return (
    <Sheet visible={visible} onClose={close} title={t('calSettings.title')}>
      <ScrollView style={{ maxHeight: 600 }} contentContainerStyle={{ gap: 16 }}>
      <View style={[styles.card, { backgroundColor: th.surface, borderColor: th.line }]}>
        <View style={styles.switchRow}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={[Type.metaStrong, { color: th.text, fontSize: 16 }]}>{t('calSettings.iphone')}</Text>
            {access === 'granted' ? (
              <Text style={[Type.meta, { color: th.success }]}>{t('calSettings.accessGranted')}</Text>
            ) : access === 'denied' ? (
              <Pressable onPress={() => void openIosSettings()} hitSlop={6}>
                <Text style={[Type.meta, { color: th.text2 }]}>
                  {t('calSettings.noAccess')} · <Text style={{ color: th.accentText }}>{t('dates.openSettings')}</Text>
                </Text>
              </Pressable>
            ) : (
              <Text style={[Type.meta, { color: th.text2 }]}>{t('calSettings.accessAsk')}</Text>
            )}
          </View>
          <Switch
            value={prefs.iosEnabled}
            onValueChange={(v) => void onIosSwitch(v)}
            trackColor={{ true: th.accent, false: th.surface2 }}
            accessibilityLabel={t('calSettings.iphone')}
          />
        </View>
      </View>

      <View style={{ gap: 8 }}>
        <Text style={[Type.sectionLabel, { color: th.text2 }]}>{t('calSettings.autoAdd')}</Text>
        <Segmented<AutoAddMode> options={autoOptions} value={prefs.autoAdd} onChange={(v) => void updateCalendarPrefs({ autoAdd: v })} />
        <Text style={[Type.caption, { color: th.text3 }]}>{t(`calSettings.autoHint.${prefs.autoAdd}`)}</Text>
      </View>

      <View style={{ gap: 8 }}>
        <Text style={[Type.sectionLabel, { color: th.text2 }]}>{t('calSettings.defaultReminder')}</Text>
        <ReminderChips value={prefs.defaultReminderMinutes} onChange={(m) => void updateCalendarPrefs({ defaultReminderMinutes: m })} />
        <Text style={[Type.caption, { color: th.text3 }]}>{t('calSettings.defaultReminderHint')}</Text>
      </View>

      <View style={[styles.card, { backgroundColor: th.surface, borderColor: th.line }]}>
        <Pressable onPress={() => setKindsOpen((o) => !o)} style={styles.switchRow} accessibilityRole="button" accessibilityState={{ expanded: kindsOpen }}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={[Type.metaStrong, { color: th.text, fontSize: 16 }]}>{t('calSettings.scanKinds')}</Text>
            <Text style={[Type.meta, { color: th.text2 }]} numberOfLines={1}>
              {kindsLabel}
            </Text>
          </View>
          <Icon name={kindsOpen ? 'chevronDown' : 'chevronRight'} size={16} color={th.text3} />
        </Pressable>
        {kindsOpen
          ? KINDS.map((k) => {
              const on = prefs.scanKinds.includes(k);
              return (
                <Pressable
                  key={k}
                  onPress={() => toggleKind(k)}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: on }}
                  style={[styles.kindRow, { borderTopColor: th.line }]}>
                  <Text style={[Type.body, { color: th.text, flex: 1 }]}>{t(`calSettings.kind.${k}`)}</Text>
                  <View style={[styles.check, on ? { backgroundColor: th.accent } : { borderWidth: 2, borderColor: th.dot }]}>
                    {on ? <Icon name="check" size={13} color={th.onAccent} strokeWidth={2.6} /> : null}
                  </View>
                </Pressable>
              );
            })
          : null}
      </View>

      </ScrollView>
      <Button label={t('recapSettings.done')} height={48} onPress={close} />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 16, borderWidth: 1, overflow: 'hidden' },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14 },
  kindRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, height: 48, borderTopWidth: 1 },
  check: { width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
});
