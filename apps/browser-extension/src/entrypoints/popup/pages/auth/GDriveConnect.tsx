import { AppErrorCode, extractErrorCode } from '@aliasvault/client/api/errors/AppErrorCodes';
import { MIN_ACCEPTED_PASSWORD_LENGTH } from '@aliasvault/client/utilities/PasswordStrength';
import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import AlertMessage from '@/entrypoints/popup/components/AlertMessage';
import Button from '@/entrypoints/popup/components/Button';
import Icon from '@/entrypoints/popup/components/Icons/Icon';
import PasswordStrengthIndicator from '@/entrypoints/popup/components/PasswordStrengthIndicator';
import { useAuth } from '@/entrypoints/popup/context/AuthContext';
import { useLoading } from '@/entrypoints/popup/context/LoadingContext';
import { PopoutUtility } from '@/entrypoints/popup/utils/PopoutUtility';

import { createExtensionGDriveBackend, extensionGDriveAuthProvider } from '@/utils/gdrive/ExtensionGDriveAuthProvider';
import { persistExtensionGDriveSession } from '@/utils/gdrive/ExtensionGDriveSession';
import { sendMessage } from '@/utils/messaging/ExtensionMessaging';

type Stage = 'connect' | 'create' | 'unlock';

/**
 * Google Drive `appDataFolder` onboarding and unlock page for Chromium and Gecko extensions.
 */
const GDriveConnect: React.FC = () => {
  const navigate = useNavigate();
  const auth = useAuth();
  const { setIsInitialLoading, showLoading, hideLoading } = useLoading();

  const [stage, setStage] = useState<Stage>('connect');
  const [clientId, setClientId] = useState('');
  const [redirectUrl, setRedirectUrl] = useState('');
  const [connectedEmail, setConnectedEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setIsInitialLoading(false);
    setRedirectUrl(extensionGDriveAuthProvider.getRedirectUrl());
    void extensionGDriveAuthProvider.getClientId().then(setClientId);
  }, [setIsInitialLoading]);

  /**
   * Copy the browser extension OAuth Redirect URI to clipboard.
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

  /**
   * Run interactive Google OAuth in background (so popup closure doesn't cancel it) and inspect `appDataFolder`.
   */
  const handleConnect = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setError(null);
    showLoading();

    try {
      await extensionGDriveAuthProvider.setClientId(clientId);
      const authRes = await sendMessage('AUTH_GDRIVE_SIGN_IN', { clientId });
      if (!authRes.success) {
        setError(authRes.error ?? 'Не удалось подключить Google Диск.');
        return;
      }

      setConnectedEmail(authRes.email ?? 'google-user');
      const inspection = await createExtensionGDriveBackend().inspectRemoteVault();
      setStage(inspection.exists ? 'unlock' : 'create');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка подключения к Google Диску.');
    } finally {
      hideLoading();
    }
  };

  /**
   * Create a brand-new encrypted vault in Google Drive `appDataFolder`.
   */
  const handleCreate = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setError(null);

    if (password.length < MIN_ACCEPTED_PASSWORD_LENGTH) {
      setError(`Мастер-пароль должен быть не короче ${MIN_ACCEPTED_PASSWORD_LENGTH} символов.`);
      return;
    }
    if (password !== confirmPassword) {
      setError('Пароли не совпадают.');
      return;
    }

    showLoading();
    try {
      const session = await createExtensionGDriveBackend().createRemoteVault(connectedEmail || 'user@gmail.com', password);
      await persistExtensionGDriveSession(session, auth.setAuthTokens);
      navigate('/items', { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось создать сейф.');
    } finally {
      hideLoading();
    }
  };

  /**
   * Unlock the existing vault stored in Google Drive `appDataFolder`.
   */
  const handleUnlock = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setError(null);
    showLoading();

    try {
      const session = await createExtensionGDriveBackend().unlockRemoteVault(password);
      await persistExtensionGDriveSession(session, auth.setAuthTokens);
      navigate('/items', { replace: true });
    } catch (err) {
      if (err instanceof Error && extractErrorCode(err.message) === AppErrorCode.UNLOCK_KEY_REJECTED) {
        setError('Неверный мастер-пароль.');
      } else {
        setError(err instanceof Error ? err.message : 'Не удалось расшифровать сейф.');
      }
    } finally {
      hideLoading();
    }
  };

  return (
    <div className="flex flex-col items-center justify-center p-4">
      <div className="w-full max-w-md bg-white dark:bg-gray-800 rounded-2xl shadow-lg border border-gray-200 dark:border-gray-700 p-5 space-y-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-primary-600 to-violet-600 flex items-center justify-center text-white shadow">
            <Icon name="lock-closed" className="w-5 h-5" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-lg font-bold text-gray-900 dark:text-white leading-tight">
              {stage === 'connect' && 'Google Диск'}
              {stage === 'create' && 'Новый сейф'}
              {stage === 'unlock' && 'Сейф найден'}
            </h2>
            <p className="text-xs text-gray-500 dark:text-gray-400 truncate">
              {stage === 'connect' ? 'Локальное E2EE · appDataFolder' : connectedEmail}
            </p>
          </div>
          {!PopoutUtility.isPopup() && stage === 'connect' && (
            <button
              type="button"
              onClick={() => PopoutUtility.openInNewPopup()}
              title="Открыть в отдельном окне"
              className="text-xs text-primary-600 dark:text-primary-400 hover:underline whitespace-nowrap"
            >
              В окне
            </button>
          )}
        </div>

        {error && <AlertMessage type="error" message={error} />}

        {stage === 'connect' && (
          <form onSubmit={handleConnect} className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-gray-700 dark:text-gray-200 mb-1" htmlFor="ext-gdrive-client-id">
                Google OAuth Client ID
              </label>
              <input
                id="ext-gdrive-client-id"
                type="text"
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
                placeholder="1234567890-xxxx.apps.googleusercontent.com"
                required
                className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-xs focus:outline-none focus:ring-2 focus:ring-primary-500"
              />
            </div>

            {redirectUrl && (
              <div className="rounded-lg bg-gray-50 dark:bg-gray-900/60 border border-gray-200 dark:border-gray-700 p-2.5 space-y-1">
                <p className="text-[11px] font-medium text-gray-500 dark:text-gray-400">
                  Redirect URI для Google Cloud Console:
                </p>
                <div className="flex items-center gap-2">
                  <code className="flex-1 truncate text-[10px] font-mono text-gray-700 dark:text-gray-300">{redirectUrl}</code>
                  <button
                    type="button"
                    onClick={() => void copyRedirectUrl()}
                    className="text-[11px] font-medium text-primary-600 dark:text-primary-400 hover:underline whitespace-nowrap"
                  >
                    {copied ? 'Готово' : 'Копировать'}
                  </button>
                </div>
              </div>
            )}

            <Button type="submit">Войти через Google</Button>
          </form>
        )}

        {stage === 'create' && (
          <form onSubmit={handleCreate} className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-gray-700 dark:text-gray-200 mb-1" htmlFor="ext-gdrive-new-pw">
                Мастер-пароль
              </label>
              <input
                id="ext-gdrive-new-pw"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Минимум 8 символов"
                required
                className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
              />
              <PasswordStrengthIndicator password={password} />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 dark:text-gray-200 mb-1" htmlFor="ext-gdrive-confirm-pw">
                Повтори мастер-пароль
              </label>
              <input
                id="ext-gdrive-confirm-pw"
                type="password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Повтори пароль"
                required
                className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
              />
            </div>
            <Button type="submit">Создать сейф</Button>
          </form>
        )}

        {stage === 'unlock' && (
          <form onSubmit={handleUnlock} className="space-y-3">
            <p className="text-xs text-gray-600 dark:text-gray-300">
              Найден зашифрованный сейф в <code className="font-mono">appDataFolder</code>. Введи мастер-пароль для расшифровки.
            </p>
            <div>
              <label className="block text-xs font-medium text-gray-700 dark:text-gray-200 mb-1" htmlFor="ext-gdrive-unlock-pw">
                Мастер-пароль
              </label>
              <input
                id="ext-gdrive-unlock-pw"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                required
                autoFocus
                className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
              />
            </div>
            <Button type="submit">Расшифровать и войти</Button>
          </form>
        )}
      </div>
    </div>
  );
};

export default GDriveConnect;
