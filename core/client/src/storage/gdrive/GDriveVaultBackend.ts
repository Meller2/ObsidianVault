/**
 * Serverless AliasVault v2 virtual backend backed by Google Drive `appDataFolder`.
 *
 * Implements the exact JSON and binary-frame wire contracts expected by the Rust `VaultSyncEngine`, so every client
 * keeps full end-to-end encryption, conflict-free 3-way merging, and offline support without running a self-hosted server.
 */

import { AppErrorCode, formatErrorWithCode } from '../../api/errors/AppErrorCodes';
import { DEFAULT_ENCRYPTION, SrpAuthService } from '../../auth/SrpAuthService';
import { createAccountKeyHierarchy, openKeyChainWithUnlockKey, reencryptAccountKey } from '../../rust/RustCore';

import { decodeBinaryFrame, encodeBinaryFrame, extractFrameSlice, type FramePartLocation } from './BinaryFrame';
import {
  ACCOUNT_FILE,
  attachmentBlobFileName,
  bucketBlobFileName,
  bucketStateKey,
  GDRIVE_FILE_PREFIX,
  GDRIVE_SCHEMA_VERSION,
  GDRIVE_VIRTUAL_SERVER_VERSION,
  manifestBlobFileName,
  VAULT_STATE_FILE,
  type GDriveAccountRecord,
  type GDriveAttachmentHeader,
  type GDriveBlobReference,
  type GDriveBucketMeta,
  type GDriveManifestMeta,
  type GDriveVaultKeyRecord,
  type GDriveVaultState,
} from './GDriveSchema';

import type { IGDriveFileStore } from './GDriveHttpClient';
import type { EngineHttpResponse } from '../../api/WebApiService';
import type { AccountKeyHierarchy, KeyChainOpenResult, ReencryptedAccountKey } from '../../rust/RustCoreTypes';
import type { UnlockKeyDerivationParams } from '@aliasvault/models/metadata';

const textEncoder: TextEncoder = new TextEncoder();
const textDecoder: TextDecoder = new TextDecoder('utf-8');

/**
 * Summary returned by {@link GDriveVaultBackend.inspectRemoteVault}.
 */
export type GDriveVaultInspection =
  | { exists: false }
  | {
    exists: true;
    username: string;
    personalManifestId: string;
    derivationParams: UnlockKeyDerivationParams;
  };

/**
 * Session material returned when creating or unlocking a Google Drive vault.
 */
export type GDriveVaultSession = {
  /** Normalized account username. */
  username: string;
  /** UUID of the personal manifest. */
  personalManifestId: string;
  /** Argon2id derivation parameters for offline unlock. */
  derivationParams: UnlockKeyDerivationParams;
  /** Opened Account Key (base64, session-only). */
  accountKey: string;
  /** Encrypted account key hierarchy to cache locally. */
  vaultKey: GDriveVaultKeyRecord;
};

/**
 * Result of changing the master password on Google Drive.
 */
export type GDrivePasswordChangeResult = {
  /** Newly wrapped Account Key (base64). */
  newEncryptedAccountKey: string;
  /** Updated Argon2id derivation parameters. */
  derivationParams: UnlockKeyDerivationParams;
  /** Unchanged Account Key (base64). */
  accountKey: string;
};

/** Wire shape of one manifest entry inside `POST v2/vault`. */
type IncomingManifestWrite = FramePartLocation & {
  manifestId: string;
  manifestCiphertextHash: string;
  currentRevision: number;
  credentialsCount?: number;
  blobReferences?: Array<{ hash: string; category: string }>;
};

/** Wire shape of one bucket entry inside `POST v2/vault`. */
type IncomingBucketWrite = FramePartLocation & {
  manifestId: string;
  category: string;
  ciphertextHash: string;
  currentRevision: number;
};

/** Wire shape of the `POST v2/vault` binary frame header. */
type IncomingVaultWriteHeader = {
  username: string;
  manifests?: IncomingManifestWrite[];
  buckets?: IncomingBucketWrite[];
};

/** Wire shape of one blob inside `POST v2/vault/blobs`. */
type IncomingBlobUpload = FramePartLocation & {
  hash: string;
  category: string;
  encryptedBlobKey: string;
};

/** Wire shape of the `POST v2/vault/blobs` binary frame header. */
type IncomingBlobUploadHeader = {
  manifestId: string;
  blobs?: IncomingBlobUpload[];
  overwrite?: boolean;
};

/** Wire shape of `POST v2/vault/blobs/missing` and `POST v2/vault/blobs/download`. */
type IncomingBlobHashesRequest = {
  manifestId: string;
  hashes?: string[];
};

/**
 * Normalize an AliasVault endpoint path by removing leading slashes, version prefixes, and query strings.
 * @param rawPath - Raw endpoint passed by `WebApiService` or the Rust sync engine
 * @returns Lowercased normalized route path
 */
function normalizeEndpointPath(rawPath: string): string {
  const withoutQuery: string = rawPath.split('?')[0];
  return withoutQuery.replace(/^\/+|\/+$/g, '').replace(/^v\d+\//i, '').toLowerCase();
}

/**
 * Build a JSON {@link EngineHttpResponse}.
 * @param status - HTTP status code
 * @param payload - JSON-serializable body
 * @returns Engine response object
 */
function jsonResponse(status: number, payload: unknown): EngineHttpResponse {
  return { status, body: JSON.stringify(payload) };
}

/**
 * Decode an incoming request body as raw bytes.
 * @param body - Request body from `WebApiService`
 * @returns Raw byte view
 */
function toBytes(body: string | Uint8Array | undefined): Uint8Array {
  if (body instanceof Uint8Array) {
    return body;
  }
  if (typeof body === 'string') {
    return textEncoder.encode(body);
  }
  return new Uint8Array(0);
}

/**
 * Decode an incoming request body as JSON.
 * @param body - Request body from `WebApiService`
 * @returns Parsed JSON payload
 */
function parseJsonBody<T>(body: string | Uint8Array | undefined): T {
  if (typeof body === 'string') {
    return JSON.parse(body) as T;
  }
  if (body instanceof Uint8Array) {
    return JSON.parse(textDecoder.decode(body)) as T;
  }
  return {} as T;
}

/**
 * Build an empty `av_vault_state.json` containing a single contentless personal manifest.
 * @param personalManifestId - UUID of the personal manifest
 * @param revision - Initial revision (0 for a fresh vault, incremented after a reset)
 * @returns Initial vault state index
 */
function createEmptyVaultState(personalManifestId: string, revision: number): GDriveVaultState {
  return {
    schemaVersion: GDRIVE_SCHEMA_VERSION,
    personalManifestId,
    manifests: {
      [personalManifestId]: {
        manifestId: personalManifestId,
        revision,
        ciphertextHash: null,
        blobFileName: null,
        blobReferences: [],
        canAdminister: true,
        keyType: 'account-key',
        keyVersion: 1,
      },
    },
    buckets: {},
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Serverless virtual backend translating AliasVault v2 API calls into Google Drive `appDataFolder` operations.
 */
export class GDriveVaultBackend {
  /**
   * Create a virtual vault backend over a Google Drive file store.
   * @param store - File store implementation (`GDriveHttpClient` or `InMemoryGDriveStore`)
   */
  public constructor(private readonly store: IGDriveFileStore) {}

  /**
   * Inspect whether an AliasVault account record already exists in Google Drive `appDataFolder`.
   * @returns Inspection summary with derivation parameters when present
   */
  public async inspectRemoteVault(): Promise<GDriveVaultInspection> {
    const account: GDriveAccountRecord | null = await this.store.downloadJson<GDriveAccountRecord>(ACCOUNT_FILE);
    if (!account) {
      return { exists: false };
    }

    return {
      exists: true,
      username: account.username,
      personalManifestId: account.personalManifestId,
      derivationParams: {
        salt: account.salt,
        encryptionType: account.encryptionType,
        encryptionSettings: account.encryptionSettings,
      },
    };
  }

  /**
   * Create a brand-new end-to-end encrypted vault in Google Drive `appDataFolder`.
   * @param email - User email (normalized and stored as the vault username)
   * @param masterPassword - Master password used to derive the KEK via Argon2id
   * @returns Initialized session material including the Account Key
   */
  public async createRemoteVault(email: string, masterPassword: string): Promise<GDriveVaultSession> {
    const username: string = SrpAuthService.normalizeUsername(email);
    const salt: string = await SrpAuthService.generateSalt();
    const encryptionType: string = DEFAULT_ENCRYPTION.type;
    const encryptionSettings: string = DEFAULT_ENCRYPTION.settings;
    const unlockKey: string = await SrpAuthService.deriveUnlockKey(masterPassword, salt, encryptionSettings);
    const hierarchy: AccountKeyHierarchy = await createAccountKeyHierarchy(unlockKey);
    const personalManifestId: string = crypto.randomUUID();
    const now: string = new Date().toISOString();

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

    const initialState: GDriveVaultState = createEmptyVaultState(personalManifestId, 0);
    await this.store.uploadJson(ACCOUNT_FILE, account);
    await this.store.uploadJson(VAULT_STATE_FILE, initialState);

    return {
      username,
      personalManifestId,
      derivationParams: { salt, encryptionType, encryptionSettings },
      accountKey: hierarchy.accountKey,
      vaultKey,
    };
  }

  /**
   * Unlock an existing Google Drive vault by verifying the master password against `av_account.json`.
   * @param masterPassword - Master password entered by the user
   * @returns Opened session material including the Account Key
   * @throws Error with {@link AppErrorCode.UNLOCK_KEY_REJECTED} when the password is wrong
   */
  public async unlockRemoteVault(masterPassword: string): Promise<GDriveVaultSession> {
    const account: GDriveAccountRecord = await this.requireAccount();
    const unlockKey: string = await SrpAuthService.deriveUnlockKey(masterPassword, account.salt, account.encryptionSettings);
    const opened: KeyChainOpenResult = await openKeyChainWithUnlockKey(
      unlockKey,
      account.vaultKey.encryptedAccountKey,
      account.vaultKey.encryptedVek,
      account.vaultKey.encryptedAccountPrivateKey
    );

    if (opened.status === 'unlockKeyRejected') {
      throw new Error(formatErrorWithCode('Invalid master password', AppErrorCode.UNLOCK_KEY_REJECTED));
    }
    if (opened.status !== 'opened') {
      throw new Error(formatErrorWithCode('Could not open account key chain from Google Drive', AppErrorCode.VAULT_DECRYPT_FAILED));
    }

    return {
      username: account.username,
      personalManifestId: account.personalManifestId,
      derivationParams: {
        salt: account.salt,
        encryptionType: account.encryptionType,
        encryptionSettings: account.encryptionSettings,
      },
      accountKey: opened.accountKey,
      vaultKey: account.vaultKey,
    };
  }

  /**
   * Re-wrap the Account Key in `av_account.json` under a new master password without re-encrypting vault items.
   * @param currentPassword - Current master password
   * @param newPassword - New master password
   * @returns Updated wrapped Account Key and Argon2id parameters
   * @throws Error with {@link AppErrorCode.UNLOCK_KEY_REJECTED} when the current password is wrong
   */
  public async changeMasterPassword(currentPassword: string, newPassword: string): Promise<GDrivePasswordChangeResult> {
    const account: GDriveAccountRecord = await this.requireAccount();
    const oldUnlockKey: string = await SrpAuthService.deriveUnlockKey(currentPassword, account.salt, account.encryptionSettings);
    const newSalt: string = await SrpAuthService.generateSalt();
    const newEncryptionType: string = DEFAULT_ENCRYPTION.type;
    const newEncryptionSettings: string = DEFAULT_ENCRYPTION.settings;
    const newUnlockKey: string = await SrpAuthService.deriveUnlockKey(newPassword, newSalt, newEncryptionSettings);

    const reencrypted: ReencryptedAccountKey | null = await reencryptAccountKey(
      account.vaultKey.encryptedAccountKey,
      oldUnlockKey,
      newUnlockKey
    );
    if (!reencrypted) {
      throw new Error(formatErrorWithCode('Invalid current master password', AppErrorCode.UNLOCK_KEY_REJECTED));
    }

    const updatedAccount: GDriveAccountRecord = {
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

    await this.store.uploadJson(ACCOUNT_FILE, updatedAccount);

    return {
      newEncryptedAccountKey: reencrypted.newEncryptedAccountKey,
      derivationParams: {
        salt: newSalt,
        encryptionType: newEncryptionType,
        encryptionSettings: newEncryptionSettings,
      },
      accountKey: reencrypted.accountKey,
    };
  }

  /**
   * Delete all vault content blobs and reset `av_vault_state.json` while keeping the account key hierarchy intact.
   */
  public async resetRemoteVault(): Promise<void> {
    const account: GDriveAccountRecord = await this.requireAccount();
    const existingState: GDriveVaultState | null = await this.store.downloadJson<GDriveVaultState>(VAULT_STATE_FILE);
    const currentRevision: number = existingState?.manifests[account.personalManifestId]?.revision ?? 0;

    const files: Array<{ id: string; name: string }> = await this.store.listFiles(GDRIVE_FILE_PREFIX);
    const toDelete: string[] = files
      .map((file: { id: string; name: string }): string => file.name)
      .filter((name: string): boolean => name.startsWith('av_manifest_') || name.startsWith('av_bucket_') || name.startsWith('av_blob_'));

    await Promise.all(toDelete.map((name: string): Promise<void> => this.store.deleteFile(name)));
    await this.store.uploadJson(VAULT_STATE_FILE, createEmptyVaultState(account.personalManifestId, currentRevision + 1));
  }

  /**
   * Delete every AliasVault file from Google Drive `appDataFolder`.
   */
  public async deleteRemoteVault(): Promise<void> {
    const files: Array<{ id: string; name: string }> = await this.store.listFiles(GDRIVE_FILE_PREFIX);
    await Promise.all(files.map((file: { id: string; name: string }): Promise<void> => this.store.deleteFile(file.name)));
    this.store.clearCache();
  }

  /**
   * Route an AliasVault v2 API call against the Google Drive `appDataFolder` store.
   * @param method - HTTP method (`GET`, `POST`, etc.)
   * @param path - Relative endpoint path (with or without `v1/` / `v2/` prefix)
   * @param body - Optional JSON string or raw binary frame payload
   * @param _binaryResponse - Reserved hint from `WebApiService`
   * @returns Response compatible with both `WebApiService` and the Rust `VaultSyncEngine`
   */
  public async handleRequest(
    method: string,
    path: string,
    body?: string | Uint8Array,
    _binaryResponse: boolean = false
  ): Promise<EngineHttpResponse> {
    const verb: string = method.toUpperCase();
    const route: string = normalizeEndpointPath(path);

    if (verb === 'GET' && route === 'status') {
      return this.handleGetStatus();
    }
    if (verb === 'GET' && route === 'vault') {
      return this.handleGetVault();
    }
    if (verb === 'POST' && route === 'vault') {
      return this.handlePostVault(toBytes(body));
    }
    if (verb === 'POST' && route === 'vault/blobs') {
      return this.handleUploadBlobs(toBytes(body));
    }
    if (verb === 'POST' && route === 'vault/blobs/missing') {
      return this.handleMissingBlobs(parseJsonBody<IncomingBlobHashesRequest>(body));
    }
    if (verb === 'POST' && route === 'vault/blobs/download') {
      return this.handleDownloadBlobs(parseJsonBody<IncomingBlobHashesRequest>(body));
    }
    if (verb === 'GET' && (route === 'vaultkey/password' || route === 'unlockmethod/password')) {
      return this.handleGetVaultKeyPassword();
    }
    if (verb === 'GET' && route === 'public/status') {
      return jsonResponse(200, {
        publicRegistrationEnabled: true,
        version: GDRIVE_VIRTUAL_SERVER_VERSION,
      });
    }
    if (verb === 'POST' && (route === 'auth/revoke' || route === 'auth/revoke-token')) {
      return jsonResponse(200, {});
    }
    if (verb === 'GET' && route === 'security/authlogs') {
      return jsonResponse(200, { authLogs: [] });
    }
    if (verb === 'GET' && route === 'security/sessions') {
      return jsonResponse(200, { sessions: [] });
    }
    if (verb === 'POST' && route === 'vault/reset') {
      await this.resetRemoteVault();
      return jsonResponse(200, {});
    }

    return jsonResponse(404, { code: 'NOT_FOUND', statusCode: 404 });
  }

  /**
   * Handle `GET v2/status`.
   * @returns Status JSON with manifest and bucket revisions
   */
  private async handleGetStatus(): Promise<EngineHttpResponse> {
    const account: GDriveAccountRecord | null = await this.store.downloadJson<GDriveAccountRecord>(ACCOUNT_FILE);
    if (!account) {
      return jsonResponse(404, { code: 'ACCOUNT_NOT_FOUND', statusCode: 404 });
    }
    const state: GDriveVaultState = await this.loadOrInitState(account.personalManifestId);

    const manifestRevisions: Array<{ manifestId: string; revision: number; keyVersion: number }> = Object.values(state.manifests).map(
      (manifest: GDriveManifestMeta): { manifestId: string; revision: number; keyVersion: number } => ({
        manifestId: manifest.manifestId,
        revision: manifest.revision,
        keyVersion: manifest.keyVersion,
      })
    );
    const bucketRevisions: Array<{ manifestId: string; category: string; revision: number }> = Object.values(state.buckets).map(
      (bucket: GDriveBucketMeta): { manifestId: string; category: string; revision: number } => ({
        manifestId: bucket.manifestId,
        category: bucket.category,
        revision: bucket.revision,
      })
    );

    return jsonResponse(200, {
      clientVersionSupported: true,
      serverVersion: GDRIVE_VIRTUAL_SERVER_VERSION,
      personalManifestId: account.personalManifestId,
      srpSalt: account.salt,
      manifestRevisions,
      bucketRevisions,
      capabilities: {},
      emailDomains: {
        privateEmailDomainList: [],
        hiddenPrivateEmailDomainList: [],
        publicEmailDomainList: [],
      },
    });
  }

  /**
   * Handle `GET v2/vault`, returning a binary frame containing all manifests followed by all buckets.
   * @returns Binary frame response
   */
  private async handleGetVault(): Promise<EngineHttpResponse> {
    const account: GDriveAccountRecord | null = await this.store.downloadJson<GDriveAccountRecord>(ACCOUNT_FILE);
    if (!account) {
      return jsonResponse(404, { code: 'ACCOUNT_NOT_FOUND', statusCode: 404 });
    }
    const state: GDriveVaultState = await this.loadOrInitState(account.personalManifestId);

    const manifestList: GDriveManifestMeta[] = Object.values(state.manifests);
    const bucketList: GDriveBucketMeta[] = Object.values(state.buckets);

    const [manifestBlobs, bucketBlobs]: [Array<Uint8Array | null>, Array<Uint8Array | null>] = await Promise.all([
      Promise.all(
        manifestList.map((manifest: GDriveManifestMeta): Promise<Uint8Array | null> =>
          manifest.blobFileName ? this.store.downloadBytes(manifest.blobFileName) : Promise.resolve(null)
        )
      ),
      Promise.all(
        bucketList.map((bucket: GDriveBucketMeta): Promise<Uint8Array | null> => this.store.downloadBytes(bucket.blobFileName))
      ),
    ]);

    const parts: Uint8Array[] = [];
    let cursor: number = 0;

    const manifestsHeader: Array<Record<string, unknown>> = manifestList.map((manifest: GDriveManifestMeta, index: number): Record<string, unknown> => {
      const bytes: Uint8Array = manifestBlobs[index] ?? new Uint8Array(0);
      const offset: number = cursor;
      const size: number = bytes.byteLength;
      parts.push(bytes);
      cursor += size;

      return {
        manifestId: manifest.manifestId,
        offset,
        size,
        ciphertextHash: manifest.ciphertextHash,
        revision: manifest.revision,
        blobReferences: manifest.blobReferences,
        canAdminister: manifest.canAdminister,
        keyType: manifest.keyType,
        keyVersion: manifest.keyVersion,
      };
    });

    const bucketsHeader: Array<Record<string, unknown>> = bucketList.map((bucket: GDriveBucketMeta, index: number): Record<string, unknown> => {
      const bytes: Uint8Array = bucketBlobs[index] ?? new Uint8Array(0);
      const offset: number = cursor;
      const size: number = bytes.byteLength;
      parts.push(bytes);
      cursor += size;

      return {
        manifestId: bucket.manifestId,
        category: bucket.category,
        offset,
        size,
        ciphertextHash: bucket.ciphertextHash,
        revision: bucket.revision,
      };
    });

    const frame: Uint8Array = encodeBinaryFrame(
      {
        storageFormat: 'manifest',
        personalManifestId: account.personalManifestId,
        manifests: manifestsHeader,
        buckets: bucketsHeader,
      },
      parts
    );

    return { status: 200, body: '', bytes: frame };
  }

  /**
   * Handle `POST v2/vault` with optimistic concurrency checks and missing-blob verification.
   * @param frame - Encoded `VaultWriteRequest` binary frame
   * @returns Write response JSON
   */
  private async handlePostVault(frame: Uint8Array): Promise<EngineHttpResponse> {
    const account: GDriveAccountRecord | null = await this.store.downloadJson<GDriveAccountRecord>(ACCOUNT_FILE);
    if (!account) {
      return jsonResponse(404, { code: 'ACCOUNT_NOT_FOUND', statusCode: 404 });
    }

    const { header, data }: { header: IncomingVaultWriteHeader; data: Uint8Array } = decodeBinaryFrame<IncomingVaultWriteHeader>(frame);
    const manifests: IncomingManifestWrite[] = header.manifests ?? [];
    const buckets: IncomingBucketWrite[] = header.buckets ?? [];
    const state: GDriveVaultState = await this.loadOrInitState(account.personalManifestId);

    const hasUnknownManifest: boolean =
      manifests.some((write: IncomingManifestWrite): boolean => !(write.manifestId in state.manifests)) ||
      buckets.some((write: IncomingBucketWrite): boolean => !(write.manifestId in state.manifests));
    if (hasUnknownManifest) {
      return jsonResponse(404, { code: 'SHARED_MANIFEST_NOT_FOUND', statusCode: 404 });
    }

    const staleManifest: boolean = manifests.some(
      (write: IncomingManifestWrite): boolean => state.manifests[write.manifestId].revision !== write.currentRevision
    );
    const staleBucket: boolean = buckets.some((write: IncomingBucketWrite): boolean => {
      const current: number = state.buckets[bucketStateKey(write.manifestId, write.category)]?.revision ?? 0;
      return current !== write.currentRevision;
    });

    if (staleManifest || staleBucket) {
      return jsonResponse(200, {
        status: 'outdated',
        manifestRevisions: Object.values(state.manifests).map((m: GDriveManifestMeta): { manifestId: string; revision: number } => ({
          manifestId: m.manifestId,
          revision: m.revision,
        })),
        bucketRevisions: Object.values(state.buckets).map((b: GDriveBucketMeta): { manifestId: string; category: string; revision: number } => ({
          manifestId: b.manifestId,
          category: b.category,
          revision: b.revision,
        })),
        missingBlobHashes: [],
      });
    }

    // Verify all referenced attachment/logo blobs exist before advancing revisions.
    const requiredRefs: Array<{ manifestId: string; hash: string }> = [];
    for (const write of manifests) {
      for (const ref of write.blobReferences ?? []) {
        requiredRefs.push({ manifestId: write.manifestId, hash: ref.hash });
      }
    }

    const blobSizesByName: Map<string, number> = new Map<string, number>();
    if (requiredRefs.length > 0) {
      const storedBlobFiles: Array<{ id: string; name: string }> = await this.store.listFiles('av_blob_');
      const existingNames: Set<string> = new Set<string>(storedBlobFiles.map((f: { id: string; name: string }): string => f.name));
      const missingHashes: string[] = [];

      for (const ref of requiredRefs) {
        const fileName: string = attachmentBlobFileName(ref.manifestId, ref.hash);
        if (!existingNames.has(fileName)) {
          missingHashes.push(ref.hash);
        } else if (!blobSizesByName.has(fileName)) {
          const blobBytes: Uint8Array | null = await this.store.downloadBytes(fileName);
          blobSizesByName.set(fileName, blobBytes?.byteLength ?? 0);
        }
      }

      if (missingHashes.length > 0) {
        return jsonResponse(200, {
          status: 'ok',
          manifestRevisions: [],
          bucketRevisions: [],
          missingBlobHashes: missingHashes,
        });
      }
    }

    // Persist encrypted manifest and bucket blobs first so state index never points at missing data.
    const uploads: Array<Promise<void>> = [];
    const updatedManifestRevisions: Array<{ manifestId: string; revision: number }> = [];
    const updatedBucketRevisions: Array<{ manifestId: string; category: string; revision: number }> = [];

    for (const write of manifests) {
      const bytes: Uint8Array = extractFrameSlice(data, write);
      const fileName: string = manifestBlobFileName(write.manifestId);
      uploads.push(this.store.uploadBytes(fileName, bytes));

      const nextRevision: number = state.manifests[write.manifestId].revision + 1;
      const blobReferences: GDriveBlobReference[] = (write.blobReferences ?? []).map(
        (ref: { hash: string; category: string }): GDriveBlobReference => ({
          hash: ref.hash,
          category: ref.category,
          sizeBytes: blobSizesByName.get(attachmentBlobFileName(write.manifestId, ref.hash)) ?? 0,
        })
      );

      state.manifests[write.manifestId] = {
        ...state.manifests[write.manifestId],
        revision: nextRevision,
        ciphertextHash: write.manifestCiphertextHash,
        blobFileName: fileName,
        blobReferences,
      };
      updatedManifestRevisions.push({ manifestId: write.manifestId, revision: nextRevision });
    }

    for (const write of buckets) {
      const bytes: Uint8Array = extractFrameSlice(data, write);
      const fileName: string = bucketBlobFileName(write.manifestId, write.category);
      uploads.push(this.store.uploadBytes(fileName, bytes));

      const key: string = bucketStateKey(write.manifestId, write.category);
      const nextRevision: number = (state.buckets[key]?.revision ?? 0) + 1;
      state.buckets[key] = {
        manifestId: write.manifestId,
        category: write.category,
        revision: nextRevision,
        ciphertextHash: write.ciphertextHash,
        blobFileName: fileName,
      };
      updatedBucketRevisions.push({ manifestId: write.manifestId, category: write.category, revision: nextRevision });
    }

    await Promise.all(uploads);
    state.updatedAt = new Date().toISOString();
    await this.store.uploadJson(VAULT_STATE_FILE, state);

    return jsonResponse(200, {
      status: 'ok',
      manifestRevisions: updatedManifestRevisions,
      bucketRevisions: updatedBucketRevisions,
      missingBlobHashes: [],
    });
  }

  /**
   * Handle `POST v2/vault/blobs`, storing each encrypted attachment/logo as an `.avb` framed file.
   * @param frame - Encoded `BlobUploadRequest` binary frame
   * @returns Upload count JSON
   */
  private async handleUploadBlobs(frame: Uint8Array): Promise<EngineHttpResponse> {
    const { header, data }: { header: IncomingBlobUploadHeader; data: Uint8Array } = decodeBinaryFrame<IncomingBlobUploadHeader>(frame);
    const blobs: IncomingBlobUpload[] = header.blobs ?? [];
    const overwrite: boolean = header.overwrite ?? false;

    const existingNames: Set<string> = new Set<string>(
      (await this.store.listFiles(`av_blob_${header.manifestId}_`)).map((entry: { id: string; name: string }): string => entry.name)
    );

    let acceptedCount: number = 0;
    const uploads: Array<Promise<void>> = [];
    for (const blob of blobs) {
      const fileName: string = attachmentBlobFileName(header.manifestId, blob.hash);
      if (!overwrite && existingNames.has(fileName)) {
        continue;
      }

      const cipherBytes: Uint8Array = extractFrameSlice(data, blob);
      const blobHeader: GDriveAttachmentHeader = {
        hash: blob.hash,
        category: blob.category,
        encryptedBlobKey: blob.encryptedBlobKey,
      };
      const packed: Uint8Array = encodeBinaryFrame(blobHeader, [cipherBytes]);
      uploads.push(this.store.uploadBytes(fileName, packed));
      existingNames.add(fileName);
      acceptedCount++;
    }

    await Promise.all(uploads);
    return jsonResponse(200, { acceptedCount });
  }

  /**
   * Handle `POST v2/vault/blobs/missing`.
   * @param request - Manifest ID and requested blob hashes
   * @returns Missing hashes JSON
   */
  private async handleMissingBlobs(request: IncomingBlobHashesRequest): Promise<EngineHttpResponse> {
    const existingNames: Set<string> = new Set<string>(
      (await this.store.listFiles(`av_blob_${request.manifestId}_`)).map((entry: { id: string; name: string }): string => entry.name)
    );
    const missing: string[] = (request.hashes ?? []).filter(
      (hash: string): boolean => !existingNames.has(attachmentBlobFileName(request.manifestId, hash))
    );
    return jsonResponse(200, { missing });
  }

  /**
   * Handle `POST v2/vault/blobs/download`, returning a `BlobDownloadResponse` binary frame.
   * @param request - Manifest ID and requested blob hashes
   * @returns Binary frame response with downloaded blobs
   */
  private async handleDownloadBlobs(request: IncomingBlobHashesRequest): Promise<EngineHttpResponse> {
    const hashes: string[] = request.hashes ?? [];
    const downloaded: Array<Uint8Array | null> = await Promise.all(
      hashes.map((hash: string): Promise<Uint8Array | null> => this.store.downloadBytes(attachmentBlobFileName(request.manifestId, hash)))
    );

    const blobHeaders: Array<Record<string, unknown>> = [];
    const parts: Uint8Array[] = [];
    let cursor: number = 0;

    for (const packed of downloaded) {
      if (!packed) {
        continue;
      }
      const { header, data }: { header: GDriveAttachmentHeader; data: Uint8Array } = decodeBinaryFrame<GDriveAttachmentHeader>(packed);
      blobHeaders.push({
        hash: header.hash,
        category: header.category,
        encryptedBlobKey: header.encryptedBlobKey,
        offset: cursor,
        size: data.byteLength,
      });
      parts.push(data);
      cursor += data.byteLength;
    }

    const frame: Uint8Array = encodeBinaryFrame({ blobs: blobHeaders }, parts);
    return { status: 200, body: '', bytes: frame };
  }

  /**
   * Handle `GET v2/vaultkey/password` and `GET v2/unlockmethod/password`.
   * @returns Key chain record JSON
   */
  private async handleGetVaultKeyPassword(): Promise<EngineHttpResponse> {
    const account: GDriveAccountRecord | null = await this.store.downloadJson<GDriveAccountRecord>(ACCOUNT_FILE);
    if (!account) {
      return jsonResponse(404, { code: 'ACCOUNT_NOT_FOUND', statusCode: 404 });
    }
    return jsonResponse(200, { vaultKey: account.vaultKey });
  }

  /**
   * Download `av_account.json`, throwing a clear error if no remote vault has been initialized.
   * @returns Account record from Google Drive
   */
  private async requireAccount(): Promise<GDriveAccountRecord> {
    const account: GDriveAccountRecord | null = await this.store.downloadJson<GDriveAccountRecord>(ACCOUNT_FILE);
    if (!account) {
      throw new Error('No AliasVault account record found in Google Drive appDataFolder');
    }
    return account;
  }

  /**
   * Load `av_vault_state.json`, creating a clean default entry when absent.
   * @param personalManifestId - Personal manifest UUID from `av_account.json`
   * @returns Current vault state index
   */
  private async loadOrInitState(personalManifestId: string): Promise<GDriveVaultState> {
    const existing: GDriveVaultState | null = await this.store.downloadJson<GDriveVaultState>(VAULT_STATE_FILE);
    if (existing) {
      return existing;
    }
    const created: GDriveVaultState = createEmptyVaultState(personalManifestId, 0);
    await this.store.uploadJson(VAULT_STATE_FILE, created);
    return created;
  }
}
