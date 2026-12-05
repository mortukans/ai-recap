/**
 * Full-screen searchable language picker. First row is "Automatic (device)"; the rest are every
 * supported UI language, shown in their own script with the English name underneath for search.
 * Selecting a language returns its code ('auto' for automatic).
 */
import { Ionicons } from '@expo/vector-icons';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FlatList, Modal, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Spacing } from '@/constants/theme';
import { LANGUAGES } from '../../i18n/languages';

interface Palette {
  text: string;
  textSecondary: string;
  background: string;
  backgroundElement: string;
}

interface Props {
  visible: boolean;
  selectedCode: string; // 'auto' or a language code
  palette: Palette;
  /** Header title; defaults to the app-language title. */
  title?: string;
  onSelect: (code: string) => void;
  onClose: () => void;
}

const AUTO = '__auto__';

export function LanguagePicker({ visible, selectedCode, palette: c, title, onSelect, onClose }: Props) {
  const { t } = useTranslation();
  const [filter, setFilter] = useState('');

  const rows = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const auto = { code: AUTO, native: t('ui.langAuto'), en: 'automatic device auto' };
    const langs = LANGUAGES.filter(
      (l) => q.length === 0 || l.native.toLowerCase().includes(q) || l.en.toLowerCase().includes(q) || l.code.toLowerCase().includes(q),
    );
    const autoMatches = q.length === 0 || auto.native.toLowerCase().includes(q) || auto.en.includes(q);
    return autoMatches ? [auto, ...langs] : langs;
  }, [filter, t]);

  const current = selectedCode && selectedCode !== 'auto' ? selectedCode : AUTO;

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <SafeAreaView style={[styles.fill, { backgroundColor: c.background }]} edges={['top', 'bottom']}>
        <View style={styles.header}>
          <Text style={[styles.title, { color: c.text }]}>{title ?? t('ui.appLanguage')}</Text>
          <Pressable onPress={onClose} hitSlop={8} accessibilityLabel={t('ui.close')}>
            <Ionicons name="close" size={24} color={c.text} />
          </Pressable>
        </View>
        <TextInput
          placeholder={t('ui.searchLanguages')}
          placeholderTextColor={c.textSecondary}
          value={filter}
          onChangeText={setFilter}
          autoCapitalize="none"
          autoCorrect={false}
          autoFocus
          style={[styles.search, { backgroundColor: c.backgroundElement, color: c.text }]}
        />
        <FlatList
          data={rows}
          keyExtractor={(r) => r.code}
          keyboardShouldPersistTaps="handled"
          renderItem={({ item }) => {
            const isAuto = item.code === AUTO;
            const selected = item.code === current;
            return (
              <Pressable
                onPress={() => {
                  onSelect(isAuto ? 'auto' : item.code);
                  onClose();
                }}
                style={[styles.row, { borderBottomColor: c.backgroundElement }]}>
                <View style={styles.fill}>
                  <Text style={[styles.rowName, { color: c.text }]} numberOfLines={1}>
                    {item.native}
                  </Text>
                  {!isAuto ? (
                    <Text style={[styles.rowSub, { color: c.textSecondary }]} numberOfLines={1}>
                      {item.en}
                    </Text>
                  ) : null}
                </View>
                {selected ? <Ionicons name="checkmark" size={20} color="#208AEF" /> : null}
              </Pressable>
            );
          }}
        />
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.four,
    paddingVertical: Spacing.three,
  },
  title: { fontSize: 20, fontWeight: '700' },
  search: { marginHorizontal: Spacing.four, height: 44, borderRadius: 12, paddingHorizontal: Spacing.three },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingHorizontal: Spacing.four,
    paddingVertical: Spacing.three,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rowName: { fontSize: 16, fontWeight: '500' },
  rowSub: { fontSize: 12, marginTop: 2 },
});
