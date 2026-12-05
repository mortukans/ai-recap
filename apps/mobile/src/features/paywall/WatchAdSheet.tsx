/**
 * "Watch an ad for a free recap" sheet. Shown to a Free user who has used their weekly recaps: watch a
 * rewarded video → earn one extra recap (as many times as they like). Styled to the app's design
 * system (Sheet + Button + accent badge). Falls back gracefully if the ad SDK isn't present.
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import { track } from '../../analytics/track';
import { showRewardedAd } from '../../ads/rewarded';
import { Button } from '../../design/components';
import { Icon } from '../../design/icons';
import { Sheet } from '../../design/Sheet';
import { Type } from '../../design/typography';
import { useTheme } from '../../design/useTheme';
import { grantBonusCredit } from '../../purchases/bonus';

export function WatchAdSheet({
  visible,
  onClose,
  onSeePlans,
  onUnlock,
}: {
  visible: boolean;
  onClose: () => void;
  onSeePlans: () => void;
  /** Spend the earned credit (server) and proceed to recording. Returns whether it was allowed. */
  onUnlock: () => Promise<boolean>;
}) {
  const th = useTheme();
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // Side effect only (no setState) → compiler-safe. `busy` self-clears in onWatch's finally; `err` is
  // cleared on every exit path (retry / close / see-plans) below.
  useEffect(() => {
    if (visible) track('ad_offered');
  }, [visible]);

  const handleClose = () => {
    setErr(null);
    onClose();
  };

  const handleSeePlans = () => {
    setErr(null);
    onSeePlans();
  };

  const onWatch = async () => {
    setErr(null);
    setBusy(true);
    try {
      const outcome = await showRewardedAd();
      if (!outcome.earned) {
        track('ad_failed', { reason: outcome.failed ? 'load_failed' : 'not_earned' });
        setErr(outcome.failed ? t('ad.loadFailed') : t('ad.notEarned'));
        return;
      }
      const granted = await grantBonusCredit();
      if (!granted) {
        track('ad_failed', { reason: 'grant_failed' });
        setErr(t('ad.loadFailed'));
        return;
      }
      track('ad_completed');
      const ok = await onUnlock(); // parent spends the credit + navigates (and closes the sheet)
      if (!ok) setErr(t('ad.loadFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet visible={visible} onClose={handleClose} title={t('ad.title')}>
      <View style={styles.badgeRow}>
        <View style={[styles.badge, { backgroundColor: th.accentTint }]}>
          <Icon name="play" size={24} color={th.accentText} />
        </View>
      </View>
      <Text style={[Type.body, { fontSize: 16, lineHeight: 22, color: th.text, textAlign: 'center' }]}>{t('ad.body')}</Text>
      <Text style={[Type.meta, { color: th.text2, textAlign: 'center' }]}>{t('ad.sub')}</Text>

      {err ? <Text style={[Type.meta, { color: th.destructive, textAlign: 'center' }]}>{err}</Text> : null}

      {busy ? (
        <View style={[styles.busy, { backgroundColor: th.primaryBtn }]}>
          <ActivityIndicator color={th.onPrimaryBtn} />
        </View>
      ) : (
        <Button label={t('ad.watch')} icon="play" height={56} onPress={() => void onWatch()} />
      )}
      <Button label={t('ad.seePlans')} variant="secondary" height={48} onPress={handleSeePlans} disabled={busy} />
      <Button label={t('ad.notNow')} variant="ghost" height={44} onPress={handleClose} disabled={busy} />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  badgeRow: { alignItems: 'center' },
  badge: { width: 56, height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center' },
  busy: { height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center' },
});
