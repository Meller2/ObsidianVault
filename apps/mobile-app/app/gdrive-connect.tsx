import { AppErrorCode, extractErrorCode } from '@aliasvault/client/api/errors/AppErrorCodes';
import { MIN_ACCEPTED_PASSWORD_LENGTH } from '@aliasvault/client/utilities/PasswordStrength';
import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import * as Clipboard from 'expo-clipboard';
import { router } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import {
  completeMobileGDriveLogin,
  createMobileGDriveVault,
  getAndroidRedirectUri,
  inspectMobileGDriveVault,
  signInMobileGoogleDrive,
  unlockMobileGDriveVault,
} from '@/utils/gdrive/MobileGDriveAuth';

import { useColors } from '@/hooks/useColorScheme';

import { RobustPressable } from '@/components/ui/RobustPressable';
import { useApp } from '@/context/AppContext';
import { useDb } from '@/context/DbContext';
import { useWebApi } from '@/context/WebApiContext';
import NativeVaultManager from '@/specs/NativeVaultManager';

type Stage = 'connect' | 'create' | 'unlock' | 'autofill';

/**
 * Guided Android Google Drive `appDataFolder` onboarding with 1-tap default Autofill / Credential Provider setup.
 */
export default function GDriveConnectScreen(): React.ReactNode {
  const colors = useColors();
  const webApi = useWebApi();
  const appContext = useApp();
  const dbContext = useDb();

  const [stage, setStage] = useState<Stage>('connect');
  const [clientId, setClientId] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    void webApi.rawFetch('gdrive/oauth-config', { method: 'GET' })
      .then(async (res) => {
        if (res.ok) {
          const data = (await res.json()) as { clientId?: string };
          if (data.clientId) {
            setClientId(data.clientId);
          }
        }
      })
      .catch(() => undefined);
  }, [webApi]);

  const redirectUri = getAndroidRedirectUri(clientId);

  /**
   * Copy the Android OAuth redirect URI for Google Cloud Console setup.
   */
  const handleCopyRedirect = async (): Promise<void> => {
    await Clipboard.setStringAsync(redirectUri);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  /**
   * Sign in with Google OAuth PKCE and check for an existing vault in `appDataFolder`.
   */
  const handleConnectGoogle = async (): Promise<void> => {
    setError(null);
    setIsLoading(true);
    try {
      const authRes = await signInMobileGoogleDrive(clientId, webApi);
      setEmail(authRes.email);
      const inspection = await inspectMobileGDriveVault(webApi);
      setStage(inspection.exists ? 'unlock' : 'create');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось подключить Google Диск.');
    } finally {
      setIsLoading(false);
    }
  };

  /**
   * Create a brand-new encrypted vault in `appDataFolder` and bootstrap local SQLite storage.
   */
  const handleCreateVault = async (): Promise<void> => {
    setError(null);
    if (password.length < MIN_ACCEPTED_PASSWORD_LENGTH) {
      setError(`Мастер-пароль должен быть не короче ${MIN_ACCEPTED_PASSWORD_LENGTH} символов.`);
      return;
    }
    if (password !== confirmPassword) {
      setError('Пароли не совпадают.');
      return;
    }
    setIsLoading(true);
    try {
      const session = await createMobileGDriveVault(webApi, email || 'user@gmail.com', password);
      await completeMobileGDriveLogin(
        session,
        appContext.setAuthTokens,
        dbContext.storeUnlockKeyDerivationParams,
        appContext.setAuthMethods
      );
      dbContext.setDatabaseAvailable();
      await appContext.login();
      setStage('autofill');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось создать сейф.');
    } finally {
      setIsLoading(false);
    }
  };

  /**
   * Verify master password and pull the existing encrypted vault from `appDataFolder`.
   */
  const handleUnlockVault = async (): Promise<void> => {
    setError(null);
    setIsLoading(true);
    try {
      const session = await unlockMobileGDriveVault(webApi, password);
      await completeMobileGDriveLogin(
        session,
        appContext.setAuthTokens,
        dbContext.storeUnlockKeyDerivationParams,
        appContext.setAuthMethods
      );
      dbContext.setDatabaseAvailable();
      await appContext.login();
      setStage('autofill');
    } catch (err) {
      if (err instanceof Error && extractErrorCode(err.message) === AppErrorCode.UNLOCK_KEY_REJECTED) {
        setError('Неверный мастер-пароль.');
      } else {
        setError(err instanceof Error ? err.message : 'Не удалось расшифровать сейф.');
      }
    } finally {
      setIsLoading(false);
    }
  };

  const styles = StyleSheet.create({
    badge: {
      alignSelf: 'flex-start',
      backgroundColor: colors.primary + '1A',
      borderRadius: 999,
      marginBottom: 12,
      paddingHorizontal: 12,
      paddingVertical: 6,
    },
    badgeText: {
      color: colors.primary,
      fontSize: 12,
      fontWeight: '600',
    },
    card: {
      backgroundColor: colors.accentBackground,
      borderColor: colors.accentBorder,
      borderRadius: 20,
      borderWidth: 1,
      gap: 14,
      padding: 20,
    },
    container: {
      backgroundColor: colors.background,
      flex: 1,
    },
    content: {
      gap: 16,
      padding: 20,
    },
    errorBox: {
      backgroundColor: colors.errorBackground,
      borderColor: colors.errorBorder,
      borderRadius: 12,
      borderWidth: 1,
      padding: 12,
    },
    errorText: {
      color: colors.errorText,
      fontSize: 13,
    },
    input: {
      backgroundColor: colors.background,
      borderColor: colors.accentBorder,
      borderRadius: 12,
      borderWidth: 1,
      color: colors.text,
      fontSize: 14,
      paddingHorizontal: 14,
      paddingVertical: 12,
    },
    label: {
      color: colors.text,
      fontSize: 13,
      fontWeight: '600',
      marginBottom: 6,
    },
    primaryBtn: {
      alignItems: 'center',
      backgroundColor: colors.primary,
      borderRadius: 14,
      justifyContent: 'center',
      paddingVertical: 14,
    },
    primaryBtnText: {
      color: '#ffffff',
      fontSize: 15,
      fontWeight: '700',
    },
    redirectBox: {
      backgroundColor: colors.background,
      borderColor: colors.accentBorder,
      borderRadius: 12,
      borderWidth: 1,
      gap: 6,
      padding: 12,
    },
    redirectText: {
      color: colors.textMuted,
      fontFamily: 'SpaceMono',
      fontSize: 11,
    },
    secondaryBtn: {
      alignItems: 'center',
      borderColor: colors.accentBorder,
      borderRadius: 14,
      borderWidth: 1,
      paddingVertical: 13,
    },
    secondaryBtnText: {
      color: colors.text,
      fontSize: 14,
      fontWeight: '600',
    },
    subtitle: {
      color: colors.textMuted,
      fontSize: 14,
      lineHeight: 20,
    },
    title: {
      color: colors.text,
      fontSize: 26,
      fontWeight: '800',
    },
  });

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <RobustPressable onPress={() => router.back()}>
          <MaterialIcons name="arrow-back" size={24} color={colors.text} />
        </RobustPressable>

        <View>
          <View style={styles.badge}>
            <Text style={styles.badgeText}>Zero-Knowledge · appDataFolder</Text>
          </View>
          <Text style={styles.title}>
            {stage === 'connect' && 'Google Диск'}
            {stage === 'create' && 'Новый сейф'}
            {stage === 'unlock' && 'Сейф найден'}
            {stage === 'autofill' && 'Готово!'}
          </Text>
          <Text style={styles.subtitle}>
            {stage === 'connect' && 'Пароли шифруются локально (Argon2id + AES-256-GCM) и синхронизируются через скрытую папку Google Диска.'}
            {(stage === 'create' || stage === 'unlock') && `Аккаунт: ${email}`}
            {stage === 'autofill' && 'Включи AliasVault как системный менеджер паролей и passkey по умолчанию на Android.'}
          </Text>
        </View>

        {error && (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{error}</Text>
          </View>
        )}

        <View style={styles.card}>
          {stage === 'connect' && (
            <>
              <View>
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
              </View>
              <View style={styles.redirectBox}>
                <Text style={styles.label}>Redirect URI (OAuth):</Text>
                <Text style={styles.redirectText}>{redirectUri}</Text>
                <RobustPressable onPress={() => void handleCopyRedirect()}>
                  <Text style={styles.badgeText}>{copied ? 'Скопировано' : 'Копировать URI'}</Text>
                </RobustPressable>
              </View>
              <RobustPressable style={styles.primaryBtn} onPress={() => void handleConnectGoogle()} disabled={isLoading}>
                {isLoading ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryBtnText}>Войти через Google</Text>}
              </RobustPressable>
            </>
          )}

          {stage === 'create' && (
            <>
              <View>
                <Text style={styles.label}>Придумай мастер-пароль</Text>
                <TextInput
                  style={styles.input}
                  value={password}
                  onChangeText={setPassword}
                  placeholder="Минимум 8 символов"
                  placeholderTextColor={colors.placeholder}
                  secureTextEntry
                />
              </View>
              <View>
                <Text style={styles.label}>Повтори мастер-пароль</Text>
                <TextInput
                  style={styles.input}
                  value={confirmPassword}
                  onChangeText={setConfirmPassword}
                  placeholder="Повтори пароль"
                  placeholderTextColor={colors.placeholder}
                  secureTextEntry
                />
              </View>
              <RobustPressable style={styles.primaryBtn} onPress={() => void handleCreateVault()} disabled={isLoading}>
                {isLoading ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryBtnText}>Создать сейф</Text>}
              </RobustPressable>
            </>
          )}

          {stage === 'unlock' && (
            <>
              <View>
                <Text style={styles.label}>Мастер-пароль</Text>
                <TextInput
                  style={styles.input}
                  value={password}
                  onChangeText={setPassword}
                  placeholder="••••••••"
                  placeholderTextColor={colors.placeholder}
                  secureTextEntry
                />
              </View>
              <RobustPressable style={styles.primaryBtn} onPress={() => void handleUnlockVault()} disabled={isLoading}>
                {isLoading ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryBtnText}>Расшифровать и войти</Text>}
              </RobustPressable>
            </>
          )}

          {stage === 'autofill' && (
            <>
              <RobustPressable
                style={styles.primaryBtn}
                onPress={() => void NativeVaultManager.openAutofillSettingsPage()}
              >
                <Text style={styles.primaryBtnText}>Сделать менеджером паролей по умолчанию</Text>
              </RobustPressable>
              <RobustPressable
                style={styles.secondaryBtn}
                onPress={() => router.replace('/(tabs)/items')}
              >
                <Text style={styles.secondaryBtnText}>Открыть сейф</Text>
              </RobustPressable>
            </>
          )}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
