/**
 * Shared helpers for persisting a Google Drive vault session into browser extension storage.
 */

import { getPlatform } from '@aliasvault/client/platform';
import { GDRIVE_API_URL, type GDriveVaultSession } from '@aliasvault/client/storage/gdrive';

import { StorageKeys } from '@/utils/constants/storageKeys';
import { sendMessage } from '@/utils/messaging/ExtensionMessaging';

/** Sentinel auth token value used so `AuthContext` and `VaultSync` treat Google Drive sessions as logged in. */
export const GDRIVE_SESSION_TOKEN = 'gdrive-oauth';

/**
 * Cache Google Drive key chain blobs and Argon2id derivation parameters in extension storage.
 */
export async function cacheExtensionGDriveKeyChain(session: GDriveVaultSession): Promise<void> {
  await getPlatform().storage.setMany([
    { key: StorageKeys.VAULT_PERSONAL_MANIFEST_ID, value: session.personalManifestId },
    { key: StorageKeys.UNLOCK_KEY_DERIVATION_PARAMS, value: session.derivationParams },
    { key: StorageKeys.ENCRYPTED_ACCOUNT_KEY, value: session.vaultKey.encryptedAccountKey },
    { key: StorageKeys.ENCRYPTED_VEK, value: session.vaultKey.encryptedVek },
    { key: StorageKeys.ACCOUNT_PUBLIC_KEY, value: session.vaultKey.accountPublicKey },
    { key: StorageKeys.ENCRYPTED_ACCOUNT_PRIVATE_KEY, value: session.vaultKey.encryptedAccountPrivateKey },
    { key: StorageKeys.SIGNING_PUBLIC_KEY, value: session.vaultKey.signingPublicKey },
    { key: StorageKeys.ENCRYPTED_SIGNING_PRIVATE_KEY, value: session.vaultKey.encryptedSigningPrivateKey },
  ]);
}

/**
 * Persist a full Google Drive session from the popup UI, store the Account Key in the background, and pull the vault.
 */
export async function persistExtensionGDriveSession(
  session: GDriveVaultSession,
  setAuthTokens: (username: string, accessToken: string, refreshToken: string) => Promise<void>
): Promise<void> {
  await getPlatform().storage.set(StorageKeys.API_URL, GDRIVE_API_URL);
  await cacheExtensionGDriveKeyChain(session);
  await setAuthTokens(session.username, GDRIVE_SESSION_TOKEN, GDRIVE_SESSION_TOKEN);

  const stored = await sendMessage('AUTH_STORE_ACCOUNT_KEY', session.accountKey);
  if (!stored.success) {
    throw new Error(stored.error ?? 'Не удалось сохранить ключ сессии.');
  }

  const syncResult = await sendMessage('VAULT_FULL_SYNC', { forcePull: true });
  if (!syncResult.success) {
    throw new Error(syncResult.error ?? 'Не удалось загрузить сейф с Google Диска.');
  }
}
