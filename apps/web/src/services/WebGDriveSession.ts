/**
 * Shared helpers for persisting a Google Drive vault session into web app storage.
 */

import { getPlatform } from '@aliasvault/client/platform';
import { GDRIVE_API_URL, type GDriveVaultSession } from '@aliasvault/client/storage/gdrive';

import { StorageKeys } from '@/utils/StorageKeys';
import { vaultStore } from '@/vault/VaultStore';

/** Sentinel auth token value used so `AuthContext` and `VaultSync` treat Google Drive sessions as logged in. */
export const GDRIVE_SESSION_TOKEN = 'gdrive-oauth';

/**
 * Persist the Google Drive key chain, derivation parameters, sentinel auth tokens, and session Account Key.
 */
export async function persistGDriveSession(
  session: GDriveVaultSession,
  setAuthTokens: (username: string, accessToken: string, refreshToken: string) => Promise<void>
): Promise<void> {
  await getPlatform().storage.setMany([
    { key: StorageKeys.API_URL, value: GDRIVE_API_URL },
    { key: StorageKeys.VAULT_PERSONAL_MANIFEST_ID, value: session.personalManifestId },
    { key: StorageKeys.UNLOCK_KEY_DERIVATION_PARAMS, value: session.derivationParams },
    { key: StorageKeys.ENCRYPTED_ACCOUNT_KEY, value: session.vaultKey.encryptedAccountKey },
    { key: StorageKeys.ENCRYPTED_VEK, value: session.vaultKey.encryptedVek },
    { key: StorageKeys.ACCOUNT_PUBLIC_KEY, value: session.vaultKey.accountPublicKey },
    { key: StorageKeys.ENCRYPTED_ACCOUNT_PRIVATE_KEY, value: session.vaultKey.encryptedAccountPrivateKey },
    { key: StorageKeys.SIGNING_PUBLIC_KEY, value: session.vaultKey.signingPublicKey },
    { key: StorageKeys.ENCRYPTED_SIGNING_PRIVATE_KEY, value: session.vaultKey.encryptedSigningPrivateKey },
  ]);
  await setAuthTokens(session.username, GDRIVE_SESSION_TOKEN, GDRIVE_SESSION_TOKEN);
  await vaultStore.storeAccountKey(session.accountKey);
}

/**
 * Persist only the cached key chain and derivation parameters (used after unlocking on an existing session).
 */
export async function cacheGDriveKeyChain(session: GDriveVaultSession): Promise<void> {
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
