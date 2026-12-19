import React, { useEffect, useState } from 'react';

import AlertMessageError from '@/components/alerts/AlertMessageError';
import SettingsPageHeader from '@/components/settings/SettingsPageHeader';
import Card from '@/components/shared/Card';
import FormLabel from '@/components/shared/FormLabel';
import Icon from '@/components/shared/Icon';
import { useDb } from '@/context/DbContext';
import { useLoading } from '@/context/LoadingContext';
import { useNotifications } from '@/context/NotificationContext';
import { usePageTitle } from '@/hooks/usePageTitle';
import { useVaultSync } from '@/hooks/useVaultSync';
import { webGDriveAuthProvider } from '@/services/WebGDriveAuthProvider';

/**
 * Settings screen for managing Google Drive `appDataFolder` sync, OAuth Client ID, and account reconnection.
 */
const GoogleDriveSettings: React.FC = () => {
  const dbContext = useDb();
  const { syncVault } = useVaultSync();
  const notifications = useNotifications();
  const { showLoading, hideLoading } = useLoading();
  usePageTitle('Google Диск и синхронизация');

  const [email, setEmail] = useState<string | null>(null);
  const [clientId, setClientId] = useState('');
  const [hasToken, setHasToken] = useState(false);
  const [error, setError] = useState('');
  const [originCopied, setOriginCopied] = useState(false);

  /**
   * Refresh stored Google Drive connection details.
   */
  const refreshState = async (): Promise<void> => {
    const [storedEmail, storedClientId, tokenValid] = await Promise.all([
      webGDriveAuthProvider.getUserEmail(),
      webGDriveAuthProvider.getClientId(),
      webGDriveAuthProvider.hasValidToken(),
    ]);
    setEmail(storedEmail);
    setClientId(storedClientId);
    setHasToken(tokenValid);
  };

  useEffect(() => {
    void refreshState();
  }, []);

  /**
   * Save an updated OAuth Web Client ID.
   */
  const handleSaveClientId = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setError('');
    await webGDriveAuthProvider.setClientId(clientId);
    notifications.addSuccessMessage('Google OAuth Client ID сохранён.');
  };

  /**
   * Trigger an interactive Google sign-in to refresh Drive access.
   */
  const handleReconnect = async (): Promise<void> => {
    setError('');
    showLoading('Обновляем доступ к Google Диску...');
    try {
      await webGDriveAuthProvider.signInInteractive(clientId);
      await refreshState();
      notifications.addSuccessMessage('Google Диск подключён.');
      await syncVault();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось переподключить Google аккаунт.');
    } finally {
      hideLoading();
    }
  };

  /**
   * Run a manual full sync against Google Drive `appDataFolder`.
   */
  const handleManualSync = async (): Promise<void> => {
    setError('');
    showLoading('Синхронизируем с Google Диском...');
    try {
      const ok = await syncVault();
      if (ok) {
        notifications.addSuccessMessage('Сейф синхронизирован с Google Диском.');
      } else {
        setError('Не удалось синхронизировать сейф. Попробуй переподключить Google аккаунт.');
      }
      await refreshState();
    } finally {
      hideLoading();
    }
  };

  /**
   * Copy current browser origin for Google Cloud Console setup.
   */
  const copyOrigin = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(window.location.origin);
      setOriginCopied(true);
      setTimeout(() => setOriginCopied(false), 2000);
    } catch {
      setError('Не удалось скопировать адрес.');
    }
  };

  return (
    <>
      <SettingsPageHeader
        icon="storage"
        title="Google Диск"
        description="Твой зашифрованный сейф хранится в скрытой папке appDataFolder и синхронизируется напрямую с Google."
      />

      <div className="space-y-4">
        {error && <AlertMessageError message={error} />}

        <Card>
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <span className={`w-2.5 h-2.5 rounded-full ${hasToken && !dbContext.isOffline ? 'bg-emerald-500' : 'bg-amber-500'}`} />
                <span className="font-semibold text-slate-900 dark:text-white">
                  {hasToken && !dbContext.isOffline ? 'Подключено к Google Диску' : 'Требуется переподключение или оффлайн'}
                </span>
              </div>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                Аккаунт: <span className="font-medium text-slate-700 dark:text-slate-200">{email ?? 'не указан'}</span> · Хранилище: <code className="font-mono text-xs">appDataFolder</code>
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void handleManualSync()}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold text-white bg-primary-600 hover:bg-primary-500 transition-colors"
              >
                <Icon name="refresh" className="w-4 h-4" />
                Синхронизировать
              </button>
              <button
                type="button"
                onClick={() => void handleReconnect()}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium border border-slate-300 dark:border-white/15 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/5 transition-colors"
              >
                Переподключить
              </button>
            </div>
          </div>
        </Card>

        <Card>
          <form onSubmit={handleSaveClientId} className="space-y-4">
            <div>
              <FormLabel htmlFor="settingsGdriveClientId">Google OAuth Web Client ID</FormLabel>
              <input
                id="settingsGdriveClientId"
                type="text"
                value={clientId}
                onChange={e => setClientId(e.target.value)}
                placeholder="1234567890-xxxx.apps.googleusercontent.com"
                className="w-full px-3.5 py-2.5 rounded-xl bg-white dark:bg-slate-900/80 border border-slate-300 dark:border-white/15 text-slate-900 dark:text-white text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
              />
            </div>
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span>Origin:</span>
                <code className="px-2 py-1 rounded bg-slate-100 dark:bg-black/30 font-mono">{window.location.origin}</code>
                <button type="button" onClick={() => void copyOrigin()} className="text-primary-600 dark:text-primary-400 hover:underline">
                  {originCopied ? 'Скопировано' : 'Копировать'}
                </button>
              </div>
              <button type="submit" className="px-4 py-2 rounded-xl text-sm font-semibold text-white bg-primary-600 hover:bg-primary-500 transition-colors">
                Сохранить Client ID
              </button>
            </div>
          </form>
        </Card>
      </div>
    </>
  );
};

export default GoogleDriveSettings;
