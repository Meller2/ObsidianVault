/**
 * Runtime feature flags for the web app.
 *
 * Email aliases are disabled by default for the v1 password-manager focus; set `VITE_ENABLE_EMAIL_ALIASES=true`
 * when running against a self-hosted AliasVault server with SMTP configured.
 */
export const ENABLE_EMAIL_ALIASES: boolean = import.meta.env.VITE_ENABLE_EMAIL_ALIASES === 'true';
