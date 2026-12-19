/**
 * Mobile Google Drive `appDataFolder` OAuth 2.0 (Authorization Code + PKCE) and vault lifecycle helpers.
 */

import { AppErrorCode, formatErrorWithCode } from '@aliasvault/client/api/errors/AppErrorCodes';
import { DEFAULT_ENCRYPTION, SrpAuthService } from '@aliasvault/client/auth/SrpAuthService';
import { createAccountKeyHierarchy, openKeyChainWithUnlockKey, reencryptAccountKey } from '@aliasvault/client/rust/RustCore';
import {
  GDRIVE_API_URL,
  GDRIVE_SCHEMA_VERSION,
  GDRIVE_SCOPES,
  type GDriveAccountRecord,
  type GDriveVaultKeyRecord,
} from '@aliasvault/client/storage/gdrive';
import * as WebBrowser from 'expo-web-browser';

import NativeVaultManager from '@/specs/NativeVaultManager';

import type { AuthMethod } from '@/context/AppContext';
import type { WebApiService } from '@/utils/WebApiService';
import type { UnlockKeyDerivationParams } from '@aliasvault/models/metadata';

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const USERINFO_URL = 'https://www.googleapis.com/oauth2/v3/userinfo';

/** Sentinel auth token so Android session checks treat Google Drive vaults as authenticated. */
export const MOBILE_GDRIVE_SESSION_TOKEN = 'gdrive-oauth';

/**
 * OAuth token result returned by {@link signInMobileGoogleDrive}.
 */
export type MobileGDriveAuthResult = {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
  email: string;
};

/**
 * Vault inspection result returned by {@link inspectMobileGDriveVault}.
 */
export type MobileGDriveInspection =
  | { exists: false }
  | { exists: true; account: GDriveAccountRecord };

/**
 * Opened Google Drive vault session passed to {@link completeMobileGDriveLogin}.
 */
export type MobileGDriveSession = {
  username: string;
  personalManifestId: string;
  derivationParams: UnlockKeyDerivationParams;
  unlockKey: string;
  accountKey: string;
  vaultKey: GDriveVaultKeyRecord;
};

/**
 * Return the Android OAuth custom-scheme redirect URI registered in `AndroidManifest.xml`.
 */
export function getAndroidRedirectUri(_clientId?: string): string {
  return 'com.obsidianvault.app:/oauth2redirect';
}

/**
 * Generate a URL-safe random string using React Native's CSPRNG polyfill.
 */
function randomUrlSafe(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Derive an RFC 7636 PKCE `S256` challenge when SubtleCrypto is available, falling back to `plain` otherwise.
 */
async function createPkceChallenge(verifier: string): Promise<{ method: 'S256' | 'plain'; challenge: string }> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle) {
    const digest = await subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    const bytes = new Uint8Array(digest);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return {
      method: 'S256',
      challenge: btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
    };
  }
  return { method: 'plain', challenge: verifier };
}

/**
 * Generate a UUID v4 using CSPRNG.
 */
function randomUuid(): string {
  if (typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Check if the mobile app is currently configured to use Google Drive `appDataFolder`.
 */
export async function isMobileGDriveMode(): Promise<boolean> {
  return (await NativeVaultManager.getApiUrl()) === GDRIVE_API_URL;
}

/**
 * Launch Google OAuth 2.0 Authorization Code + PKCE flow and store tokens inside native Kotlin preferences.
 */
export async function signInMobileGoogleDrive(clientId: string, webApi: WebApiService): Promise<MobileGDriveAuthResult> {
  const trimmedClientId = clientId.trim();
  if (!trimmedClientId) {
    throw new Error('Укажи Google OAuth Android Client ID.');
  }

  const redirectUri = getAndroidRedirectUri(trimmedClientId);
  const state = randomUrlSafe(16);
  const verifier = randomUrlSafe(48);
  const pkce = await createPkceChallenge(verifier);

  const authParams = new URLSearchParams({
    client_id: trimmedClientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: GDRIVE_SCOPES.join(' '),
    state,
    code_challenge: pkce.challenge,
    code_challenge_method: pkce.method,
    access_type: 'offline',
    prompt: 'select_account consent',
  });

  const result = await WebBrowser.openAuthSessionAsync(`${GOOGLE_AUTH_URL}?${authParams.toString()}`, redirectUri);
  if (result.type !== 'success' || !result.url) {
    throw new Error('Авторизация Google отменена.');
  }

  const parsed = new URL(result.url);
  const error = parsed.searchParams.get('error');
  if (error) {
    throw new Error(parsed.searchParams.get('error_description') ?? error);
  }
  if (parsed.searchParams.get('state') !== state) {
    throw new Error('Ошибка проверки OAuth state.');
  }
  const code = parsed.searchParams.get('code');
  if (!code) {
    throw new Error('Google не вернул код авторизации.');
  }

  const tokenRes = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: trimmedClientId,
      redirect_uri: redirectUri,
      code,
      code_verifier: verifier,
    }).toString(),
  });
  const tokenJson = (await tokenRes.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error_description?: string;
    error?: string;
  };
  if (!tokenRes.ok || !tokenJson.access_token) {
    throw new Error(tokenJson.error_description ?? tokenJson.error ?? 'Не удалось получить токен Google.');
  }

  const expiresAt = Date.now() + Math.max(60, tokenJson.expires_in ?? 3600) * 1000;
  let email = 'google-user';
  try {
    const userRes = await fetch(USERINFO_URL, {
      headers: { Authorization: `Bearer ${tokenJson.access_token}` },
    });
    if (userRes.ok) {
      const userJson = (await userRes.json()) as { email?: string };
      if (userJson.email) {
        email = userJson.email.trim().toLowerCase();
      }
    }
  } catch {
    // Fallback email label when userinfo cannot be fetched.
  }

  await NativeVaultManager.setApiUrl(GDRIVE_API_URL);
  await webApi.post(
    'gdrive/oauth-config',
    {
      clientId: trimmedClientId,
      accessToken: tokenJson.access_token,
      refreshToken: tokenJson.refresh_token ?? '',
      expiresAt,
      email,
    },
    true
  );

  return {
    accessToken: tokenJson.access_token,
    refreshToken: tokenJson.refresh_token,
    expiresAt,
    email,
  };
}

/**
 * Inspect whether `av_account.json` already exists in Google Drive `appDataFolder`.
 */
export async function inspectMobileGDriveVault(webApi: WebApiService): Promise<MobileGDriveInspection> {
  const response = await webApi.rawFetch('gdrive/account', { method: 'GET' });
  if (response.status === 404) {
    return { exists: false };
  }
  if (!response.ok) {
    throw new Error(`Ошибка проверки Google Диска: HTTP ${response.status}`);
  }
  return { exists: true, account: (await response.json()) as GDriveAccountRecord };
}

/**
 * Create a brand-new end-to-end encrypted vault record on Google Drive `appDataFolder`.
 */
export async function createMobileGDriveVault(
  webApi: WebApiService,
  email: string,
  masterPassword: string
): Promise<MobileGDriveSession> {
  const username = SrpAuthService.normalizeUsername(email);
  const salt = await SrpAuthService.generateSalt();
  const encryptionType = DEFAULT_ENCRYPTION.type;
  const encryptionSettings = DEFAULT_ENCRYPTION.settings;
  const unlockKey = await NativeVaultManager.deriveKeyFromPassword(masterPassword, salt, encryptionType, encryptionSettings);
  const hierarchy = await createAccountKeyHierarchy(unlockKey);
  const personalManifestId = randomUuid();
  const now = new Date().toISOString();

  const vaultKey: GDriveVaultKeyRecord = {
    type: 'password',
    algorithm: 'aes256-gcm',
    keyVersion: 1,
    encryptedAccountKey: hierarchy.accountKeys.encryptedAccountKey,
    encryptedVek: hierarchy.accountKeys.encryptedVek,
    accountPublicKey: hierarchy.accountKeys.accountPublicKey,
    encryptedAccountPrivateKey: hierarchy.accountKeys.encryptedAccountPrivateKey,
    signingPublicKey: hierarchy.accountKeys.signingPublicKey,
    encryptedSigningPrivateKey: hierarchy.accountKeys.encryptedSigningPrivateKey,
  };

  const account: GDriveAccountRecord = {
    schemaVersion: GDRIVE_SCHEMA_VERSION,
    personalManifestId,
    username,
    salt,
    encryptionType,
    encryptionSettings,
    vaultKey,
    createdAt: now,
    updatedAt: now,
  };

  const res = await webApi.rawFetch('gdrive/account', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(account),
  });
  if (!res.ok) {
    throw new Error(`Не удалось создать сейф на Google Диске (HTTP ${res.status}).`);
  }

  return {
    username,
    personalManifestId,
    derivationParams: { salt, encryptionType, encryptionSettings },
    unlockKey,
    accountKey: hierarchy.accountKey,
    vaultKey,
  };
}

/**
 * Verify the master password and open an existing vault record from Google Drive `appDataFolder`.
 */
export async function unlockMobileGDriveVault(webApi: WebApiService, masterPassword: string): Promise<MobileGDriveSession> {
  const inspection = await inspectMobileGDriveVault(webApi);
  if (!inspection.exists) {
    throw new Error('Сейф не найден в Google Диске.');
  }
  const { account } = inspection;
  const unlockKey = await NativeVaultManager.deriveKeyFromPassword(
    masterPassword,
    account.salt,
    account.encryptionType,
    account.encryptionSettings
  );
  const opened = await openKeyChainWithUnlockKey(
    unlockKey,
    account.vaultKey.encryptedAccountKey,
    account.vaultKey.encryptedVek,
    account.vaultKey.encryptedAccountPrivateKey
  );
  if (opened.status === 'unlockKeyRejected') {
    throw new Error(formatErrorWithCode('Invalid master password', AppErrorCode.UNLOCK_KEY_REJECTED));
  }
  if (opened.status !== 'opened') {
    throw new Error('Не удалось расшифровать связку ключей.');
  }

  return {
    username: account.username,
    personalManifestId: account.personalManifestId,
    derivationParams: {
      salt: account.salt,
      encryptionType: account.encryptionType,
      encryptionSettings: account.encryptionSettings,
    },
    unlockKey,
    accountKey: opened.accountKey,
    vaultKey: account.vaultKey,
  };
}

/**
 * Re-wrap the Account Key in `av_account.json` under a new master password on Google Drive.
 */
export async function changeMobileGDrivePassword(
  webApi: WebApiService,
  currentPassword: string,
  newPassword: string
): Promise<UnlockKeyDerivationParams> {
  const inspection = await inspectMobileGDriveVault(webApi);
  if (!inspection.exists) {
    throw new Error('Сейф не найден в Google Диске.');
  }
  const { account } = inspection;
  const oldUnlockKey = await NativeVaultManager.deriveKeyFromPassword(
    currentPassword,
    account.salt,
    account.encryptionType,
    account.encryptionSettings
  );
  const newSalt = await SrpAuthService.generateSalt();
  const newEncryptionType = DEFAULT_ENCRYPTION.type;
  const newEncryptionSettings = DEFAULT_ENCRYPTION.settings;
  const newUnlockKey = await NativeVaultManager.deriveKeyFromPassword(
    newPassword,
    newSalt,
    newEncryptionType,
    newEncryptionSettings
  );

  const reencrypted = await reencryptAccountKey(account.vaultKey.encryptedAccountKey, oldUnlockKey, newUnlockKey);
  if (!reencrypted) {
    throw new Error(formatErrorWithCode('Invalid current password', AppErrorCode.UNLOCK_KEY_REJECTED));
  }

  const updated: GDriveAccountRecord = {
    ...account,
    salt: newSalt,
    encryptionType: newEncryptionType,
    encryptionSettings: newEncryptionSettings,
    vaultKey: {
      ...account.vaultKey,
      encryptedAccountKey: reencrypted.newEncryptedAccountKey,
      keyVersion: account.vaultKey.keyVersion + 1,
    },
    updatedAt: new Date().toISOString(),
  };

  const res = await webApi.rawFetch('gdrive/account', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(updated),
  });
  if (!res.ok) {
    throw new Error('Не удалось обновить мастер-пароль на Google Диске.');
  }
  return { salt: newSalt, encryptionType: newEncryptionType, encryptionSettings: newEncryptionSettings };
}

/**
 * Complete native Android login bootstrap after creating or unlocking a Google Drive vault.
 */
export async function completeMobileGDriveLogin(
  session: MobileGDriveSession,
  setAuthTokens: (username: string, accessToken: string, refreshToken: string) => Promise<void>,
  storeDerivationParams: (params: UnlockKeyDerivationParams) => Promise<void>,
  setAuthMethods: (methods: AuthMethod[]) => Promise<void>
): Promise<void> {
  await NativeVaultManager.setApiUrl(GDRIVE_API_URL);
  await setAuthTokens(session.username, MOBILE_GDRIVE_SESSION_TOKEN, MOBILE_GDRIVE_SESSION_TOKEN);
  await storeDerivationParams(session.derivationParams);
  await setAuthMethods(['password']);
  await NativeVaultManager.resolveVaultKey(session.unlockKey);
  const syncResult = await NativeVaultManager.syncVaultWithServer();
  if (!syncResult.success) {
    throw new Error(syncResult.errorMessage ?? syncResult.error ?? 'Ошибка первичной синхронизации с Google Диском.');
  }
}
