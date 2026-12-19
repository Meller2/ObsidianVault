/**
 * Shared Google Drive `appDataFolder` storage schema and deterministic file naming conventions.
 *
 * All platforms (Web, Gecko/Chromium extensions, Android Kotlin) mirror these exact filenames and JSON shapes so a
 * vault created on one device opens and merges seamlessly on every other device.
 */

/** Sentinel API URL selecting the serverless Google Drive `appDataFolder` backend. */
export const GDRIVE_API_URL: string = 'gdrive://appDataFolder';

/** OAuth 2.0 scopes required for hidden `appDataFolder` storage and displaying the connected account email. */
export const GDRIVE_SCOPES: readonly string[] = [
  'https://www.googleapis.com/auth/drive.appdata',
  'https://www.googleapis.com/auth/userinfo.email',
];

/** Schema version written to `av_account.json` and `av_vault_state.json`. */
export const GDRIVE_SCHEMA_VERSION: 1 = 1 as const;

/** Virtual server version reported to the Rust sync engine and client capability checks. */
export const GDRIVE_VIRTUAL_SERVER_VERSION: string = '0.33.0';

/** Metadata file storing the account key hierarchy and password derivation parameters. */
export const ACCOUNT_FILE: string = 'av_account.json';

/** Metadata file tracking manifest and bucket revisions, hashes, and blob references. */
export const VAULT_STATE_FILE: string = 'av_vault_state.json';

/** Prefix shared by every file belonging to this vault backend inside `appDataFolder`. */
export const GDRIVE_FILE_PREFIX: string = 'av_';

/**
 * Deterministic filename for an encrypted manifest ciphertext blob.
 * @param manifestId - Manifest UUID
 * @returns Filename inside `appDataFolder`
 */
export function manifestBlobFileName(manifestId: string): string {
  return `av_manifest_${manifestId}.bin`;
}

/**
 * Deterministic filename for an encrypted data bucket ciphertext blob.
 * @param manifestId - Manifest UUID
 * @param category - Bucket category name
 * @returns Filename inside `appDataFolder`
 */
export function bucketBlobFileName(manifestId: string, category: string): string {
  return `av_bucket_${manifestId}_${category}.bin`;
}

/**
 * Deterministic filename for an encrypted attachment/logo blob framed with {@link GDriveAttachmentHeader}.
 * @param manifestId - Manifest UUID
 * @param hash - Content/address hash of the blob
 * @returns Filename inside `appDataFolder`
 */
export function attachmentBlobFileName(manifestId: string, hash: string): string {
  return `av_blob_${manifestId}_${hash}.avb`;
}

/**
 * Compound map key for bucket entries inside {@link GDriveVaultState.buckets}.
 * @param manifestId - Manifest UUID
 * @param category - Bucket category name
 * @returns Stable string key
 */
export function bucketStateKey(manifestId: string, category: string): string {
  return `${manifestId}:${category}`;
}

/**
 * Encrypted account key hierarchy stored inside `av_account.json`.
 */
export type GDriveVaultKeyRecord = {
  /** Unlock method type (always `'password'` for Google Drive vaults). */
  type: 'password';
  /** Symmetric wrapping algorithm. */
  algorithm: 'aes256-gcm';
  /** Monotonic key hierarchy version. */
  keyVersion: number;
  /** Account Key encrypted under the password-derived KEK. */
  encryptedAccountKey: string;
  /** Personal vault encryption key (VEK) encrypted under the Account Key. */
  encryptedVek: string;
  /** Account RSA public key (JWK JSON). */
  accountPublicKey: string;
  /** Account RSA private key encrypted under the Account Key. */
  encryptedAccountPrivateKey: string;
  /** Account Ed25519 signing public key (base64). */
  signingPublicKey: string;
  /** Account Ed25519 signing private key encrypted under the Account Key. */
  encryptedSigningPrivateKey: string;
};

/**
 * Account record persisted as `av_account.json` in `appDataFolder`.
 */
export type GDriveAccountRecord = {
  /** Schema version marker. */
  schemaVersion: 1;
  /** UUID of the user's personal manifest. */
  personalManifestId: string;
  /** Normalized account username (typically the Google email). */
  username: string;
  /** Random salt used for Argon2id unlock key derivation. */
  salt: string;
  /** Key derivation scheme name (e.g. `'Argon2IdHkdf'`). */
  encryptionType: string;
  /** JSON-encoded Argon2id parameters. */
  encryptionSettings: string;
  /** Encrypted account key chain. */
  vaultKey: GDriveVaultKeyRecord;
  /** ISO-8601 creation timestamp. */
  createdAt: string;
  /** ISO-8601 last update timestamp. */
  updatedAt: string;
};

/**
 * Reference to a stored attachment/logo blob tracked by a manifest.
 */
export type GDriveBlobReference = {
  /** Blob address hash. */
  hash: string;
  /** Blob category (e.g. `'attachment'`, `'logo'`). */
  category: string;
  /** Encrypted payload size in bytes. */
  sizeBytes: number;
};

/**
 * Metadata for one manifest inside `av_vault_state.json`.
 */
export type GDriveManifestMeta = {
  /** Manifest UUID. */
  manifestId: string;
  /** Current optimistic-concurrency revision. */
  revision: number;
  /** Ciphertext hash of the latest manifest blob, or null when empty. */
  ciphertextHash: string | null;
  /** Filename of the encrypted manifest blob, or null when empty. */
  blobFileName: string | null;
  /** Stored blob references belonging to this manifest. */
  blobReferences: GDriveBlobReference[];
  /** Whether the owner can administer this manifest. */
  canAdminister: boolean;
  /** Key type used to open this manifest. */
  keyType: string;
  /** Key version protecting this manifest. */
  keyVersion: number;
};

/**
 * Metadata for one data bucket inside `av_vault_state.json`.
 */
export type GDriveBucketMeta = {
  /** Owning manifest UUID. */
  manifestId: string;
  /** Bucket category name. */
  category: string;
  /** Current optimistic-concurrency revision. */
  revision: number;
  /** Ciphertext hash of the latest bucket blob. */
  ciphertextHash: string;
  /** Filename of the encrypted bucket blob. */
  blobFileName: string;
};

/**
 * Vault state index persisted as `av_vault_state.json` in `appDataFolder`.
 */
export type GDriveVaultState = {
  /** Schema version marker. */
  schemaVersion: 1;
  /** UUID of the user's personal manifest. */
  personalManifestId: string;
  /** Manifest metadata keyed by `manifestId`. */
  manifests: Record<string, GDriveManifestMeta>;
  /** Bucket metadata keyed by `${manifestId}:${category}`. */
  buckets: Record<string, GDriveBucketMeta>;
  /** ISO-8601 last update timestamp. */
  updatedAt: string;
};

/**
 * Header embedded inside each `.avb` framed attachment/logo file stored in `appDataFolder`.
 */
export type GDriveAttachmentHeader = {
  /** Blob address hash. */
  hash: string;
  /** Blob category. */
  category: string;
  /** Per-blob key encrypted under the manifest key. */
  encryptedBlobKey: string;
};
