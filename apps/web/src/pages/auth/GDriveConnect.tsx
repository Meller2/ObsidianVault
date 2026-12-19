import { AppErrorCode, extractErrorCode } from '@aliasvault/client/api/errors/AppErrorCodes';
import { MIN_ACCEPTED_PASSWORD_LENGTH } from '@aliasvault/client/utilities/PasswordStrength';
import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import AlertMessageError from '@/components/alerts/AlertMessageError';
import AuthPreferences from '@/components/auth/AuthPreferences';
import PasswordInputField from '@/components/auth/PasswordInputField';
import FormLabel from '@/components/shared/FormLabel';
import Icon from '@/components/shared/Icon';
import PasswordStrengthIndicator from '@/components/shared/PasswordStrengthIndicator';
import { useAuth } from '@/context/AuthContext';
import { useLoading } from '@/context/LoadingContext';
import { usePageTitle } from '@/hooks/usePageTitle';
import { createWebGDriveBackend, webGDriveAuthProvider } from '@/services/WebGDriveAuthProvider';
import { persistGDriveSession } from '@/services/WebGDriveSession';

type Stage = 'connect' | 'create' | 'unlock';

/**
 * Guided Google Drive `appDataFolder` onboarding and unlock flow:
 * 1. Configure OAuth Web Client ID (if missing) and sign in with Google.
 * 2. Automatically detect whether an encrypted vault already exists in `appDataFolder`.
 * 3. Create a brand-new E2EE vault or unlock the existing one with the master password.
 */
const GDriveConnect: React.FC = () => {
  const navigate = useNavigate();
  const auth = useAuth();
  const { showLoading, hideLoading } = useLoading();
  usePageTitle('Google Диск — AliasVault');

  const [stage, setStage] = useState<Stage>('connect');
  const [clientId, setClientId] = useState('');
  const [showClientIdForm, setShowClientIdForm] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [originCopied, setOriginCopied] = useState(false);
  const [connectedEmail, setConnectedEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    void webGDriveAuthProvider.getClientId().then((stored) => {
      setClientId(stored);
      if (!stored) {
        setShowClientIdForm(true);
      }
    });
  }, []);

  /**
   * Copy the current browser origin so the user can paste it into Google Cloud Console.
   */
  const copyOrigin = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(window.location.origin);
      setOriginCopied(true);
      setTimeout(() => setOriginCopied(false), 2000);
    } catch {
      setError('Не удалось скопировать адрес — выдели и скопируй вручную.');
    }
  };

  /**
   * Authenticate with Google OAuth 2.0 and check whether a vault already exists in `appDataFolder`.
   */
  const handleConnectGoogle = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setError('');
    showLoading('Подключаем Google Диск...');

    try {
      const tokenInfo = await webGDriveAuthProvider.signInInteractive(clientId);
      setConnectedEmail(tokenInfo.email ?? 'google-user');
      const backend = createWebGDriveBackend();
      const inspection = await backend.inspectRemoteVault();
      setStage(inspection.exists ? 'unlock' : 'create');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось подключить Google Диск.');
    } finally {
      hideLoading();
    }
  };

  /**
   * Initialize a brand-new end-to-end encrypted vault inside Google Drive `appDataFolder`.
   */
  const handleCreateVault = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setError('');

    if (password.length < MIN_ACCEPTED_PASSWORD_LENGTH) {
      setError(`Мастер-пароль должен быть не короче ${MIN_ACCEPTED_PASSWORD_LENGTH} символов.`);
      return;
    }
    if (password !== confirmPassword) {
      setError('Пароли не совпадают.');
      return;
    }

    showLoading('Шифруем и создаём сейф на Google Диске...');
    try {
      const backend = createWebGDriveBackend();
      const session = await backend.createRemoteVault(connectedEmail || 'user@gmail.com', password);
      await persistGDriveSession(session, auth.setAuthTokens);
      navigate('/sync', { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось создать сейф.');
    } finally {
      hideLoading();
    }
  };

  /**
   * Verify the master password and open the existing Google Drive vault.
   */
  const handleUnlockVault = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setError('');
    showLoading('Расшифровываем сейф...');

    try {
      const backend = createWebGDriveBackend();
      const session = await backend.unlockRemoteVault(password);
      await persistGDriveSession(session, auth.setAuthTokens);
      navigate('/sync', { replace: true });
    } catch (err) {
      if (err instanceof Error && extractErrorCode(err.message) === AppErrorCode.UNLOCK_KEY_REJECTED) {
        setError('Неверный мастер-пароль. Попробуй ещё раз.');
      } else {
        setError(err instanceof Error ? err.message : 'Не удалось расшифровать сейф.');
      }
    } finally {
      hideLoading();
    }
  };

  return (
    <div className="vault-hero-bg relative min-h-dvh flex flex-col items-center justify-center px-4 py-10">
      <div className="absolute top-4 right-4 z-10">
        <AuthPreferences />
      </div>

      <div className="w-full max-w-lg vault-glass rounded-3xl p-7 sm:p-9 shadow-2xl shadow-primary-900/15 dark:shadow-black/50">
        <div className="flex items-center justify-between mb-6">
          <Link to="/user/start" className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white transition-colors">
            <Icon name="arrow-left" className="w-4 h-4" />
            Назад
          </Link>
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
            E2EE · appDataFolder
          </span>
        </div>

        <div className="flex items-center gap-3 mb-2">
          <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-primary-500 to-violet-600 flex items-center justify-center shadow-lg shadow-primary-600/30">
            <Icon name="lock-closed" className="w-5 h-5 text-white" />
          </div>
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              {stage === 'connect' && 'Google Диск'}
              {stage === 'create' && 'Новый сейф'}
              {stage === 'unlock' && 'Сейф найден'}
            </h1>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              {stage === 'connect' && 'Синхронизация без собственного сервера'}
              {stage === 'create' && `Аккаунт: ${connectedEmail}`}
              {stage === 'unlock' && `Аккаунт: ${connectedEmail}`}
            </p>
          </div>
        </div>

        {error && (
          <div className="my-4">
            <AlertMessageError message={error} />
          </div>
        )}

        {stage === 'connect' && (
          <form onSubmit={handleConnectGoogle} className="mt-6 space-y-5">
            <div className="rounded-2xl bg-slate-50/90 dark:bg-white/5 border border-slate-200/80 dark:border-white/10 p-4 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              Сейф шифруется прямо на твоём устройстве (Argon2id + AES-256-GCM) и сохраняется в скрытой папке <code className="px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-white/10 text-xs font-mono">appDataFolder</code>. Google видит только шифротекст.
            </div>

            {showClientIdForm ? (
              <div className="space-y-2">
                <FormLabel htmlFor="gdriveClientId">Google OAuth Web Client ID</FormLabel>
                <input
                  id="gdriveClientId"
                  type="text"
                  value={clientId}
                  onChange={e => setClientId(e.target.value)}
                  placeholder="1234567890-xxxx.apps.googleusercontent.com"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-white dark:bg-slate-900/80 border border-slate-300 dark:border-white/15 text-slate-900 dark:text-white text-sm focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-primary-500 transition-all"
                  required
                />
              </div>
            ) : (
              <button type="button" onClick={() => setShowClientIdForm(true)} className="text-xs font-medium text-primary-600 dark:text-primary-400 hover:underline">
                Изменить OAuth Client ID
              </button>
            )}

            <button
              type="submit"
              disabled={!clientId.trim()}
              className="w-full py-3.5 px-5 rounded-xl font-semibold text-white bg-gradient-to-r from-primary-600 to-violet-600 hover:from-primary-500 hover:to-violet-500 shadow-lg shadow-primary-600/25 disabled:opacity-50 disabled:cursor-not-allowed transition-all flex items-center justify-center gap-2.5"
            >
              <Icon name="cloud-upload" className="w-5 h-5" />
              Войти через Google
            </button>

            <div className="pt-2 border-t border-slate-200/70 dark:border-white/10">
              <button type="button" onClick={() => setShowGuide(!showGuide)} className="w-full flex items-center justify-between text-xs font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 transition-colors">
                <span>Как получить OAuth Client ID за 2 минуты</span>
                <Icon name="chevron-down" className={`w-4 h-4 transition-transform ${showGuide ? 'rotate-180' : ''}`} />
              </button>

              {showGuide && (
                <ol className="mt-3 space-y-2.5 text-xs text-slate-600 dark:text-slate-300 list-decimal pl-4">
                  <li>Открой Google Cloud Console, создай проект и включи <strong>Google Drive API</strong>.</li>
                  <li>В <strong>OAuth consent screen</strong> выбери External и добавь свой Gmail в Test users.</li>
                  <li>Создай <strong>OAuth client ID → Web application</strong>.</li>
                  <li>
                    В поле <strong>Authorized JavaScript origins</strong> добавь этот адрес:
                    <div className="mt-1.5 flex items-center gap-2">
                      <code className="flex-1 truncate px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-black/40 border border-slate-200 dark:border-white/10 font-mono text-[11px]">
                        {window.location.origin}
                      </code>
                      <button type="button" onClick={() => void copyOrigin()} className="px-2.5 py-1.5 rounded-lg bg-primary-500/10 text-primary-700 dark:text-primary-300 font-medium hover:bg-primary-500/20 transition-colors">
                        {originCopied ? 'Готово' : 'Копировать'}
                      </button>
                    </div>
                  </li>
                </ol>
              )}
            </div>
          </form>
        )}

        {stage === 'create' && (
          <form onSubmit={handleCreateVault} className="mt-6 space-y-4">
            <div className="rounded-2xl bg-primary-500/10 border border-primary-500/20 p-3.5 text-xs text-primary-800 dark:text-primary-200">
              Запомни мастер-пароль! Из-за zero-knowledge шифрования восстановить его без тебя невозможно.
            </div>
            <div>
              <FormLabel htmlFor="newMasterPassword">Придумай мастер-пароль</FormLabel>
              <PasswordInputField id="newMasterPassword" value={password} onValueChange={setPassword} placeholder="Минимум 8 символов" />
              <PasswordStrengthIndicator password={password} />
            </div>
            <div>
              <FormLabel htmlFor="confirmMasterPassword">Повтори мастер-пароль</FormLabel>
              <PasswordInputField id="confirmMasterPassword" value={confirmPassword} onValueChange={setConfirmPassword} placeholder="Повтори пароль" />
            </div>
            <button type="submit" className="w-full py-3.5 px-5 rounded-xl font-semibold text-white bg-gradient-to-r from-primary-600 to-violet-600 hover:from-primary-500 hover:to-violet-500 shadow-lg shadow-primary-600/25 transition-all">
              Создать зашифрованный сейф
            </button>
          </form>
        )}

        {stage === 'unlock' && (
          <form onSubmit={handleUnlockVault} className="mt-6 space-y-4">
            <p className="text-sm text-slate-600 dark:text-slate-300">
              В твоей папке <code className="text-xs font-mono">appDataFolder</code> уже лежит сейф. Введи мастер-пароль, чтобы расшифровать его локально.
            </p>
            <div>
              <FormLabel htmlFor="unlockMasterPassword">Мастер-пароль</FormLabel>
              <PasswordInputField id="unlockMasterPassword" value={password} onValueChange={setPassword} placeholder="••••••••" />
            </div>
            <button type="submit" className="w-full py-3.5 px-5 rounded-xl font-semibold text-white bg-gradient-to-r from-primary-600 to-violet-600 hover:from-primary-500 hover:to-violet-500 shadow-lg shadow-primary-600/25 transition-all">
              Расшифровать и войти
            </button>
            <button type="button" onClick={() => {
              setStage('connect');
              setPassword('');
              setError('');
            }} className="w-full text-center text-xs font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 transition-colors">
              Выбрать другой Google аккаунт
            </button>
          </form>
        )}
      </div>
    </div>
  );
};

export default GDriveConnect;
