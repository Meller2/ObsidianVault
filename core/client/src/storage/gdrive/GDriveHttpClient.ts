/**
 * Google Drive REST API v3 file store strictly scoped to `appDataFolder`.
 */

import { ApiAuthError } from '../../api/errors/ApiAuthError';
import { ApiRequestError } from '../../api/errors/ApiRequestError';
import { NetworkError } from '../../api/errors/NetworkError';
import { RequestTimeoutError } from '../../api/errors/RequestTimeoutError';
import { timeoutAbortSignal } from '../../api/WebApiService';

import type { IGDriveAuthProvider } from './GDriveAuthProvider';

/**
 * Lightweight descriptor of a file stored in Google Drive `appDataFolder`.
 */
export type GDriveFileEntry = {
  /** Drive file identifier. */
  id: string;
  /** Exact filename inside `appDataFolder`. */
  name: string;
  /** Optional RFC 3339 modification timestamp reported by Google Drive. */
  modifiedTime?: string;
};

/**
 * Minimal file-store contract backing {@link GDriveVaultBackend}.
 */
export interface IGDriveFileStore {
  /**
   * List files in `appDataFolder`, optionally filtered by filename prefix.
   * @param namePrefix - Optional prefix filter
   * @returns Matching file descriptors
   */
  listFiles(namePrefix?: string): Promise<GDriveFileEntry[]>;

  /**
   * Download and parse a JSON file by exact name, returning null when absent.
   * @param name - Exact filename
   * @returns Parsed JSON payload or null
   */
  downloadJson<T>(name: string): Promise<T | null>;

  /**
   * Download a file's raw bytes by exact name, returning null when absent.
   * @param name - Exact filename
   * @returns Raw file bytes or null
   */
  downloadBytes(name: string): Promise<Uint8Array | null>;

  /**
   * Upload (create or overwrite) a JSON file in `appDataFolder`.
   * @param name - Exact filename
   * @param data - JSON-serializable payload
   */
  uploadJson(name: string, data: unknown): Promise<void>;

  /**
   * Upload (create or overwrite) a binary file in `appDataFolder`.
   * @param name - Exact filename
   * @param bytes - Raw bytes to write
   */
  uploadBytes(name: string, bytes: Uint8Array): Promise<void>;

  /**
   * Delete a file by exact name if it exists.
   * @param name - Exact filename
   */
  deleteFile(name: string): Promise<void>;

  /**
   * Evict cached file IDs (e.g. when switching accounts or signing out).
   */
  clearCache(): void;
}

const DRIVE_FILES_URL: string = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD_URL: string = 'https://www.googleapis.com/upload/drive/v3/files';
const REQUEST_TIMEOUT_MS: number = 30000;
const UPLOAD_TIMEOUT_MS: number = 180000;
const textEncoder: TextEncoder = new TextEncoder();

/**
 * Escape single quotes and backslashes for Google Drive search query literals.
 * @param value - Raw string literal
 * @returns Escaped literal safe inside single quotes
 */
function escapeDriveQuery(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

/**
 * Concatenate byte chunks into one contiguous `Uint8Array`.
 * @param chunks - Ordered byte chunks
 * @returns Combined byte array
 */
function concatBytes(chunks: Uint8Array[]): Uint8Array {
  let total: number = 0;
  for (const chunk of chunks) {
    total += chunk.byteLength;
  }
  const combined: Uint8Array = new Uint8Array(total);
  let offset: number = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

/**
 * Build a `multipart/related` request body for creating a file inside `appDataFolder`.
 * @param name - Target filename
 * @param mimeType - Media content type
 * @param data - Raw file bytes
 * @returns Multipart content-type header and serialized body bytes
 */
function buildMultipartUpload(name: string, mimeType: string, data: Uint8Array): { contentType: string; body: Uint8Array } {
  const boundary: string = `aliasvault_gdrive_${crypto.randomUUID().replace(/-/g, '')}`;
  const metadata: string = JSON.stringify({ name, parents: ['appDataFolder'] });
  const preamble: Uint8Array = textEncoder.encode(
    `--${boundary}\r\n` +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    `${metadata}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: ${mimeType}\r\n\r\n`
  );
  const epilogue: Uint8Array = textEncoder.encode(`\r\n--${boundary}--`);
  return {
    contentType: `multipart/related; boundary=${boundary}`,
    body: concatBytes([preamble, data, epilogue]),
  };
}

/**
 * Google Drive REST API v3 client storing files inside the hidden `appDataFolder` space.
 */
export class GDriveHttpClient implements IGDriveFileStore {
  private readonly fileIdCache: Map<string, string> = new Map<string, string>();

  /**
   * Create a Google Drive file store backed by an OAuth token provider.
   * @param authProvider - Provider supplying and silently refreshing Google OAuth access tokens
   */
  public constructor(private readonly authProvider: IGDriveAuthProvider) {}

  /** @inheritdoc */
  public async listFiles(namePrefix?: string): Promise<GDriveFileEntry[]> {
    const queryParts: string[] = ['trashed = false'];
    if (namePrefix) {
      queryParts.push(`name contains '${escapeDriveQuery(namePrefix)}'`);
    }

    const params: URLSearchParams = new URLSearchParams({
      spaces: 'appDataFolder',
      fields: 'nextPageToken,files(id,name,modifiedTime)',
      pageSize: '1000',
      q: queryParts.join(' and '),
    });

    const results: GDriveFileEntry[] = [];
    let pageToken: string | undefined;

    do {
      if (pageToken) {
        params.set('pageToken', pageToken);
      } else {
        params.delete('pageToken');
      }

      const response: Response = await this.fetchWithAuth(`${DRIVE_FILES_URL}?${params.toString()}`, { method: 'GET' }, REQUEST_TIMEOUT_MS);
      if (!response.ok) {
        throw await ApiRequestError.fromResponse(response, DRIVE_FILES_URL);
      }

      const payload: { files?: GDriveFileEntry[]; nextPageToken?: string } = await response.json() as { files?: GDriveFileEntry[]; nextPageToken?: string };
      for (const file of payload.files ?? []) {
        if (!namePrefix || file.name.startsWith(namePrefix)) {
          results.push(file);
        }
      }
      pageToken = payload.nextPageToken;
    } while (pageToken);

    return results;
  }

  /** @inheritdoc */
  public async downloadJson<T>(name: string): Promise<T | null> {
    const bytes: Uint8Array | null = await this.downloadBytes(name);
    if (bytes === null) {
      return null;
    }
    return JSON.parse(new TextDecoder('utf-8').decode(bytes)) as T;
  }

  /** @inheritdoc */
  public async downloadBytes(name: string): Promise<Uint8Array | null> {
    const fileId: string | null = await this.resolveFileId(name);
    if (!fileId) {
      return null;
    }

    const response: Response = await this.fetchWithAuth(`${DRIVE_FILES_URL}/${encodeURIComponent(fileId)}?alt=media`, { method: 'GET' }, UPLOAD_TIMEOUT_MS);
    if (response.status === 404) {
      this.fileIdCache.delete(name);
      return null;
    }
    if (!response.ok) {
      throw await ApiRequestError.fromResponse(response, DRIVE_FILES_URL);
    }

    return new Uint8Array(await response.arrayBuffer());
  }

  /** @inheritdoc */
  public async uploadJson(name: string, data: unknown): Promise<void> {
    const bytes: Uint8Array = textEncoder.encode(JSON.stringify(data));
    await this.uploadWithMime(name, bytes, 'application/json; charset=UTF-8');
  }

  /** @inheritdoc */
  public async uploadBytes(name: string, bytes: Uint8Array): Promise<void> {
    await this.uploadWithMime(name, bytes, 'application/octet-stream');
  }

  /** @inheritdoc */
  public async deleteFile(name: string): Promise<void> {
    const fileId: string | null = await this.resolveFileId(name);
    if (!fileId) {
      return;
    }

    const response: Response = await this.fetchWithAuth(`${DRIVE_FILES_URL}/${encodeURIComponent(fileId)}`, { method: 'DELETE' }, REQUEST_TIMEOUT_MS);
    this.fileIdCache.delete(name);
    if (!response.ok && response.status !== 404) {
      throw await ApiRequestError.fromResponse(response, DRIVE_FILES_URL);
    }
  }

  /** @inheritdoc */
  public clearCache(): void {
    this.fileIdCache.clear();
  }

  /**
   * Upload content by updating the cached/existing file ID or creating a new file in `appDataFolder`.
   * @param name - Exact filename
   * @param bytes - Payload bytes
   * @param mimeType - Media content type
   */
  private async uploadWithMime(name: string, bytes: Uint8Array, mimeType: string): Promise<void> {
    const existingId: string | null = await this.resolveFileId(name);
    if (existingId) {
      const patchResponse: Response = await this.fetchWithAuth(
        `${DRIVE_UPLOAD_URL}/${encodeURIComponent(existingId)}?uploadType=media`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': mimeType },
          body: bytes as Uint8Array<ArrayBuffer>,
        },
        UPLOAD_TIMEOUT_MS
      );

      if (patchResponse.status === 404) {
        this.fileIdCache.delete(name);
      } else if (!patchResponse.ok) {
        throw await ApiRequestError.fromResponse(patchResponse, DRIVE_UPLOAD_URL);
      } else {
        return;
      }
    }

    const multipart: { contentType: string; body: Uint8Array } = buildMultipartUpload(name, mimeType, bytes);
    const createResponse: Response = await this.fetchWithAuth(
      `${DRIVE_UPLOAD_URL}?uploadType=multipart&fields=id`,
      {
        method: 'POST',
        headers: { 'Content-Type': multipart.contentType },
        body: multipart.body as Uint8Array<ArrayBuffer>,
      },
      UPLOAD_TIMEOUT_MS
    );

    if (!createResponse.ok) {
      throw await ApiRequestError.fromResponse(createResponse, DRIVE_UPLOAD_URL);
    }

    const created: { id?: string } = await createResponse.json() as { id?: string };
    if (created.id) {
      this.fileIdCache.set(name, created.id);
    }
  }

  /**
   * Resolve a filename in `appDataFolder` to its newest Drive file ID, using the in-memory cache when available.
   * @param name - Exact filename
   * @returns Drive file ID or null when absent
   */
  private async resolveFileId(name: string): Promise<string | null> {
    const cached: string | undefined = this.fileIdCache.get(name);
    if (cached) {
      return cached;
    }

    const params: URLSearchParams = new URLSearchParams({
      spaces: 'appDataFolder',
      fields: 'files(id,name,modifiedTime)',
      pageSize: '20',
      q: `name = '${escapeDriveQuery(name)}' and trashed = false`,
    });

    const response: Response = await this.fetchWithAuth(`${DRIVE_FILES_URL}?${params.toString()}`, { method: 'GET' }, REQUEST_TIMEOUT_MS);
    if (!response.ok) {
      throw await ApiRequestError.fromResponse(response, DRIVE_FILES_URL);
    }

    const payload: { files?: GDriveFileEntry[] } = await response.json() as { files?: GDriveFileEntry[] };
    const matches: GDriveFileEntry[] = payload.files ?? [];
    if (matches.length === 0) {
      return null;
    }

    matches.sort((a: GDriveFileEntry, b: GDriveFileEntry): number => (b.modifiedTime ?? '').localeCompare(a.modifiedTime ?? ''));
    const chosenId: string = matches[0].id;
    this.fileIdCache.set(name, chosenId);
    return chosenId;
  }

  /**
   * Issue an authenticated request to Google Drive, refreshing the access token once on HTTP 401.
   * @param url - Full Google Drive REST URL
   * @param init - Fetch init options
   * @param timeoutMs - Request timeout in milliseconds
   * @returns HTTP response
   */
  private async fetchWithAuth(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    let token: string | null = await this.authProvider.getAccessToken();
    if (!token) {
      token = await this.authProvider.refreshAccessToken();
    }
    if (!token) {
      throw new ApiAuthError('Google Drive authentication required');
    }

    const firstResponse: Response = await this.performFetch(url, init, token, timeoutMs);
    if (firstResponse.status !== 401) {
      return firstResponse;
    }

    const refreshedToken: string | null = await this.authProvider.refreshAccessToken();
    if (!refreshedToken) {
      throw new ApiAuthError('Google Drive session expired');
    }

    const retryResponse: Response = await this.performFetch(url, init, refreshedToken, timeoutMs);
    if (retryResponse.status === 401) {
      throw new ApiAuthError('Google Drive session expired');
    }

    return retryResponse;
  }

  /**
   * Execute a single Google Drive HTTP call with timeout and typed error mapping.
   * @param url - Target URL
   * @param init - Fetch init options
   * @param accessToken - OAuth Bearer token
   * @param timeoutMs - Timeout in milliseconds
   * @returns HTTP response
   */
  private async performFetch(url: string, init: RequestInit, accessToken: string, timeoutMs: number): Promise<Response> {
    const headers: Headers = new Headers(init.headers ?? {});
    headers.set('Authorization', `Bearer ${accessToken}`);

    try {
      return await fetch(url, {
        ...init,
        headers,
        signal: timeoutAbortSignal(timeoutMs),
      });
    } catch (error) {
      if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
        throw new RequestTimeoutError(`Google Drive request timed out: ${url}`, error, DRIVE_FILES_URL);
      }
      throw new NetworkError(error instanceof Error ? error.message : 'Google Drive network request failed', error instanceof Error ? error : undefined, DRIVE_FILES_URL);
    }
  }
}
