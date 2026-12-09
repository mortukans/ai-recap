/**
 * Shared state + handlers for the v5 dates UI on any screen (recap detail, Calendar tab): calendar
 * prefs (iPhone switch, remembered destination), the Undo toast, and add / dismiss / remove actions.
 */
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert } from 'react-native';

import type { CalendarEvent } from '../../db';
import {
  type CalendarDestination,
  type CalendarPrefs,
  DEFAULT_CALENDAR_PREFS,
  getCalendarPrefs,
  onCalendarPrefsChange,
  updateCalendarPrefs,
} from '../../lib/calendarPrefs';
import { type AddResult, addDates, addSingleDate, dismissDates, removeFromApp, removeFromIosState } from './addDates';
import { type ToastState, countKey } from './datesUi';
import { openIosSettings } from './iosCalendar';

let toastSeq = 0;

export function useDateActions() {
  const { t, i18n } = useTranslation();
  const [prefs, setPrefs] = useState<CalendarPrefs>(DEFAULT_CALENDAR_PREFS);
  const [toast, setToast] = useState<ToastState | null>(null);

  useEffect(() => {
    void getCalendarPrefs().then(setPrefs);
    return onCalendarPrefsChange(setPrefs);
  }, []);

  const destination: CalendarDestination = prefs.iosEnabled ? prefs.lastDestination : 'app';
  const setDestination = useCallback((d: CalendarDestination) => void updateCalendarPrefs({ lastDestination: d }), []);
  const hideToast = useCallback(() => setToast(null), []);

  const whereText = useCallback(
    (d: CalendarDestination) => (d === 'app' ? t('dates.toastWhereApp') : d === 'ios' ? t('dates.toastWhereIos') : t('dates.toastWhereBoth')),
    [t],
  );

  const showAdded = useCallback(
    (r: AddResult) => {
      setToast({
        id: ++toastSeq,
        title: t(countKey('dates.toastAdded', r.count, i18n.language), { n: r.count }),
        subtitle: whereText(r.destination),
        onUndo: () => {
          setToast(null);
          void r.undo();
        },
      });
      if (r.iosDenied) {
        Alert.alert(t('dates.noIosAccess'), t('dates.noIosAccessBody'), [
          { text: t('ui.close'), style: 'cancel' },
          { text: t('dates.openSettings'), onPress: () => void openIosSettings() },
        ]);
      }
    },
    [t, i18n.language, whereText],
  );

  const add = useCallback(
    async (items: CalendarEvent[], d: CalendarDestination = destination) => {
      if (items.length === 0) return;
      showAdded(await addDates(items, d));
    },
    [destination, showAdded],
  );

  const addOne = useCallback(
    async (ev: CalendarEvent, d: CalendarDestination = destination): Promise<boolean> => {
      const out = await addSingleDate(ev, d);
      if (out.kind === 'canceled') return false;
      if (out.result) showAdded(out.result);
      return true;
    },
    [destination, showAdded],
  );

  const dismiss = useCallback(
    async (ev: CalendarEvent) => {
      const undo = await dismissDates([ev]);
      setToast({
        id: ++toastSeq,
        title: t('dates.toastDismissed'),
        onUndo: () => {
          setToast(null);
          void undo();
        },
      });
    },
    [t],
  );

  const removeApp = useCallback(async (ev: CalendarEvent) => removeFromApp(ev), []);

  const removeIos = useCallback(
    async (ev: CalendarEvent) => {
      const ok = await removeFromIosState(ev);
      if (!ok) Alert.alert(t('dates.removeIosManualTitle'), t('dates.removeIosManualBody'));
    },
    [t],
  );

  return { prefs, destination, setDestination, toast, hideToast, add, addOne, dismiss, removeApp, removeIos };
}
