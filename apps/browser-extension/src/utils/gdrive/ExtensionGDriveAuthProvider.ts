/**
 * Cross-browser Google OAuth 2.0 provider for Chromium (Chrome/Edge) and Gecko (Firefox) extensions.
 *
 * Uses `browser.identity.launchWebAuthFlow` strictly scoped to `drive.appdata` and `userinfo.email`.
 */

import { getPlatform } from '@aliasvault/client/platform';
import {
  GDRIVE_SCOPES,
  GDriveHttpClient,
  GDriveVaultBackend,
  type GDriveTokenInfo,
  type IGDriveAuthProvider,
} from '@aliasvault/client/storage/gdrive';

import { StorageKeys } from '@/utils/constants/storageKeys';

import { browser } from '#imports';

const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const USERINFO_URL = 'https://www.googleapis.com/oauth2/v3/userinfo';
const TOKEN_EXPIRY_SKEW_MS = 60_000;

/**
 * Generate a random hex nonce for OAuth `state` CSRF validation.
 */
function generateStateNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Build the Google OAuth 2.0 authorization URL for `launchWebAuthFlow`.
 */
function buildAuthUrl(clientId: string, redirectUri: string, state: string, prompt: 'select_account' | 'none', loginHint?: string): string {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'token',
    scope: GDRIVE_SCOPES.join(' '),
    state,
    prompt,
    include_granted_scopes: 'true',
  });
  if (loginHint) {
    params.set('login_hint', loginHint);
  }
  return `${GOOGLE_AUTH_ENDPOINT}?${params.toString()}`;
}

/**
 * Parse OAuth response fragment parameters (`#access_token=...&expires_in=...&state=...`).
 */
function parseAuthRedirect(redirectUrl: string, expectedState: string): { accessToken: string; expiresInSec: number } {
  const parsed = new URL(redirectUrl);
  const rawHash = parsed.hash.startsWith('#') ? parsed.hash.slice(1) : parsed.hash;
  const params = new URLSearchParams(rawHash || parsed.search);
  const error = params.get('error');
  if (error) {
    throw new Error(params.get('error_description') ?? error);
  }
  const returnedState = params.get('state');
  if (returnedState !== expectedState) {
    throw new Error('Ошибка проверки OAuth state. Повтори вход.');
  }
  const accessToken = params.get('access_token');
  if (!accessToken) {
    throw new Error('Google не вернул access token.');
  }
  const expiresInSec = Number.parseInt(params.get('expires_in') ?? '3600', 10);
  return {
    accessToken,
    expiresInSec: Number.isFinite(expiresInSec) && expiresInSec > 0 ? expiresInSec : 3600,
  };
}

/**
 * Fetch the signed-in Google account email using a fresh OAuth access token.
 */
async function fetchGoogleUserEmail(accessToken: string): Promise<string | undefined> {
  try {
    const response = await fetch(USERINFO_URL, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!response.ok) {
      return undefined;
    }
    const payload = await response.json() as { email?: unknown };
    return typeof payload.email === 'string' && payload.email.trim().length > 0 ? payload.email.trim().toLowerCase() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Browser extension Google OAuth provider backed by `browser.identity.launchWebAuthFlow`.
 */
export class ExtensionGDriveAuthProvider implements IGDriveAuthProvider {
  /**
   * Return the browser-specific OAuth redirect URI to register in Google Cloud Console.
   */
  public getRedirectUrl(): string {
    return browser.identity.getRedirectURL('oauth2');
  }

  /**
   * Resolve the configured Google OAuth Client ID (storage overrides `.env`).
   */
  public async getClientId(): Promise<string> {
    const stored = await getPlatform().storage.get<string>(StorageKeys.GDRIVE_CLIENT_ID);
    if (stored && stored.trim().length > 0) {
      return stored.trim();
    }
    const envClientId = import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined;
    return envClientId?.trim() ?? '';
  }

  /**
   * Persist a user-supplied Google OAuth Client ID.
   */
  public async setClientId(clientId: string): Promise<void> {
    const trimmed = clientId.trim();
    if (trimmed.length === 0) {
      await getPlatform().storage.remove(StorageKeys.GDRIVE_CLIENT_ID);
      return;
    }
    await getPlatform().storage.set(StorageKeys.GDRIVE_CLIENT_ID, trimmed);
  }

  /**
   * Check whether a non-expired Google OAuth access token is currently stored.
   */
  public async hasValidToken(): Promise<boolean> {
    return (await this.getAccessToken()) !== null;
  }

  /**
   * Launch interactive Google OAuth sign-in and store token, expiry, and email.
   */
  public async signInInteractive(clientIdOverride?: string): Promise<GDriveTokenInfo> {
    if (clientIdOverride !== undefined) {
      await this.setClientId(clientIdOverride);
    }
    const clientId = await this.getClientId();
    if (!clientId) {
      throw new Error('Укажи Google OAuth Client ID перед подключением Google Диска.');
    }

    const redirectUri = this.getRedirectUrl();
    const state = generateStateNonce();
    const url = buildAuthUrl(clientId, redirectUri, state, 'select_account');

    const redirectResponse = await browser.identity.launchWebAuthFlow({
      url,
      interactive: true,
    });
    if (!redirectResponse) {
      throw new Error('Авторизация Google отменена.');
    }

    const { accessToken, expiresInSec } = parseAuthRedirect(redirectResponse, state);
    const expiresAt = Date.now() + expiresInSec * 1000;
    const email = await fetchGoogleUserEmail(accessToken);

    await getPlatform().storage.setMany([
      { key: StorageKeys.GDRIVE_ACCESS_TOKEN, value: accessToken },
      { key: StorageKeys.GDRIVE_TOKEN_EXPIRY, value: expiresAt },
      ...(email ? [{ key: StorageKeys.GDRIVE_USER_EMAIL, value: email }] : []),
    ]);

    return { accessToken, expiresAt, email };
  }

  /** @inheritdoc */
  public async getAccessToken(): Promise<string | null> {
    const store = getPlatform().storage;
    const [token, expiry] = await Promise.all([
      store.get<string>(StorageKeys.GDRIVE_ACCESS_TOKEN),
      store.get<number>(StorageKeys.GDRIVE_TOKEN_EXPIRY),
    ]);
    if (!token) {
      return null;
    }
    if (typeof expiry === 'number' && Date.now() + TOKEN_EXPIRY_SKEW_MS >= expiry) {
      return null;
    }
    return token;
  }

  /** @inheritdoc */
  public async refreshAccessToken(): Promise<string | null> {
    const clientId = await this.getClientId();
    if (!clientId) {
      return null;
    }
    try {
      const redirectUri = this.getRedirectUrl();
      const state = generateStateNonce();
      const hint = (await this.getUserEmail()) ?? undefined;
      const url = buildAuthUrl(clientId, redirectUri, state, 'none', hint);

      const redirectResponse = await browser.identity.launchWebAuthFlow({
        url,
        interactive: false,
      });
      if (!redirectResponse) {
        return null;
      }

      const { accessToken, expiresInSec } = parseAuthRedirect(redirectResponse, state);
      const expiresAt = Date.now() + expiresInSec * 1000;
      await getPlatform().storage.setMany([
        { key: StorageKeys.GDRIVE_ACCESS_TOKEN, value: accessToken },
        { key: StorageKeys.GDRIVE_TOKEN_EXPIRY, value: expiresAt },
      ]);
      return accessToken;
    } catch {
      return null;
    }
  }

  /** @inheritdoc */
  public async getUserEmail(): Promise<string | null> {
    return getPlatform().storage.get<string>(StorageKeys.GDRIVE_USER_EMAIL);
  }

  /** @inheritdoc */
  public async signOut(): Promise<void> {
    await getPlatform().storage.removeMany([
      StorageKeys.GDRIVE_ACCESS_TOKEN,
      StorageKeys.GDRIVE_TOKEN_EXPIRY,
      StorageKeys.GDRIVE_USER_EMAIL,
    ]);
  }
}

/** Singleton Google OAuth provider for Chromium and Gecko extensions. */
export const extensionGDriveAuthProvider: ExtensionGDriveAuthProvider = new ExtensionGDriveAuthProvider();

/**
 * Create a {@link GDriveVaultBackend} connected to the extension OAuth provider.
 */
export function createExtensionGDriveBackend(): GDriveVaultBackend {
  return new GDriveVaultBackend(new GDriveHttpClient(extensionGDriveAuthProvider));
}
