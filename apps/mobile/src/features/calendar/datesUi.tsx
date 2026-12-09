/**
 * Shared pieces of the v5 dates UI: the date plate, the meta line, the "Kur pievienot" picker, the
 * reminder chips and the Undo toast. Used by the recap dates card, the All dates sheet, the Event
 * sheet and the Calendar settings sheet.
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Animated, Pressable, StyleSheet, Text, View } from 'react-native';

import type { CalendarEvent } from '../../db';
import { Segmented } from '../../design/components';
import { clock } from '../../design/format';
import { Icon } from '../../design/icons';
import { Type } from '../../design/typography';
import { useTheme } from '../../design/useTheme';
import type { CalendarDestination } from '../../lib/calendarPrefs';
import { lvSingular } from './scanMerge';

export const REMINDER_OPTS: { minutes: number | null; key: string }[] = [
  { minutes: null, key: 'none' },
  { minutes: 0, key: 'atTime' },
  { minutes: 10, key: 'min10' },
  { minutes: 60, key: 'hour1' },
  { minutes: 1440, key: 'day1' },
  { minutes: 10080, key: 'week1' },
];

export function monthShort(ms: number, lang: string): string {
  try {
    return new Intl.DateTimeFormat(lang, { month: 'short' }).format(new Date(ms)).replace('.', '').toUpperCase();
  } catch {
    return '';
  }
}

export function weekdayName(ms: number, lang: string): string {
  try {
    const s = new Intl.DateTimeFormat(lang, { weekday: 'long' }).format(new Date(ms));
    return s.charAt(0).toUpperCase() + s.slice(1);
  } catch {
    return '';
  }
}

/** "Piektdiena · 14:00" / "Otrdiena · termiņš" / "Piektdiena · visu dienu". */
export function dateMeta(ev: CalendarEvent, t: (k: string) => string, lang: string): string {
  const wd = weekdayName(ev.startAt, lang);
  if (!ev.allDay) return `${wd} · ${clock(ev.startAt)}`;
  if (ev.type === 'deadline') return `${wd} · ${t('dates.deadlineLower')}`;
  return `${wd} · ${t('dates.allDayLower')}`;
}

export function typeColor(ev: Pick<CalendarEvent, 'type'>, th: ReturnType<typeof useTheme>): string {
  return ev.type === 'deadline' ? th.destructive : ev.type === 'mention' ? th.speaker2 : th.accent;
}

/** Latvian-aware count phrase: i18n key with `_one`/`_other` variants chosen by Latvian rules for lv. */
export function countKey(base: string, n: number, lang: string): string {
  if (lang.startsWith('lv')) return lvSingular(n) ? `${base}_one` : `${base}_other`;
  return n === 1 ? `${base}_one` : `${base}_other`;
}

export function DatePlate({ ev, size = 'md' }: { ev: CalendarEvent; size?: 'sm' | 'md' }) {
  const th = useTheme();
  const { i18n } = useTranslation();
  const w = size === 'md' ? 48 : 42;
  const h = size === 'md' ? 56 : 48;
  if (ev.confidence === 'vague' || ev.startAt <= 0) {
    return (
      <View style={[styles.plate, { width: w, height: h, borderWidth: 1.5, borderStyle: 'dashed', borderColor: th.line }]}>
        <Text style={[Type.tileNumber, { color: th.text2, fontSize: 22, lineHeight: 24 }]}>?</Text>
      </View>
    );
  }
  return (
    <View style={[styles.plate, { width: w, height: h, backgroundColor: th.accentTint }]}>
      <Text style={[Type.caption, { color: th.accentText, fontFamily: Type.captionStrong.fontFamily }]}>{monthShort(ev.startAt, i18n.language)}</Text>
      <Text style={[Type.tileNumber, { color: th.text, fontSize: size === 'md' ? 24 : 21, lineHeight: size === 'md' ? 24 : 22 }]}>
        {new Date(ev.startAt).getDate()}
      </Text>
    </View>
  );
}

/** "Kur pievienot" label + changing hint + Segmented. iOS options vanish when the iPhone switch is off. */
export function DestinationPicker({
  value,
  iosEnabled,
  onChange,
}: {
  value: CalendarDestination;
  iosEnabled: boolean;
  onChange: (d: CalendarDestination) => void;
}) {
  const { t } = useTranslation();
  const th = useTheme();
  const v: CalendarDestination = iosEnabled ? value : 'app';
  const options: { value: CalendarDestination; label: string }[] = iosEnabled
    ? [
        { value: 'app', label: t('dates.destApp') },
        { value: 'ios', label: t('dates.destIos') },
        { value: 'both', label: t('dates.destBoth') },
      ]
    : [{ value: 'app', label: t('dates.destApp') }];
  return (
    <View style={{ gap: 8 }}>
      <View style={styles.destHead}>
        <Text style={[Type.sectionLabel, { color: th.text2 }]}>{t('dates.whereToAdd')}</Text>
        <Text style={[Type.caption, { color: th.text3, flexShrink: 1, textAlign: 'right' }]} numberOfLines={1}>
          {t(v === 'app' ? 'dates.hintApp' : v === 'ios' ? 'dates.hintIos' : 'dates.hintBoth')}
        </Text>
      </View>
      {options.length > 1 ? <Segmented options={options} value={v} onChange={onChange} /> : null}
    </View>
  );
}

export function ReminderChips({ value, onChange }: { value: number | null; onChange: (m: number | null) => void }) {
  const { t } = useTranslation();
  const th = useTheme();
  return (
    <View style={styles.chipWrap}>
      {REMINDER_OPTS.map((opt) => {
        const selected = value === opt.minutes;
        return (
          <Pressable
            key={opt.key}
            onPress={() => onChange(opt.minutes)}
            accessibilityRole="button"
            accessibilityState={{ selected }}
            style={[styles.chip, { backgroundColor: selected ? th.primaryBtn : th.surface, borderColor: selected ? th.primaryBtn : th.line }]}>
            <Text style={[Type.captionStrong, { color: selected ? th.onPrimaryBtn : th.text }]}>{t(`calendar.reminderOpts.${opt.key}`)}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export interface ToastState {
  id: number;
  title: string;
  subtitle?: string;
  onUndo?: () => void;
}

/** Undo toast: sits above the floating pill, visible for 5 s (the parent clears it). */
export function UndoToast({ toast, bottom, onHide }: { toast: ToastState | null; bottom: number; onHide: () => void }) {
  const { t } = useTranslation();
  const th = useTheme();
  const [anim] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (!toast) return;
    anim.setValue(0);
    Animated.timing(anim, { toValue: 1, duration: 180, useNativeDriver: true }).start();
    const timer = setTimeout(onHide, 5000);
    return () => clearTimeout(timer);
  }, [toast, anim, onHide]);
  if (!toast) return null;
  return (
    <Animated.View
      accessibilityLiveRegion="polite"
      style={[
        styles.toast,
        { bottom, backgroundColor: th.primaryBtn, opacity: anim, transform: [{ translateY: anim.interpolate({ inputRange: [0, 1], outputRange: [12, 0] }) }] },
      ]}>
      <View style={[styles.toastDisc, { backgroundColor: th.accent }]}>
        <Icon name="check" size={14} color={th.onAccent} strokeWidth={2.6} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={[Type.metaStrong, { color: th.onPrimaryBtn, fontSize: 15 }]} numberOfLines={1}>
          {toast.title}
        </Text>
        {toast.subtitle ? (
          <Text style={[Type.caption, { color: th.text3 }]} numberOfLines={1}>
            {toast.subtitle}
          </Text>
        ) : null}
      </View>
      {toast.onUndo ? (
        <Pressable onPress={toast.onUndo} hitSlop={10} accessibilityRole="button">
          <Text style={[Type.buttonSmall, { color: th.accent }]}>{t('dates.undo')}</Text>
        </Pressable>
      ) : null}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  plate: { borderRadius: 12, alignItems: 'center', justifyContent: 'center', gap: 2 },
  destHead: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 12 },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { paddingHorizontal: 14, height: 36, borderRadius: 18, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  toast: {
    position: 'absolute',
    left: 20,
    right: 20,
    height: 56,
    borderRadius: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    shadowColor: '#000',
    shadowOpacity: 0.18,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 6 },
    elevation: 6,
  },
  toastDisc: { width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
});
