/**
 * Host-supplied Google OAuth token provider consumed by {@link GDriveHttpClient}.
 */

/**
 * OAuth token metadata returned by a Google sign-in flow.
 */
export type GDriveTokenInfo = {
  /** OAuth 2.0 Bearer access token scoped to `drive.appdata`. */
  accessToken: string;
  /** Optional Unix timestamp in milliseconds when the access token expires. */
  expiresAt?: number;
  /** Optional email address of the signed-in Google account. */
  email?: string;
};

/**
 * Abstraction for obtaining and refreshing Google OAuth access tokens across Web, extensions, and Android.
 */
export interface IGDriveAuthProvider {
  /**
   * Return the current Google OAuth access token, or null when the user is signed out.
   */
  getAccessToken(): Promise<string | null>;

  /**
   * Attempt a silent token refresh (no user prompt). Returns the new access token or null if re-authentication is needed.
   */
  refreshAccessToken(): Promise<string | null>;

  /**
   * Return the connected Google account email if known.
   */
  getUserEmail(): Promise<string | null>;

  /**
   * Sign out and clear persisted Google OAuth tokens.
   */
  signOut(): Promise<void>;
}
