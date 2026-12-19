/**
 * Google Identity Services (GIS) OAuth 2.0 provider for the web app.
 *
 * Scoped strictly to `drive.appdata` and `userinfo.email` so the app can only touch its own hidden vault container.
 */

import { getPlatform } from '@aliasvault/client/platform';
import {
  GDRIVE_SCOPES,
  GDriveHttpClient,
  GDriveVaultBackend,
  type GDriveTokenInfo,
  type IGDriveAuthProvider,
} from '@aliasvault/client/storage/gdrive';

import { StorageKeys } from '@/utils/StorageKeys';

const GIS_SCRIPT_URL = 'https://accounts.google.com/gsi/client';
const USERINFO_URL = 'https://www.googleapis.com/oauth2/v3/userinfo';
const TOKEN_EXPIRY_SKEW_MS = 60_000;
const SILENT_REFRESH_TIMEOUT_MS = 8_000;

/** Minimal response shape returned by Google Identity Services token client. */
type GisTokenResponse = {
  access_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
};

/** Minimal error shape passed to GIS `error_callback`. */
type GisTokenError = {
  type?: string;
  message?: string;
};

/** Minimal GIS token client contract. */
type GisTokenClient = {
  requestAccessToken: (overrideConfig?: { prompt?: string; hint?: string }) => void;
};

/** Minimal global Google Identity Services shape injected by `gsi/client`. */
type GoogleGisGlobal = {
  accounts?: {
    oauth2?: {
      initTokenClient: (config: {
        client_id: string;
        scope: string;
        prompt?: string;
        hint?: string;
        callback: (response: GisTokenResponse) => void;
        error_callback?: (error: GisTokenError) => void;
      }) => GisTokenClient;
      revoke?: (token: string, done?: () => void) => void;
    };
  };
};

let gisLoadPromise: Promise<GoogleGisGlobal> | null = null;

/**
 * Lazily load the Google Identity Services script once and return `window.google`.
 */
function loadGisScript(): Promise<GoogleGisGlobal> {
  const existing = (window as { google?: GoogleGisGlobal }).google;
  if (existing?.accounts?.oauth2) {
    return Promise.resolve(existing);
  }
  if (gisLoadPromise) {
    return gisLoadPromise;
  }

  gisLoadPromise = new Promise<GoogleGisGlobal>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = GIS_SCRIPT_URL;
    script.async = true;
    script.defer = true;
    /**
     * Resolve once Google Identity Services finishes initializing on window.
     */
    script.onload = (): void => {
      const loaded = (window as { google?: GoogleGisGlobal }).google;
      if (loaded?.accounts?.oauth2) {
        resolve(loaded);
      } else {
        gisLoadPromise = null;
        reject(new Error('Google Identity Services загрузился без модуля OAuth2.'));
      }
    };
    /**
     * Reset cached promise on network/CSP failure so retries work.
     */
    script.onerror = (): void => {
      gisLoadPromise = null;
      reject(new Error('Не удалось загрузить Google Identity Services (проверь интернет или блокировщик).'));
    };
    document.head.appendChild(script);
  });

  return gisLoadPromise;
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
 * Browser-side Google OAuth 2.0 token provider backed by Google Identity Services.
 */
export class WebGDriveAuthProvider implements IGDriveAuthProvider {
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
   * Persist a user-supplied Google OAuth Web Client ID in local storage.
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
   * Return whether a non-expired Google OAuth access token is currently stored.
   */
  public async hasValidToken(): Promise<boolean> {
    return (await this.getAccessToken()) !== null;
  }

  /**
   * Open Google's interactive account selector and store the resulting access token and email.
   */
  public async signInInteractive(clientIdOverride?: string): Promise<GDriveTokenInfo> {
    if (clientIdOverride !== undefined) {
      await this.setClientId(clientIdOverride);
    }
    const clientId = await this.getClientId();
    if (!clientId) {
      throw new Error('Укажи Google OAuth Client ID перед подключением Google Диска.');
    }

    const google = await loadGisScript();
    const oauth2 = google.accounts?.oauth2;
    if (!oauth2) {
      throw new Error('Модуль Google OAuth2 недоступен.');
    }

    const tokenResponse = await new Promise<GisTokenResponse>((resolve, reject) => {
      const client = oauth2.initTokenClient({
        client_id: clientId,
        scope: GDRIVE_SCOPES.join(' '),
        prompt: 'select_account',
        /**
         * Forward the OAuth token or error payload.
         */
        callback: (response: GisTokenResponse): void => {
          if (response.error || !response.access_token) {
            reject(new Error(response.error_description ?? response.error ?? 'Авторизация Google отменена.'));
            return;
          }
          resolve(response);
        },
        /**
         * Forward popup closed/blocked errors cleanly.
         */
        error_callback: (error: GisTokenError): void => {
          reject(new Error(error.message ?? error.type ?? 'Окно авторизации Google было закрыто или заблокировано.'));
        },
      });
      client.requestAccessToken({ prompt: 'select_account' });
    });

    const accessToken = tokenResponse.access_token!;
    const expiresInMs = Math.max(60, tokenResponse.expires_in ?? 3600) * 1000;
    const expiresAt = Date.now() + expiresInMs;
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
    const storage = getPlatform().storage;
    const [token, expiry] = await Promise.all([
      storage.get<string>(StorageKeys.GDRIVE_ACCESS_TOKEN),
      storage.get<number>(StorageKeys.GDRIVE_TOKEN_EXPIRY),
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

    const emailHint = await this.getUserEmail();
    try {
      const google = await loadGisScript();
      const oauth2 = google.accounts?.oauth2;
      if (!oauth2) {
        return null;
      }

      const tokenResponse = await new Promise<GisTokenResponse | null>((resolve) => {
        let settled = false;
        /**
         * Resolve the silent refresh attempt at most once.
         */
        const finish = (value: GisTokenResponse | null): void => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve(value);
          }
        };

        const timer = setTimeout(() => finish(null), SILENT_REFRESH_TIMEOUT_MS);
        const client = oauth2.initTokenClient({
          client_id: clientId,
          scope: GDRIVE_SCOPES.join(' '),
          prompt: '',
          hint: emailHint ?? undefined,
          /**
           * Accept silent token refresh response.
           */
          callback: (response: GisTokenResponse): void => {
            finish(response.error || !response.access_token ? null : response);
          },
          /**
           * Treat blocked/interactive errors as requiring manual reconnect.
           */
          error_callback: (): void => {
            finish(null);
          },
        });
        client.requestAccessToken({ prompt: '', hint: emailHint ?? undefined });
      });

      if (!tokenResponse?.access_token) {
        return null;
      }

      const expiresAt = Date.now() + Math.max(60, tokenResponse.expires_in ?? 3600) * 1000;
      await getPlatform().storage.setMany([
        { key: StorageKeys.GDRIVE_ACCESS_TOKEN, value: tokenResponse.access_token },
        { key: StorageKeys.GDRIVE_TOKEN_EXPIRY, value: expiresAt },
      ]);
      return tokenResponse.access_token;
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
    const storage = getPlatform().storage;
    const token = await storage.get<string>(StorageKeys.GDRIVE_ACCESS_TOKEN);
    if (token) {
      const google = (window as { google?: GoogleGisGlobal }).google;
      google?.accounts?.oauth2?.revoke?.(token);
    }
    await storage.removeMany([
      StorageKeys.GDRIVE_ACCESS_TOKEN,
      StorageKeys.GDRIVE_TOKEN_EXPIRY,
      StorageKeys.GDRIVE_USER_EMAIL,
    ]);
  }
}

/** Singleton Google OAuth provider used by the web app platform and UI screens. */
export const webGDriveAuthProvider: WebGDriveAuthProvider = new WebGDriveAuthProvider();

/**
 * Create a {@link GDriveVaultBackend} connected to the browser Google OAuth provider.
 */
export function createWebGDriveBackend(): GDriveVaultBackend {
  return new GDriveVaultBackend(new GDriveHttpClient(webGDriveAuthProvider));
}
