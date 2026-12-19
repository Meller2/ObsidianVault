import { SETTINGS_ICONS } from '@aliasvault/client/settings/SettingsIcons';
import React, { useEffect, useState } from 'react';

import AlertMessage from '@/entrypoints/popup/components/AlertMessage';
import Button from '@/entrypoints/popup/components/Button';
import { SettingsField, SettingsGroup } from '@/entrypoints/popup/components/Settings/SettingsMenu';
import SettingsPageHeader from '@/entrypoints/popup/components/Settings/SettingsPageHeader';
import { useDb } from '@/entrypoints/popup/context/DbContext';
import { useLoading } from '@/entrypoints/popup/context/LoadingContext';
import { useVaultSync } from '@/entrypoints/popup/hooks/useVaultSync';

import { extensionGDriveAuthProvider } from '@/utils/gdrive/ExtensionGDriveAuthProvider';
import { sendMessage } from '@/utils/messaging/ExtensionMessaging';

/**
 * Google Drive `appDataFolder` sync settings page for the browser extension.
 */
const GoogleDriveSettings: React.FC = () => {
  const dbContext = useDb();
  const { syncVault } = useVaultSync();
  const { setIsInitialLoading, showLoading, hideLoading } = useLoading();

  const [email, setEmail] = useState<string | null>(null);
  const [clientId, setClientId] = useState('');
  const [redirectUrl, setRedirectUrl] = useState('');
  const [hasToken, setHasToken] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  /**
   * Reload current Google Drive auth state from storage.
   */
  const refresh = async (): Promise<void> => {
    const [storedEmail, storedClientId, tokenValid] = await Promise.all([
      extensionGDriveAuthProvider.getUserEmail(),
      extensionGDriveAuthProvider.getClientId(),
      extensionGDriveAuthProvider.hasValidToken(),
    ]);
    setEmail(storedEmail);
    setClientId(storedClientId);
    setHasToken(tokenValid);
  };

  useEffect(() => {
    setIsInitialLoading(false);
    setRedirectUrl(extensionGDriveAuthProvider.getRedirectUrl());
    void refresh();
  }, [setIsInitialLoading]);

  /**
   * Persist updated Google OAuth Client ID.
   */
  const handleSaveClientId = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setError(null);
    await extensionGDriveAuthProvider.setClientId(clientId);
    setMessage('Client ID сохранён.');
  };

  /**
   * Re-authenticate Google Drive access via background `launchWebAuthFlow`.
   */
  const handleReconnect = async (): Promise<void> => {
    setError(null);
    setMessage(null);
    showLoading();
    try {
      await extensionGDriveAuthProvider.setClientId(clientId);
      const res = await sendMessage('AUTH_GDRIVE_SIGN_IN', { clientId });
      if (!res.success) {
        setError(res.error ?? 'Не удалось переподключить Google аккаунт.');
        return;
      }
      await refresh();
      setMessage('Google Диск переподключён.');
      await syncVault();
    } finally {
      hideLoading();
    }
  };

  /**
   * Trigger a manual sync against Google Drive `appDataFolder`.
   */
  const handleSync = async (): Promise<void> => {
    setError(null);
    setMessage(null);
    showLoading();
    try {
      const ok = await syncVault();
      if (ok) {
        setMessage('Сейф синхронизирован.');
      } else {
        setError('Ошибка синхронизации. Попробуй переподключить Google.');
      }
      await refresh();
    } finally {
      hideLoading();
    }
  };

  /**
   * Copy browser extension redirect URI.
   */
  const copyRedirectUrl = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(redirectUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError('Не удалось скопировать Redirect URI.');
    }
  };

  return (
    <div className="space-y-4">
      <SettingsPageHeader
        icon={SETTINGS_ICONS.storage}
        title="Google Диск"
        description="Синхронизация зашифрованного сейфа через скрытую папку appDataFolder."
      />

      {error && <AlertMessage type="error" message={error} />}
      {message && <AlertMessage type="success" message={message} />}

      <SettingsGroup>
        <SettingsField>
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-sm font-medium text-gray-900 dark:text-white">
              <span className={`w-2.5 h-2.5 rounded-full ${hasToken && !dbContext.isOffline ? 'bg-emerald-500' : 'bg-amber-500'}`} />
              <span>{hasToken && !dbContext.isOffline ? 'Подключено' : 'Оффлайн / нужен повторный вход'}</span>
            </div>
            <p className="text-xs text-gray-500 dark:text-gray-400">Аккаунт: {email ?? 'не указан'}</p>
            <div className="flex gap-2">
              <Button type="button" onClick={() => void handleSync()}>Синхронизировать</Button>
              <Button type="button" variant="secondary" onClick={() => void handleReconnect()}>Переподключить</Button>
            </div>
          </div>
        </SettingsField>
      </SettingsGroup>

      <SettingsGroup>
        <SettingsField>
          <form onSubmit={handleSaveClientId} className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-gray-700 dark:text-gray-200 mb-1" htmlFor="settings-ext-gdrive-cid">
                Google OAuth Client ID
              </label>
              <input
                id="settings-ext-gdrive-cid"
                type="text"
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-xs"
              />
            </div>
            {redirectUrl && (
              <div className="flex items-center gap-2 text-[10px]">
                <code className="flex-1 truncate font-mono text-gray-600 dark:text-gray-300">{redirectUrl}</code>
                <button type="button" onClick={() => void copyRedirectUrl()} className="text-primary-600 dark:text-primary-400 hover:underline whitespace-nowrap">
                  {copied ? 'Готово' : 'Копировать'}
                </button>
              </div>
            )}
            <Button type="submit" variant="secondary">Сохранить Client ID</Button>
          </form>
        </SettingsField>
      </SettingsGroup>
    </div>
  );
};

export default GoogleDriveSettings;
