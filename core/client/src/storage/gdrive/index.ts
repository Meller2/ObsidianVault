/**
 * Google Drive `appDataFolder` virtual vault backend for serverless AliasVault syncing.
 */

export { decodeBinaryFrame, encodeBinaryFrame, extractFrameSlice, type FramePartLocation } from './BinaryFrame';
export { type GDriveTokenInfo, type IGDriveAuthProvider } from './GDriveAuthProvider';
export { GDriveHttpClient, type GDriveFileEntry, type IGDriveFileStore } from './GDriveHttpClient';
export {
  ACCOUNT_FILE,
  attachmentBlobFileName,
  bucketBlobFileName,
  bucketStateKey,
  GDRIVE_API_URL,
  GDRIVE_FILE_PREFIX,
  GDRIVE_SCHEMA_VERSION,
  GDRIVE_SCOPES,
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
export { GDriveVaultBackend, type GDrivePasswordChangeResult, type GDriveVaultInspection, type GDriveVaultSession } from './GDriveVaultBackend';
export { InMemoryGDriveStore } from './InMemoryGDriveStore';
