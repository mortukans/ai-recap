/**
 * Event sheet: full date/time + source recap, a reminder picker, and (v5) "Kur pievienot" + add.
 * A suggested date can be added or dismissed ("Noraidīt datumu"); an added one shows "✓ Kalendārā"
 * (tap → remove from AI Recap / from the iPhone calendar) and "Noņemt".
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActionSheetIOS, Alert, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { type CalendarEvent, calendarRepo } from '../../db';
import { Button } from '../../design/components';
import { clock, longDate } from '../../design/format';
import { Icon } from '../../design/icons';
import { Sheet } from '../../design/Sheet';
import { Type } from '../../design/typography';
import { useTheme } from '../../design/useTheme';
import type { CalendarDestination } from '../../lib/calendarPrefs';
import { DestinationPicker, ReminderChips } from './datesUi';

export function EventSheet({
  event,
  recapTitle,
  fromRecap,
  iosEnabled,
  destination,
  onDestination,
  onClose,
  onChanged,
  onOpenRecap,
  onAdd,
  onDismiss,
  onRemoveFromApp,
  onRemoveFromIos,
}: {
  event: CalendarEvent | null;
  recapTitle?: string;
  /** Opened from the recap itself → no "Atvērt kopsavilkumu". */
  fromRecap?: boolean;
  iosEnabled: boolean;
  destination: CalendarDestination;
  onDestination: (d: CalendarDestination) => void;
  onClose: () => void;
  /** Called after the reminder changes so lists can refresh. */
  onChanged: () => void;
  onOpenRecap: (recapId: string) => void;
  onAdd: (event: CalendarEvent, destination: CalendarDestination) => void;
  onDismiss: (event: CalendarEvent) => void;
  onRemoveFromApp: (event: CalendarEvent) => void;
  onRemoveFromIos: (event: CalendarEvent) => void;
}) {
  const { t } = useTranslation();
  const th = useTheme();
  // Initialised from the event; the parent remounts this sheet per event (key={event.id}).
  const [reminder, setReminder] = useState<number | null>(event?.reminderMinutes ?? null);

  if (!event) return null;
  const ev = { ...event, reminderMinutes: reminder };
  const added = ev.status === 'added' && (ev.inApp || !!ev.iosEventId);
  const typeColor = ev.type === 'deadline' ? th.destructive : ev.type === 'mention' ? th.text2 : th.accentText;

  const pickReminder = async (minutes: number | null) => {
    setReminder(minutes);
    await calendarRepo.setReminder(ev.id, minutes).catch(() => undefined);
    onChanged();
  };

  const openAddedMenu = () => {
    const opts: { label: string; run: () => void }[] = [];
    if (ev.inApp) opts.push({ label: t('dates.removeFromApp'), run: () => onRemoveFromApp(ev) });
    if (ev.iosEventId) opts.push({ label: t('dates.removeFromIos'), run: () => onRemoveFromIos(ev) });
    if (opts.length === 0) return;
    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions(
        { options: [...opts.map((o) => o.label), t('ui.cancel')], destructiveButtonIndex: opts.map((_, i) => i), cancelButtonIndex: opts.length },
        (i) => opts[i]?.run(),
      );
    } else {
      Alert.alert(t('dates.inCalendar'), undefined, [...opts.map((o) => ({ text: o.label, style: 'destructive' as const, onPress: o.run })), { text: t('ui.cancel'), style: 'cancel' }]);
    }
  };

  const confirmRemove = () => {
    Alert.alert(t('calendar.removeTitle'), ev.title, [
      { text: t('ui.cancel'), style: 'cancel' },
      {
        text: t('calendar.remove'),
        style: 'destructive',
        onPress: () => {
          if (ev.inApp) onRemoveFromApp(ev);
          if (ev.iosEventId) onRemoveFromIos(ev);
        },
      },
    ]);
  };

  return (
    <Sheet visible={!!event} onClose={onClose} title={ev.title}>
      <ScrollView style={{ maxHeight: 600 }} contentContainerStyle={{ gap: 18 }} keyboardShouldPersistTaps="handled">
        <View style={styles.metaRow}>
          <View style={[styles.pill, { backgroundColor: ev.type === 'event' ? th.accentTint : th.surface2 }]}>
            <Text style={[Type.captionStrong, { color: typeColor }]}>{t(`calendar.type.${ev.type}`)}</Text>
          </View>
          <Text style={[Type.meta, { color: th.text2 }]}>
            {longDate(ev.startAt)}
            {ev.allDay ? ` · ${t('calendar.allDay')}` : ` · ${clock(ev.startAt)}`}
          </Text>
        </View>

        {ev.note ? <Text style={[Type.bodyText15, { color: th.text }]}>{ev.note}</Text> : null}
        {recapTitle && !fromRecap ? (
          <Pressable onPress={() => onOpenRecap(ev.recapId)} style={[styles.recapRow, { borderColor: th.line, backgroundColor: th.surface }]}>
            <Icon name="book" size={18} color={th.accentText} />
            <Text style={[Type.meta, { color: th.text, flex: 1 }]} numberOfLines={1}>
              {recapTitle}
            </Text>
            <Icon name="chevronRight" size={16} color={th.text3} />
          </Pressable>
        ) : null}

        <View style={{ gap: 10 }}>
          <View style={styles.metaRow}>
            <Icon name="bell" size={16} color={th.text2} />
            <Text style={[Type.sectionLabel, { color: th.text2 }]}>{t('calendar.reminder')}</Text>
          </View>
          <ReminderChips value={reminder} onChange={(m) => void pickReminder(m)} />
          <Text style={[Type.caption, { color: th.text3 }]}>{t('calendar.reminderHint')}</Text>
        </View>

        {!added ? <DestinationPicker value={destination} iosEnabled={iosEnabled} onChange={onDestination} /> : null}

        <View style={{ gap: 10 }}>
          {added ? (
            <Button label={t('dates.inCalendarButton')} variant="secondary" height={48} icon="check" iconColor={th.success} onPress={openAddedMenu} />
          ) : (
            <Button label={t('calendar.addToDeviceCalendar')} height={56} icon="calendarPlus" iconColor={th.onPrimaryBtn} onPress={() => onAdd(ev, destination)} />
          )}
          {!fromRecap ? (
            <Button label={t('calendar.openRecap')} variant="secondary" height={44} icon="book" iconColor={th.accentText} onPress={() => onOpenRecap(ev.recapId)} />
          ) : null}
          {added ? (
            <Button label={t('calendar.remove')} variant="ghost" height={44} onPress={confirmRemove} />
          ) : (
            <Pressable onPress={() => onDismiss(ev)} accessibilityRole="button" style={styles.dismiss} hitSlop={6}>
              <Text style={[Type.buttonSmall, { color: th.destructive }]}>{t('dates.dismissDate')}</Text>
            </Pressable>
          )}
        </View>
      </ScrollView>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
  pill: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 7 },
  recapRow: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderRadius: 14, borderWidth: 1 },
  dismiss: { alignSelf: 'center', paddingVertical: 10, paddingHorizontal: 16 },
});
