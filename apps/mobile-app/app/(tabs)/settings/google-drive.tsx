import { Stack } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { signInMobileGoogleDrive } from '@/utils/gdrive/MobileGDriveAuth';

import { useColors } from '@/hooks/useColorScheme';
import { useVaultSync } from '@/hooks/useVaultSync';

import { ThemedContainer } from '@/components/themed/ThemedContainer';
import { RobustPressable } from '@/components/ui/RobustPressable';
import { useWebApi } from '@/context/WebApiContext';
import NativeVaultManager from '@/specs/NativeVaultManager';

/**
 * Android settings screen for managing Google Drive `appDataFolder` sync and default Autofill provider selection.
 */
export default function GoogleDriveSettingsScreen(): React.ReactNode {
  const colors = useColors();
  const webApi = useWebApi();
  const { syncVault } = useVaultSync();

  const [email, setEmail] = useState<string | null>(null);
  const [clientId, setClientId] = useState('');
  const [hasToken, setHasToken] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const loadConfig = useCallback(async (): Promise<void> => {
    try {
      const res = await webApi.rawFetch('gdrive/oauth-config', { method: 'GET' });
      if (res.ok) {
        const data = (await res.json()) as { clientId?: string; email?: string | null; hasToken?: boolean };
        setClientId(data.clientId ?? '');
        setEmail(data.email ?? null);
        setHasToken(Boolean(data.hasToken));
      }
    } catch {
      // Ignore transient read error.
    }
  }, [webApi]);

  useEffect(() => {
    let cancelled = false;
    webApi.rawFetch('gdrive/oauth-config', { method: 'GET' })
      .then(async (res) => {
        if (!cancelled && res.ok) {
          const data = (await res.json()) as { clientId?: string; email?: string | null; hasToken?: boolean };
          setClientId(data.clientId ?? '');
          setEmail(data.email ?? null);
          setHasToken(Boolean(data.hasToken));
        }
      })
      .catch(() => undefined);
    return (): void => {
      cancelled = true;
    };
  }, [webApi]);

  /**
   * Run manual sync against Google Drive `appDataFolder`.
   */
  const handleSync = async (): Promise<void> => {
    setIsBusy(true);
    setStatusMessage(null);
    try {
      const ok = await syncVault({
        /** Report sync failure message inline. */
        onError: (msg) => setStatusMessage(msg),
      });
      if (ok) {
        setStatusMessage('Сейф синхронизирован с Google Диском.');
      }
    } finally {
      setIsBusy(false);
    }
  };

  /**
   * Re-run interactive Google OAuth PKCE sign-in.
   */
  const handleReconnect = async (): Promise<void> => {
    setIsBusy(true);
    setStatusMessage(null);
    try {
      await signInMobileGoogleDrive(clientId, webApi);
      await loadConfig();
      setStatusMessage('Google аккаунт переподключён.');
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Ошибка переподключения.');
    } finally {
      setIsBusy(false);
    }
  };

  const styles = StyleSheet.create({
    card: {
      backgroundColor: colors.accentBackground,
      borderColor: colors.accentBorder,
      borderRadius: 16,
      borderWidth: 1,
      gap: 12,
      padding: 16,
    },
    content: {
      gap: 16,
      padding: 16,
    },
    input: {
      backgroundColor: colors.background,
      borderColor: colors.accentBorder,
      borderRadius: 10,
      borderWidth: 1,
      color: colors.text,
      fontSize: 13,
      paddingHorizontal: 12,
      paddingVertical: 10,
    },
    label: {
      color: colors.text,
      fontSize: 13,
      fontWeight: '600',
    },
    meta: {
      color: colors.textMuted,
      fontSize: 13,
    },
    primaryBtn: {
      alignItems: 'center',
      backgroundColor: colors.primary,
      borderRadius: 12,
      paddingVertical: 12,
    },
    primaryBtnText: {
      color: '#ffffff',
      fontSize: 14,
      fontWeight: '700',
    },
    secondaryBtn: {
      alignItems: 'center',
      borderColor: colors.accentBorder,
      borderRadius: 12,
      borderWidth: 1,
      paddingVertical: 11,
    },
    secondaryBtnText: {
      color: colors.text,
      fontSize: 14,
      fontWeight: '600',
    },
    status: {
      color: colors.primary,
      fontSize: 13,
      fontWeight: '500',
    },
  });

  return (
    <ThemedContainer>
      <Stack.Screen options={{ title: 'Google Диск' }} />
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.card}>
          <Text style={styles.label}>
            {hasToken ? 'Подключено к Google Диску' : 'Требуется повторный вход'}
          </Text>
          <Text style={styles.meta}>Аккаунт: {email ?? 'не указан'} · Папка: appDataFolder</Text>
          {statusMessage && <Text style={styles.status}>{statusMessage}</Text>}
          <RobustPressable style={styles.primaryBtn} onPress={() => void handleSync()} disabled={isBusy}>
            {isBusy ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryBtnText}>Синхронизировать сейчас</Text>}
          </RobustPressable>
          <RobustPressable style={styles.secondaryBtn} onPress={() => void handleReconnect()} disabled={isBusy}>
            <Text style={styles.secondaryBtnText}>Переподключить Google аккаунт</Text>
          </RobustPressable>
        </View>

        <View style={styles.card}>
          <Text style={styles.label}>Google OAuth Android Client ID</Text>
          <TextInput
            style={styles.input}
            value={clientId}
            onChangeText={setClientId}
            placeholder="1234567890-xxxx.apps.googleusercontent.com"
            placeholderTextColor={colors.placeholder}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <RobustPressable
            style={styles.secondaryBtn}
            onPress={() => void NativeVaultManager.openAutofillSettingsPage()}
          >
            <Text style={styles.secondaryBtnText}>Менеджер паролей по умолчанию (Autofill)</Text>
          </RobustPressable>
        </View>
      </ScrollView>
    </ThemedContainer>
  );
}
