/**
 * Settings → "Ziņot par problēmu" / "Ieteikt funkciju". Sends the message to our backend (`feedback`
 * Edge Function → public.feedback, owner-only). Adds app version, device model, OS, app language and plan
 * so a bug report is useful; a reply email is optional.
 */
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Platform, ScrollView, Text, View } from 'react-native';

import { ensureSession, supabase } from '../../api/supabase';
import { Button, Input } from '../../design/components';
import { Sheet } from '../../design/Sheet';
import { Type } from '../../design/typography';
import { useTheme } from '../../design/useTheme';

export type FeedbackKind = 'bug' | 'feature';

export function FeedbackSheet({ kind, plan, onClose }: { kind: FeedbackKind | null; plan: string; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const th = useTheme();
  const [message, setMessage] = useState('');
  const [email, setEmail] = useState('');
  const [sending, setSending] = useState(false);

  const close = () => {
    setMessage('');
    setEmail('');
    onClose();
  };

  const send = async () => {
    if (!kind || !message.trim() || sending) return;
    setSending(true);
    try {
      await ensureSession();
      const c = Constants as unknown as { nativeAppVersion?: string | null; nativeBuildVersion?: string | null };
      const { error } = await supabase.functions.invoke('feedback', {
        body: {
          kind,
          message: message.trim(),
          contact_email: email.trim() || undefined,
          app_version: c.nativeAppVersion ?? Constants.expoConfig?.version ?? null,
          build_number: c.nativeBuildVersion ?? null,
          platform: Platform.OS,
          os_version: Device.osVersion ?? null,
          device_model: Device.modelName ?? null,
          app_language: i18n.language,
          plan,
        },
      });
      if (error) throw error;
      close();
      Alert.alert(t('feedback.thanksTitle'), t('feedback.thanksBody'));
    } catch {
      Alert.alert(t('feedback.failedTitle'), t('feedback.failedBody'));
    } finally {
      setSending(false);
    }
  };

  const isBug = kind === 'bug';
  return (
    <Sheet visible={kind !== null} onClose={close} title={isBug ? t('feedback.bugTitle') : t('feedback.featureTitle')}>
      <ScrollView style={{ maxHeight: 520 }} contentContainerStyle={{ gap: 14 }} keyboardShouldPersistTaps="handled">
        <Text style={[Type.meta, { color: th.text2 }]}>{isBug ? t('feedback.bugHint') : t('feedback.featureHint')}</Text>
        <Input
          value={message}
          onChangeText={setMessage}
          placeholder={isBug ? t('feedback.bugPlaceholder') : t('feedback.featurePlaceholder')}
          multiline
          height={140}
          style={Type.bodyText}
          maxLength={4000}
        />
        <View style={{ gap: 6 }}>
          <Input
            value={email}
            onChangeText={setEmail}
            placeholder={t('feedback.emailPlaceholder')}
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
            textContentType="emailAddress"
          />
          <Text style={[Type.caption, { color: th.text3 }]}>{t('feedback.privacyNote')}</Text>
        </View>
        <Button label={sending ? t('feedback.sending') : t('feedback.send')} height={52} disabled={!message.trim() || sending} onPress={() => void send()} />
      </ScrollView>
    </Sheet>
  );
}
