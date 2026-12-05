/**
 * First-launch onboarding (Product Plan §36 / MVP task M5-4 "guided setup"). Shows what the app does
 * (record → transcribe → recap → calendar → watch), then two honest choices: see the paid plans, or
 * continue Free (15-min recordings, 5 recaps a week, transcription and recaps included). Shown once; Settings
 * covers everything later, including bringing your own OpenRouter key.
 */
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, StyleSheet, Text, View, useColorScheme } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Colors, Spacing } from '@/constants/theme';
import { track } from '../analytics/track';
import { useTheme } from '../design/useTheme';
import { setOnboarded } from '../lib/prefs';

/** One icon + line in the intro card. Hoisted out of render so it isn't recreated each render. */
function Step({ icon, text, accentColor, textColor }: { icon: keyof typeof Ionicons.glyphMap; text: string; accentColor: string; textColor: string }) {
  return (
    <View style={styles.step}>
      <Ionicons name={icon} size={22} color={accentColor} />
      <Text style={[styles.stepText, { color: textColor }]}>{text}</Text>
    </View>
  );
}

export default function OnboardingScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const scheme = useColorScheme() ?? 'light';
  const c = Colors[scheme === 'dark' ? 'dark' : 'light'];
  const th = useTheme();

  const finish = async (choice: 'free' | 'plans', then?: () => void) => {
    track('onboarding_complete', { choice });
    await setOnboarded();
    router.back();
    then?.();
  };

  return (
    <SafeAreaView style={[styles.fill, { backgroundColor: c.background }]}>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={[styles.h1, { color: c.text }]}>{t('onboarding.title')}</Text>
        <Text style={[styles.lead, { color: c.textSecondary }]}>{t('onboarding.lead')}</Text>

        <View style={[styles.card, { backgroundColor: c.backgroundElement, borderColor: th.line }]}>
          <Step icon="mic-outline" text={t('onboarding.step1')} accentColor={th.accentText} textColor={c.text} />
          <Step icon="text-outline" text={t('onboarding.step2')} accentColor={th.accentText} textColor={c.text} />
          <Step icon="sparkles-outline" text={t('onboarding.step3')} accentColor={th.accentText} textColor={c.text} />
          <Step icon="calendar-outline" text={t('onboarding.step4')} accentColor={th.accentText} textColor={c.text} />
          <Step icon="watch-outline" text={t('onboarding.step5')} accentColor={th.accentText} textColor={c.text} />
        </View>

        <Text style={[styles.h2, { color: c.text }]}>{t('onboarding.chooseTitle')}</Text>

        <Pressable
          onPress={() => void finish('plans', () => router.push('/paywall'))}
          style={[styles.button, { backgroundColor: th.primaryBtn }]}>
          <Text style={[styles.buttonText, { color: th.onPrimaryBtn }]}>{t('onboarding.seePlans')}</Text>
        </Pressable>

        <Pressable onPress={() => void finish('free')} style={styles.link}>
          <Text style={[styles.linkText, { color: c.textSecondary }]}>{t('onboarding.continueFree')}</Text>
        </Pressable>
        <Text style={[styles.note, { color: c.textSecondary }]}>{t('onboarding.freeNote')}</Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { padding: Spacing.four, gap: Spacing.three, paddingTop: Spacing.six },
  h1: { fontFamily: 'Newsreader_500Medium', fontSize: 36, lineHeight: 38, letterSpacing: -0.7 },
  h2: { fontFamily: 'Newsreader_500Medium', fontSize: 22, lineHeight: 26, marginTop: Spacing.two },
  lead: { fontFamily: 'HankenGrotesk_400Regular', fontSize: 16, lineHeight: 23 },
  card: { borderRadius: 18, padding: Spacing.four, gap: Spacing.three, borderWidth: 1 },
  step: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
  stepText: { fontFamily: 'HankenGrotesk_400Regular', fontSize: 15, flex: 1, lineHeight: 21 },
  button: { height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
  buttonText: { fontFamily: 'HankenGrotesk_600SemiBold', fontSize: 15 },
  link: { alignItems: 'center', paddingVertical: Spacing.two },
  linkText: { fontFamily: 'HankenGrotesk_600SemiBold', fontSize: 15 },
  note: { fontFamily: 'HankenGrotesk_400Regular', fontSize: 12, lineHeight: 17, textAlign: 'center' },
});
