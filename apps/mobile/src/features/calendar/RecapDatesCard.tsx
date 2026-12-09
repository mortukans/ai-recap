/**
 * Recap detail → "Svarīgi datumi" (v5 plan §4.1): at most 3 rows (upcoming exact dates first, then
 * past), each with a + (quick-add) or ✓ (added) status button, a footer that opens the All dates sheet,
 * and a caption ("1 no 8 kalendārā · vēl 5 nākotnē, 1 bez precīza datuma").
 */
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { CalendarEvent } from '../../db';
import { Button } from '../../design/components';
import { Icon } from '../../design/icons';
import { Type } from '../../design/typography';
import { useTheme } from '../../design/useTheme';
import { sortDates } from './AllDatesSheet';
import { DatePlate, dateMeta } from './datesUi';

export const MAX_ROWS = 3;

export function RecapDatesCard({
  events,
  canScan,
  scanning,
  message,
  onScan,
  onOpen,
  onQuickAdd,
  onOpenAll,
}: {
  /** This recap's non-dismissed dates. */
  events: CalendarEvent[];
  canScan: boolean;
  scanning: boolean;
  message: string | null;
  onScan: () => void;
  onOpen: (ev: CalendarEvent) => void;
  onQuickAdd: (ev: CalendarEvent) => void;
  onOpenAll: () => void;
}) {
  const { t, i18n } = useTranslation();
  const th = useTheme();
  const exact = sortDates(events);
  const vague = events.filter((e) => e.confidence === 'vague' || e.startAt <= 0);
  const rows = exact.slice(0, MAX_ROWS);
  const n = events.length;
  const addedCount = events.filter((e) => e.status === 'added').length;
  const today = new Date().setHours(0, 0, 0, 0);
  const upcomingNotAdded = exact.filter((e) => e.status !== 'added' && e.startAt >= today).length;
  const allAdded = n > 0 && addedCount === n;
  const showAll = n > MAX_ROWS || vague.length > 0;

  const tail = [
    upcomingNotAdded > 0 ? t('dates.captionUpcoming', { n: upcomingNotAdded }) : '',
    vague.length > 0 ? t('dates.captionVague', { n: vague.length }) : '',
  ]
    .filter(Boolean)
    .join(', ');
  const caption = tail ? `${t('dates.caption', { a: addedCount, n })} · ${tail}` : t('dates.caption', { a: addedCount, n });

  return (
    <View style={{ gap: 8 }}>
      <View style={styles.head}>
        <Text style={[Type.sectionLabel, { color: th.text2 }]}>
          {t('recapDoc.dates')}
          {n > 0 ? ` · ${n}` : ''}
        </Text>
        {canScan ? (
          <Pressable onPress={onScan} accessibilityRole="button" hitSlop={8} disabled={scanning} style={styles.link}>
            <Icon name="refresh" size={14} color={th.accentText} strokeWidth={2.2} />
            <Text style={[Type.captionStrong, { color: th.accentText }]}>{t('calendar.rescan')}</Text>
          </Pressable>
        ) : null}
      </View>

      {n > 0 ? (
        <View style={[styles.card, { backgroundColor: th.surface, borderColor: th.line }]}>
          {rows.map((ev, i) => {
            const added = ev.status === 'added';
            return (
              <View key={ev.id} style={[styles.row, { borderTopColor: th.line, borderTopWidth: i === 0 ? 0 : 1 }]}>
                <Pressable
                  onPress={() => onOpen(ev)}
                  accessibilityRole="button"
                  accessibilityLabel={`${ev.title}, ${dateMeta(ev, t, i18n.language)}`}
                  style={({ pressed }) => [styles.rowMain, { opacity: pressed ? 0.6 : 1 }]}>
                  <DatePlate ev={ev} />
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={[Type.metaStrong, { color: th.text, fontSize: 16 }]} numberOfLines={1}>
                      {ev.title}
                    </Text>
                    <Text style={[Type.meta, { color: th.text2 }]} numberOfLines={1}>
                      {dateMeta(ev, t, i18n.language)}
                    </Text>
                  </View>
                </Pressable>
                {added ? (
                  <View style={styles.statusHit} accessibilityLabel={t('dates.inCalendar')}>
                    <View style={[styles.status, { backgroundColor: th.scheme === 'dark' ? '#1E2B22' : '#E3F1E8' }]}>
                      <Icon name="check" size={15} color={th.success} strokeWidth={2.6} />
                    </View>
                  </View>
                ) : (
                  <Pressable
                    onPress={() => onQuickAdd(ev)}
                    accessibilityRole="button"
                    accessibilityLabel={t('dates.quickAddA11y', { title: ev.title })}
                    style={styles.statusHit}>
                    <View style={[styles.status, { backgroundColor: th.surface, borderWidth: 1.5, borderColor: th.line }]}>
                      <Icon name="plus" size={15} color={th.accentText} strokeWidth={2.4} />
                    </View>
                  </Pressable>
                )}
              </View>
            );
          })}
          {!allAdded ? (
            <Pressable
              onPress={onOpenAll}
              accessibilityRole="button"
              style={({ pressed }) => [styles.footer, { borderTopColor: th.line, borderTopWidth: rows.length > 0 ? 1 : 0, opacity: pressed ? 0.6 : 1 }]}>
              <Icon name={showAll ? 'listView' : 'calendarPlus'} size={18} color={th.accentText} />
              <Text style={[Type.buttonSmall, { color: th.accentText, fontSize: 15 }]}>{showAll ? t('dates.allDates', { n }) : t('calendar.addToDeviceCalendar')}</Text>
              {showAll ? <Icon name="chevronRight" size={16} color={th.accentText} /> : null}
            </Pressable>
          ) : null}
        </View>
      ) : canScan ? (
        <Button label={t('calendar.addToCalendar')} variant="secondary" height={44} icon="calendar" iconColor={th.accentText} disabled={scanning} onPress={onScan} />
      ) : (
        <Text style={[Type.meta, { color: th.text2 }]}>{t('calendar.needsKey')}</Text>
      )}

      {scanning ? (
        <Text style={[Type.caption, { color: th.text2 }]}>{t('calendar.scanningThis')}</Text>
      ) : message ? (
        <Text style={[Type.caption, { color: th.text2 }]}>{message}</Text>
      ) : n > 0 ? (
        <Text style={[Type.caption, { color: th.text3 }]}>{caption}</Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 2 },
  link: { flexDirection: 'row', alignItems: 'center', gap: 5, height: 32 },
  card: { borderRadius: 18, borderWidth: 1, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', paddingRight: 8 },
  rowMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 14, padding: 14, paddingRight: 4 },
  statusHit: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  status: { width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
  footer: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, height: 54 },
});
