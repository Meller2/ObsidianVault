import React, { useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import HttpsRequiredWarning from '@/components/alerts/HttpsRequiredWarning';
import AuthPreferences from '@/components/auth/AuthPreferences';
import Icon from '@/components/shared/Icon';
import { useAuth } from '@/context/AuthContext';
import { usePageTitle } from '@/hooks/usePageTitle';

/**
 * Landing page emphasizing local E2EE + Google Drive sync, with self-hosted AliasVault kept as a secondary option.
 */
const Start: React.FC = () => {
  const navigate = useNavigate();
  const { isInitialized, isLoggedIn } = useAuth();
  usePageTitle('AliasVault — Личный сейф паролей');

  useEffect(() => {
    if (isInitialized && isLoggedIn) {
      navigate('/', { replace: true });
    }
  }, [isInitialized, isLoggedIn, navigate]);

  return (
    <div className="vault-hero-bg relative min-h-dvh flex flex-col items-center justify-center px-5 py-12">
      <div className="absolute top-4 right-4 z-10">
        <AuthPreferences />
      </div>

      <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
        <div className="lg:col-span-7 space-y-6">
          <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full text-xs font-semibold bg-primary-500/10 text-primary-700 dark:text-primary-300 border border-primary-500/20">
            <Icon name="shield-check" className="w-4 h-4" />
            Zero-Knowledge · Open Source
          </div>

          <h1 className="text-4xl sm:text-5xl font-extrabold tracking-tight text-slate-900 dark:text-white leading-[1.08]">
            Твои пароли.<br />
            <span className="bg-gradient-to-r from-primary-500 via-primary-400 to-violet-500 bg-clip-text text-transparent">
              Твой Google Диск.
            </span>
          </h1>

          <p className="text-base sm:text-lg text-slate-600 dark:text-slate-300 max-w-xl leading-relaxed">
            Частично локальный менеджер паролей на ядре AliasVault. Всё шифруется у тебя на устройстве через Argon2id и AES-256-GCM — в облако улетает только закрытый контейнер.
          </p>

          <div className="flex flex-wrap gap-2.5 pt-1">
            <span className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-medium vault-glass text-slate-700 dark:text-slate-200">
              <Icon name="lock-closed" className="w-4 h-4 text-primary-500" />
              Локальное шифрование E2EE
            </span>
            <span className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-medium vault-glass text-slate-700 dark:text-slate-200">
              <Icon name="cloud-upload" className="w-4 h-4 text-emerald-500" />
              Скрытая папка appDataFolder
            </span>
            <span className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-medium vault-glass text-slate-700 dark:text-slate-200">
              <Icon name="device-mobile" className="w-4 h-4 text-violet-500" />
              Web · Расширения · Android
            </span>
          </div>
        </div>

        <div className="lg:col-span-5">
          <div className="vault-glass rounded-3xl p-7 sm:p-8 shadow-2xl shadow-primary-900/15 dark:shadow-black/50 space-y-5">
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-primary-500 to-violet-600 flex items-center justify-center shadow-lg shadow-primary-600/30">
                <img src="/img/logo.svg" alt="AliasVault" className="w-8 h-8 brightness-0 invert" />
              </div>
              <div>
                <h2 className="text-xl font-bold text-slate-900 dark:text-white">AliasVault</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">Локально + Google Диск</p>
              </div>
            </div>

            <HttpsRequiredWarning />

            <Link
              to="/user/gdrive"
              className="w-full py-3.5 px-5 rounded-xl font-semibold text-white bg-gradient-to-r from-primary-600 to-violet-600 hover:from-primary-500 hover:to-violet-500 shadow-lg shadow-primary-600/25 transition-all flex items-center justify-center gap-2.5"
            >
              <Icon name="cloud-upload" className="w-5 h-5" />
              Подключить Google Диск
            </Link>

            <div className="pt-4 border-t border-slate-200/70 dark:border-white/10 space-y-2.5">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400 text-center">
                Или используй self-hosted сервер AliasVault
              </p>
              <div className="grid grid-cols-2 gap-2.5">
                <Link
                  to="/user/login"
                  className="py-2.5 px-3 rounded-xl text-sm font-medium text-center border border-slate-200 dark:border-white/15 text-slate-700 dark:text-slate-200 hover:bg-slate-100/80 dark:hover:bg-white/5 transition-colors"
                >
                  Войти
                </Link>
                <Link
                  to="/user/setup"
                  className="py-2.5 px-3 rounded-xl text-sm font-medium text-center border border-slate-200 dark:border-white/15 text-slate-700 dark:text-slate-200 hover:bg-slate-100/80 dark:hover:bg-white/5 transition-colors"
                >
                  Создать
                </Link>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default Start;
