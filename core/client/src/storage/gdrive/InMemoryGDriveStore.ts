/**
 * In-memory implementation of {@link IGDriveFileStore} for unit tests and offline simulation.
 */

import type { GDriveFileEntry, IGDriveFileStore } from './GDriveHttpClient';

/**
 * Stored entry kept inside {@link InMemoryGDriveStore}.
 */
type StoredFile = {
  id: string;
  name: string;
  bytes: Uint8Array;
  modifiedTime: string;
};

const textEncoder: TextEncoder = new TextEncoder();
const textDecoder: TextDecoder = new TextDecoder('utf-8');

/**
 * Deterministic in-memory fake of Google Drive `appDataFolder` storage.
 */
export class InMemoryGDriveStore implements IGDriveFileStore {
  private readonly files: Map<string, StoredFile> = new Map<string, StoredFile>();
  private nextId: number = 1;

  /**
   * List files stored in memory, optionally filtered by filename prefix.
   * @param namePrefix - Optional prefix filter
   * @returns Matching file descriptors
   */
  public async listFiles(namePrefix?: string): Promise<GDriveFileEntry[]> {
    const entries: GDriveFileEntry[] = [];
    for (const file of this.files.values()) {
      if (!namePrefix || file.name.startsWith(namePrefix)) {
        entries.push({ id: file.id, name: file.name, modifiedTime: file.modifiedTime });
      }
    }
    return entries;
  }

  /**
   * Download and parse a JSON file by name, returning null when absent.
   * @param name - Exact filename
   * @returns Parsed JSON value or null
   */
  public async downloadJson<T>(name: string): Promise<T | null> {
    const bytes: Uint8Array | null = await this.downloadBytes(name);
    if (bytes === null) {
      return null;
    }
    return JSON.parse(textDecoder.decode(bytes)) as T;
  }

  /**
   * Download a file's raw bytes by name, returning null when absent.
   * @param name - Exact filename
   * @returns Copied file bytes or null
   */
  public async downloadBytes(name: string): Promise<Uint8Array | null> {
    const file: StoredFile | undefined = this.files.get(name);
    return file ? file.bytes.slice() : null;
  }

  /**
   * Serialize and store a JSON file by name, creating or overwriting it.
   * @param name - Exact filename
   * @param data - JSON-serializable payload
   */
  public async uploadJson(name: string, data: unknown): Promise<void> {
    await this.uploadBytes(name, textEncoder.encode(JSON.stringify(data)));
  }

  /**
   * Store raw bytes by name, creating or overwriting the file.
   * @param name - Exact filename
   * @param bytes - Raw bytes to persist
   */
  public async uploadBytes(name: string, bytes: Uint8Array): Promise<void> {
    const existing: StoredFile | undefined = this.files.get(name);
    const id: string = existing?.id ?? `mem-file-${this.nextId++}`;
    this.files.set(name, {
      id,
      name,
      bytes: bytes.slice(),
      modifiedTime: new Date().toISOString(),
    });
  }

  /**
   * Remove a file by name if present.
   * @param name - Exact filename
   */
  public async deleteFile(name: string): Promise<void> {
    this.files.delete(name);
  }

  /**
   * Clear any internal caches (no-op for in-memory store).
   */
  public clearCache(): void {
    // In-memory store reads directly from the backing map.
  }

  /**
   * Inspect all raw files currently stored in memory (test helper for zero-knowledge assertions).
   * @returns Snapshot map of filename to raw byte copy
   */
  public snapshot(): Map<string, Uint8Array> {
    const copy: Map<string, Uint8Array> = new Map<string, Uint8Array>();
    for (const [name, file] of this.files.entries()) {
      copy.set(name, file.bytes.slice());
    }
    return copy;
  }
}
