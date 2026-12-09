/**
 * "Visi datumi" sheet (v5 plan §4.2): tick dates, choose where they go (AI Recap / iOS kalendārs /
 * Abi), add them with one button. Vague dates ("Bez precīza datuma") need a day picked first.
 */
import DateTimePicker from '@react-native-community/datetimepicker';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { type CalendarEvent, calendarRepo } from '../../db';
import { Button } from '../../design/components';
import { Icon } from '../../design/icons';
import { Sheet } from '../../design/Sheet';
import { Type } from '../../design/typography';
import { useTheme } from '../../design/useTheme';
import type { CalendarDestination } from '../../lib/calendarPrefs';
import { notifyCalendarDataChange } from './addDates';
import { DatePlate, DestinationPicker, countKey, dateMeta, typeColor } from './datesUi';

function startOfToday(): number {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function sortDates(events: CalendarEvent[]): CalendarEvent[] {
  const today = startOfToday();
  const exact = events.filter((e) => e.confidence === 'exact' && e.startAt > 0);
  const up = exact.filter((e) => e.startAt >= today).sort((a, b) => a.startAt - b.startAt);
  const past = exact.filter((e) => e.startAt < today).sort((a, b) => b.startAt - a.startAt);
  return [...up, ...past];
}

export function AllDatesSheet({
  visible,
  events,
  iosEnabled,
  destination,
  onDestination,
  onAdd,
  onClose,
}: {
  visible: boolean;
  /** This recap's non-dismissed dates. */
  events: CalendarEvent[];
  iosEnabled: boolean;
  destination: CalendarDestination;
  onDestination: (d: CalendarDestination) => void;
  onAdd: (items: CalendarEvent[], destination: CalendarDestination) => void;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const th = useTheme();
  const today = startOfToday();
  const exact = useMemo(() => sortDates(events), [events]);
  const vague = useMemo(() => events.filter((e) => e.confidence === 'vague' || e.startAt <= 0), [events]);
  const selectable = exact.filter((e) => e.status !== 'added');
  // Default: upcoming, not-yet-added dates ticked; past ones unticked. Reset whenever the sheet opens.
  const [ticked, setTicked] = useState<Set<string>>(() => new Set());
  const [openedFor, setOpenedFor] = useState<string>('');
  const openKey = visible ? exact.map((e) => `${e.id}:${e.status}`).join(',') : '';
  if (visible && openKey !== openedFor) {
    setOpenedFor(openKey);
    setTicked(new Set(selectable.filter((e) => e.startAt >= today).map((e) => e.id)));
  }
  const [picking, setPicking] = useState<CalendarEvent | null>(null);
  const [pickDate, setPickDate] = useState<Date>(new Date());

  const allTicked = selectable.length > 0 && selectable.every((e) => ticked.has(e.id));
  const toggle = (id: string) =>
    setTicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const confirmPick = async () => {
    if (!picking) return;
    const d = new Date(pickDate);
    d.setHours(0, 0, 0, 0);
    const resolved: CalendarEvent = { ...picking, confidence: 'exact', startAt: d.getTime(), allDay: true };
    await calendarRepo.saveEvents([resolved]);
    setTicked((prev) => new Set(prev).add(resolved.id));
    setOpenedFor((k) => `${k}+${resolved.id}`); // keep the current ticks (don't reset to defaults)
    setPicking(null);
    notifyCalendarDataChange();
  };

  const n = ticked.size;
  const whereLabel = (e: CalendarEvent) =>
    e.inApp && e.iosEventId ? t('dates.whereBoth') : e.iosEventId ? t('dates.whereIos') : t('dates.whereApp');

  return (
    <Sheet visible={visible} onClose={onClose}>
      <View style={styles.head}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={[Type.detailTitle, { fontSize: 24, lineHeight: 28, color: th.text }]}>{t('dates.allTitle')}</Text>
          <Text style={[Type.meta, { color: th.text2 }]}>{t(countKey('dates.foundInRecap', events.length, i18n.language), { n: events.length })}</Text>
        </View>
        {selectable.length > 0 ? (
          <Pressable
            hitSlop={10}
            accessibilityRole="button"
            onPress={() => setTicked(allTicked ? new Set() : new Set(selectable.map((e) => e.id)))}>
            <Text style={[Type.buttonSmall, { color: th.accentText }]}>{allTicked ? t('dates.deselectAll') : t('dates.selectAll')}</Text>
          </Pressable>
        ) : null}
      </View>

      {picking ? (
        <View style={{ gap: 12 }}>
          <Text style={[Type.metaStrong, { color: th.text }]}>{picking.title}</Text>
          {picking.sourceText ? <Text style={[Type.meta, { color: th.text2 }]}>„{picking.sourceText}”</Text> : null}
          <DateTimePicker value={pickDate} mode="date" display="inline" onChange={(_, d) => d && setPickDate(d)} themeVariant={th.scheme} accentColor={th.accent} />
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <Button label={t('ui.cancel')} variant="secondary" height={48} flex={1} onPress={() => setPicking(null)} />
            <Button label={t('dates.pickDateConfirm')} height={48} flex={1} onPress={() => void confirmPick()} />
          </View>
        </View>
      ) : (
        <>
          <ScrollView style={{ maxHeight: 440 }} contentContainerStyle={{ gap: 14 }}>
            {exact.length > 0 ? (
              <View style={[styles.card, { backgroundColor: th.surface, borderColor: th.line }]}>
                {exact.map((e, i) => {
                  const added = e.status === 'added';
                  const on = ticked.has(e.id);
                  return (
                    <Pressable
                      key={e.id}
                      disabled={added}
                      onPress={() => toggle(e.id)}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: added || on, disabled: added }}
                      accessibilityLabel={e.title}
                      style={[styles.row, { borderTopColor: th.line, borderTopWidth: i === 0 ? 0 : 1, opacity: added ? 0.62 : 1 }]}>
                      <View style={styles.checkHit}>
                        {added ? (
                          <View style={[styles.check, { backgroundColor: th.success }]}>
                            <Icon name="check" size={13} color="#fff" strokeWidth={2.6} />
                          </View>
                        ) : (
                          <View style={[styles.check, on ? { backgroundColor: th.accent } : { borderWidth: 2, borderColor: th.dot }]}>
                            {on ? <Icon name="check" size={13} color={th.onAccent} strokeWidth={2.6} /> : null}
                          </View>
                        )}
                      </View>
                      <DatePlate ev={e} size="sm" />
                      <View style={{ flex: 1, gap: 2 }}>
                        <Text style={[Type.metaStrong, { color: th.text, fontSize: 15 }]} numberOfLines={1}>
                          {e.title}
                        </Text>
                        <View style={styles.metaRow}>
                          <View style={[styles.typeDot, { backgroundColor: typeColor(e, th) }]} />
                          <Text style={[Type.meta, { color: th.text2, flexShrink: 1 }]} numberOfLines={1}>
                            {added ? t('dates.alreadyAdded', { where: whereLabel(e) }) : dateMeta(e, t, i18n.language)}
                          </Text>
                        </View>
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            ) : null}

            {vague.length > 0 ? (
              <View style={{ gap: 8 }}>
                <Text style={[Type.sectionLabel, { color: th.text2 }]}>{t('dates.noExactDate', { n: vague.length })}</Text>
                {vague.map((e) => (
                  <View key={e.id} style={[styles.vague, { borderColor: th.line }]}>
                    <DatePlate ev={e} size="sm" />
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text style={[Type.metaStrong, { color: th.text, fontSize: 15 }]} numberOfLines={1}>
                        {e.title}
                      </Text>
                      {e.sourceText ? (
                        <Text style={[Type.meta, { color: th.text2 }]} numberOfLines={1}>
                          „{e.sourceText}”
                        </Text>
                      ) : null}
                    </View>
                    <Button
                      label={t('dates.pickDate')}
                      variant="secondary"
                      height={36}
                      onPress={() => {
                        setPickDate(new Date());
                        setPicking(e);
                      }}
                    />
                  </View>
                ))}
              </View>
            ) : null}
          </ScrollView>

          <View style={[styles.bottom, { borderTopColor: th.line }]}>
            <DestinationPicker value={destination} iosEnabled={iosEnabled} onChange={onDestination} />
            <Button
              label={n === 0 ? t('dates.pickSome') : t(countKey('dates.addN', n, i18n.language), { n })}
              height={56}
              disabled={n === 0}
              onPress={() => onAdd(exact.filter((e) => ticked.has(e.id) && e.status !== 'added'), destination)}
            />
          </View>
        </>
      )}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  card: { borderRadius: 18, borderWidth: 1, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, paddingRight: 14, paddingLeft: 4 },
  checkHit: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  check: { width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  typeDot: { width: 6, height: 6, borderRadius: 3 },
  vague: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: 16, borderWidth: 1.5, borderStyle: 'dashed' },
  bottom: { borderTopWidth: 1, paddingTop: 14, gap: 12 },
});
