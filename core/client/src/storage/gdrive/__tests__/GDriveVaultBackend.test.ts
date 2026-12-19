import { ItemTypes } from '@aliasvault/models/vault';
import { VaultSqlGenerator } from '@aliasvault/vault';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { AppErrorCode, extractErrorCode } from '../../../api/errors/AppErrorCodes';
import { WebApiService } from '../../../api/WebApiService';
import { VaultKeyService } from '../../../auth/VaultKeyService';
import { dirtyScopeStorageKey, StorageKeys } from '../../../constants/StorageKeys';
import { decryptVaultBlob, encryptVaultBlob } from '../../../crypto/VaultBlob';
import { SqliteClient } from '../../../database/SqliteClient';
import { systemField } from '../../../items/__tests__/testFields';
import { getPlatform, setPlatform, type IClientPlatform } from '../../../platform/ClientPlatform';
import { InMemoryKeyValueStore } from '../../../platform/InMemoryPlatform';
import { VaultSync } from '../../../sync/VaultSync';
import { decodeBinaryFrame, encodeBinaryFrame, extractFrameSlice } from '../BinaryFrame';
import { GDRIVE_API_URL } from '../GDriveSchema';
import { GDriveVaultBackend, type GDriveVaultInspection, type GDriveVaultSession } from '../GDriveVaultBackend';
import { InMemoryGDriveStore } from '../InMemoryGDriveStore';

import type { ISqliteDatabase } from '../../../platform/SqliteEngine';
import type { IVaultSyncEngineHost, VaultSyncStoreOutcome, VaultSyncStoreRequest } from '../../../sync/VaultSyncEngine';
import type { Item, ItemField } from '@aliasvault/models/vault';

const textDecoder: TextDecoder = new TextDecoder('utf-8');
const textEncoder: TextEncoder = new TextEncoder();

/**
 * Simulated isolated device holding its own key-value storage and in-memory SQLite vault.
 */
class TestDevice {
  public readonly storage: InMemoryKeyValueStore = new InMemoryKeyValueStore();
  public readonly platform: IClientPlatform;
  public readonly backend: GDriveVaultBackend;
  public readonly webApi: WebApiService = new WebApiService();
  public readonly vaultSync: VaultSync;
  public client: SqliteClient | null = null;
  private encryptedVaultBlob: Uint8Array | null = null;

  /**
   * Create a new isolated test device pointed at the shared Google Drive store.
   * @param basePlatform - Shared WASM/SQLite platform registered by vitest setup
   * @param store - Shared in-memory Google Drive store
   */
  public constructor(basePlatform: IClientPlatform, store: InMemoryGDriveStore) {
    this.backend = new GDriveVaultBackend(store);
    this.platform = {
      ...basePlatform,
      storage: this.storage,
      gdriveBackend: this.backend,
    };

    const host: IVaultSyncEngineHost = {
      /** Open or reuse the device's in-memory SQLite database. */
      localDatabase: async (): Promise<ISqliteDatabase> => {
        const client: SqliteClient = await this.ensureClient();
        return this.platform.sqlite.open(client.exportToBytes());
      },
      /** Load the device's persisted encrypted vault blob. */
      loadVault: async (): Promise<Uint8Array | null> => this.encryptedVaultBlob?.slice() ?? null,
      /** Persist the encrypted vault blob produced by the Rust sync engine and refresh the open client view. */
      storeVault: async (request: VaultSyncStoreRequest): Promise<VaultSyncStoreOutcome> => {
        this.encryptedVaultBlob = request.encryptedBlob.slice();
        const vek: string | null = await VaultKeyService.getSessionVaultEncryptionKey();
        if (vek && this.client) {
          const decrypted: Uint8Array = await decryptVaultBlob(request.encryptedBlob, vek);
          await this.client.initializeFromBytes(decrypted);
        }
        const currentSeq: number = (await this.storage.get<number>(StorageKeys.MUTATION_SEQUENCE)) ?? 0;
        const nextSeq: number = currentSeq + 1;
        await this.storage.set(StorageKeys.MUTATION_SEQUENCE, nextSeq);
        if (request.markDirty) {
          await this.storage.set(StorageKeys.IS_DIRTY, true);
        }
        return { success: true, mutationSequence: nextSeq };
      },
      /** Clear dirty state unless a mutation happened after the sync started. */
      markClean: async (mutationSeqAtStart: number): Promise<boolean> => {
        const currentSeq: number = (await this.storage.get<number>(StorageKeys.MUTATION_SEQUENCE)) ?? 0;
        if (currentSeq !== mutationSeqAtStart) {
          return false;
        }
        await this.storage.set(StorageKeys.IS_DIRTY, false);
        return true;
      },
    };

    /** Provider returning the device's open SQLite client. */
    const openVault = async (): Promise<SqliteClient> => this.ensureClient();
    this.vaultSync = new VaultSync(host, openVault, this.webApi);
  }

  /**
   * Activate this device as the global client platform for subsequent operations.
   */
  public activate(): void {
    setPlatform(this.platform);
  }

  /**
   * Ensure the device has an initialized local SQLite database on the current schema.
   * @returns Open SQLite client
   */
  public async ensureClient(): Promise<SqliteClient> {
    if (this.client) {
      return this.client;
    }
    if (this.encryptedVaultBlob) {
      const vek: string | null = await VaultKeyService.getSessionVaultEncryptionKey();
      if (vek) {
        const decrypted: Uint8Array = await decryptVaultBlob(this.encryptedVaultBlob, vek);
        const client: SqliteClient = new SqliteClient();
        await client.initializeFromBytes(decrypted);
        this.client = client;
        return client;
      }
    }
    const db: ISqliteDatabase = await this.platform.sqlite.open();
    db.exec(new VaultSqlGenerator().getCompleteSchemaSql());
    const client: SqliteClient = new SqliteClient();
    await client.initializeFromBytes(db.export());
    this.client = client;
    return client;
  }

  /**
   * Populate local storage with Google Drive session material after create/unlock.
   * @param session - Session returned by `createRemoteVault` or `unlockRemoteVault`
   */
  public async persistSession(session: GDriveVaultSession): Promise<void> {
    this.activate();
    await this.storage.setMany([
      { key: StorageKeys.API_URL, value: GDRIVE_API_URL },
      { key: StorageKeys.USERNAME, value: session.username },
      { key: StorageKeys.ACCESS_TOKEN, value: 'gdrive-test-token' },
      { key: StorageKeys.ACCOUNT_KEY, value: session.accountKey },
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
   * Add a login item into this device's local SQLite vault and mark the vault dirty.
   * @param name - Login display name
   * @param username - Login username
   * @param password - Secret password
   * @param url - Website URL
   */
  public async addLogin(name: string, username: string, password: string, url: string): Promise<void> {
    this.activate();
    const manifestId: string = (await this.storage.get<string>(StorageKeys.VAULT_PERSONAL_MANIFEST_ID)) ?? '';
    const client: SqliteClient = await this.ensureClient();
    const fields: ItemField[] = [
      systemField('login.username', username),
      systemField('login.password', password),
      systemField('login.url', url),
    ];
    const draft: Item = {
      Id: '',
      Name: name,
      ManifestId: manifestId,
      ItemType: ItemTypes.Login,
      Fields: fields,
      CreatedAt: '',
      UpdatedAt: '',
    } as Item;
    await client.items.create(draft);
    const vek: string | null = await VaultKeyService.getSessionVaultEncryptionKey();
    if (vek) {
      this.encryptedVaultBlob = await encryptVaultBlob(client.exportToBytes(), vek);
    }
    const currentSeq: number = (await this.storage.get<number>(StorageKeys.MUTATION_SEQUENCE)) ?? 0;
    await this.storage.setMany([
      { key: StorageKeys.IS_DIRTY, value: true },
      { key: dirtyScopeStorageKey('Main'), value: true },
      { key: StorageKeys.MUTATION_SEQUENCE, value: currentSeq + 1 },
    ]);
  }

  /**
   * Read all non-deleted login items currently stored in this device's SQLite vault.
   * @returns Simplified list of login names and passwords
   */
  public async listLogins(): Promise<Array<{ name: string; password: string | null }>> {
    this.activate();
    const client: SqliteClient = await this.ensureClient();
    const items: Item[] = client.items.getAll();
    return items.map((item: Item): { name: string; password: string | null } => {
      const pwField: ItemField | undefined = item.Fields?.find((f: ItemField): boolean => f.FieldKey === 'login.password');
      const value: string | null = typeof pwField?.Value === 'string' ? pwField.Value : null;
      return { name: item.Name ?? '', password: value };
    });
  }
}

/**
 * Helper checking whether any file in the store snapshot contains the provided UTF-8 substring.
 * @param snapshot - Map of filenames to raw byte arrays
 * @param needle - Plaintext secret to search for
 * @returns True when the plaintext appears in any stored file
 */
function storeContainsPlaintext(snapshot: Map<string, Uint8Array>, needle: string): boolean {
  for (const bytes of snapshot.values()) {
    const decoded: string = textDecoder.decode(bytes);
    if (decoded.includes(needle)) {
      return true;
    }
  }
  return false;
}

describe('BinaryFrame codec', () => {
  it('round-trips a header with zero parts', () => {
    const encoded: Uint8Array = encodeBinaryFrame({ ok: true, count: 0 }, []);
    const decoded: { header: { ok: boolean; count: number }; data: Uint8Array } = decodeBinaryFrame(encoded);
    expect(decoded.header).toEqual({ ok: true, count: 0 });
    expect(decoded.data.byteLength).toBe(0);
  });

  it('round-trips multiple binary parts and UTF-8 header values', () => {
    const partA: Uint8Array = new Uint8Array([1, 2, 3, 4]);
    const partB: Uint8Array = new Uint8Array([255, 0, 128]);
    const encoded: Uint8Array = encodeBinaryFrame(
      {
        title: 'Сейф паролей 🔐',
        parts: [
          { offset: 0, size: partA.byteLength },
          { offset: partA.byteLength, size: partB.byteLength },
        ],
      },
      [partA, partB]
    );

    const decoded: {
      header: { title: string; parts: Array<{ offset: number; size: number }> };
      data: Uint8Array;
    } = decodeBinaryFrame(encoded);
    expect(decoded.header.title).toBe('Сейф паролей 🔐');
    expect(extractFrameSlice(decoded.data, decoded.header.parts[0])).toEqual(partA);
    expect(extractFrameSlice(decoded.data, decoded.header.parts[1])).toEqual(partB);
  });

  it('rejects truncated frames and out-of-bounds slices', () => {
    expect((): unknown => decodeBinaryFrame(new Uint8Array([0, 0]))).toThrow();
    expect((): unknown => decodeBinaryFrame(new Uint8Array([0, 0, 0, 20, 123, 125]))).toThrow();
    expect((): unknown => extractFrameSlice(new Uint8Array([1, 2]), { offset: 1, size: 5 })).toThrow();
  });
});

describe('GDriveVaultBackend with real Rust VaultSyncEngine', () => {
  const originalPlatform: IClientPlatform = getPlatform();
  let store: InMemoryGDriveStore;
  let deviceA: TestDevice;
  let deviceB: TestDevice;

  beforeEach(() => {
    store = new InMemoryGDriveStore();
    deviceA = new TestDevice(originalPlatform, store);
    deviceB = new TestDevice(originalPlatform, store);
  });

  afterAll(() => {
    setPlatform(originalPlatform);
  });

  it('creates a vault, syncs encrypted data to Drive, enforces zero-knowledge, and pulls on a second device', async () => {
    const email: string = 'alice@gmail.com';
    const masterPassword: string = 'Correct-Horse-Battery-Staple!42';
    const itemName: string = 'UltraSecretBankPortal';
    const secretPassword: string = 'S3cr3t-B@nk-P@ss-9988';

    // Device A creates vault, runs initial sync (mirrors /sync gate), then creates and pushes one login item.
    deviceA.activate();
    const sessionA: GDriveVaultSession = await deviceA.backend.createRemoteVault(email, masterPassword);
    await deviceA.persistSession(sessionA);
    expect((await deviceA.vaultSync.syncVaultWithServer()).success).toBe(true);
    await deviceA.addLogin(itemName, 'alice', secretPassword, 'https://bank.example.com');

    const syncA = await deviceA.vaultSync.syncVaultWithServer();
    expect(syncA.success).toBe(true);
    expect(syncA.error).toBeUndefined();

    // Zero-knowledge guarantee: plaintext secrets must never appear anywhere in Drive appDataFolder.
    const snapshot: Map<string, Uint8Array> = store.snapshot();
    expect(snapshot.size).toBeGreaterThanOrEqual(3);
    expect(storeContainsPlaintext(snapshot, secretPassword)).toBe(false);
    expect(storeContainsPlaintext(snapshot, itemName)).toBe(false);

    // Device B inspects remote vault, rejects wrong password, then unlocks and pulls Device A's data.
    deviceB.activate();
    const inspection: GDriveVaultInspection = await deviceB.backend.inspectRemoteVault();
    expect(inspection.exists).toBe(true);
    if (inspection.exists) {
      expect(inspection.username).toBe('alice@gmail.com');
    }

    await expect(deviceB.backend.unlockRemoteVault('Wrong-Password')).rejects.toSatisfy(
      (err: unknown): boolean => err instanceof Error && extractErrorCode(err.message) === AppErrorCode.UNLOCK_KEY_REJECTED
    );

    const sessionB: GDriveVaultSession = await deviceB.backend.unlockRemoteVault(masterPassword);
    await deviceB.persistSession(sessionB);

    const syncB = await deviceB.vaultSync.syncVaultWithServer();
    expect(syncB.success).toBe(true);

    const loginsB: Array<{ name: string; password: string | null }> = await deviceB.listLogins();
    expect(loginsB).toEqual([{ name: itemName, password: secretPassword }]);
  });

  it('merges concurrent offline edits across two devices via outdated retry', async () => {
    const masterPassword: string = 'Merge-Test-Master-Pass!1';

    // Bootstrap shared vault, run initial sync, and sync both devices at the initial item revision.
    deviceA.activate();
    const sessionA: GDriveVaultSession = await deviceA.backend.createRemoteVault('merge@gmail.com', masterPassword);
    await deviceA.persistSession(sessionA);
    expect((await deviceA.vaultSync.syncVaultWithServer()).success).toBe(true);
    await deviceA.addLogin('InitialLogin', 'u0', 'pw0', 'https://initial.example.com');
    expect((await deviceA.vaultSync.syncVaultWithServer()).success).toBe(true);

    deviceB.activate();
    const sessionB: GDriveVaultSession = await deviceB.backend.unlockRemoteVault(masterPassword);
    await deviceB.persistSession(sessionB);
    expect((await deviceB.vaultSync.syncVaultWithServer()).success).toBe(true);

    // Both devices edit independently before syncing.
    await deviceA.addLogin('DeviceALogin', 'ua', 'pwa', 'https://a.example.com');
    await deviceB.addLogin('DeviceBLogin', 'ub', 'pwb', 'https://b.example.com');

    // Device A pushes first (advances remote revision).
    deviceA.activate();
    expect((await deviceA.vaultSync.syncVaultWithServer()).success).toBe(true);

    // Device B pushes second -> receives outdated -> pulls Device A's edit -> merges -> pushes combined vault.
    deviceB.activate();
    expect((await deviceB.vaultSync.syncVaultWithServer()).success).toBe(true);

    // Device A syncs again and receives Device B's item too.
    deviceA.activate();
    expect((await deviceA.vaultSync.syncVaultWithServer()).success).toBe(true);

    const namesA: string[] = (await deviceA.listLogins()).map((x: { name: string }): string => x.name).sort();
    const namesB: string[] = (await deviceB.listLogins()).map((x: { name: string }): string => x.name).sort();
    expect(namesA).toEqual(['DeviceALogin', 'DeviceBLogin', 'InitialLogin']);
    expect(namesB).toEqual(['DeviceALogin', 'DeviceBLogin', 'InitialLogin']);
  });

  it('supports blob upload, missing check, and binary frame download', async () => {
    deviceA.activate();
    const session: GDriveVaultSession = await deviceA.backend.createRemoteVault('blobs@gmail.com', 'Blob-Master-Pass!1');
    const manifestId: string = session.personalManifestId;
    const blobBytes: Uint8Array = textEncoder.encode('encrypted-blob-payload-xyz');

    const uploadFrame: Uint8Array = encodeBinaryFrame(
      {
        manifestId,
        overwrite: false,
        blobs: [
          {
            hash: 'abc123',
            category: 'attachment',
            encryptedBlobKey: 'wrapped-key-base64',
            offset: 0,
            size: blobBytes.byteLength,
          },
        ],
      },
      [blobBytes]
    );

    const uploadRes = await deviceA.backend.handleRequest('POST', 'vault/blobs', uploadFrame);
    expect(uploadRes.status).toBe(200);
    expect(JSON.parse(uploadRes.body)).toEqual({ acceptedCount: 1 });

    const missingRes = await deviceA.backend.handleRequest(
      'POST',
      'vault/blobs/missing',
      JSON.stringify({ manifestId, hashes: ['abc123', 'missing999'] })
    );
    expect(JSON.parse(missingRes.body)).toEqual({ missing: ['missing999'] });

    const downloadRes = await deviceA.backend.handleRequest(
      'POST',
      'vault/blobs/download',
      JSON.stringify({ manifestId, hashes: ['abc123'] }),
      true
    );
    expect(downloadRes.status).toBe(200);
    expect(downloadRes.bytes).toBeDefined();

    const decoded: {
      header: { blobs: Array<{ hash: string; category: string; encryptedBlobKey: string; offset: number; size: number }> };
      data: Uint8Array;
    } = decodeBinaryFrame(downloadRes.bytes!);
    expect(decoded.header.blobs).toHaveLength(1);
    expect(decoded.header.blobs[0].hash).toBe('abc123');
    expect(decoded.header.blobs[0].encryptedBlobKey).toBe('wrapped-key-base64');
    expect(extractFrameSlice(decoded.data, decoded.header.blobs[0])).toEqual(blobBytes);
  });

  it('changes master password without losing access to the vault Account Key', async () => {
    deviceA.activate();
    const initial: GDriveVaultSession = await deviceA.backend.createRemoteVault('pw@gmail.com', 'Old-Password!1');

    const changed = await deviceA.backend.changeMasterPassword('Old-Password!1', 'New-Password!2');
    expect(changed.accountKey).toBe(initial.accountKey);

    await expect(deviceA.backend.unlockRemoteVault('Old-Password!1')).rejects.toSatisfy(
      (err: unknown): boolean => err instanceof Error && extractErrorCode(err.message) === AppErrorCode.UNLOCK_KEY_REJECTED
    );

    const unlocked: GDriveVaultSession = await deviceA.backend.unlockRemoteVault('New-Password!2');
    expect(unlocked.accountKey).toBe(initial.accountKey);
  });
});
