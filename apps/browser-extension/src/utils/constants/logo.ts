/**
 * ObsidianVault logo SVG constants for use across the extension.
 * Preserves per-facet crystal shading read from src/assets/logo.svg.
 */

import logoSvg from '@/assets/logo.svg?raw';

export type LogoMarkPath = {
  d: string;
  fill: string;
};

/** Parsed crystal keyhole paths with their individual fill colors (viewBox 0 0 500 500). */
export const LOGO_MARK_PATHS: readonly LogoMarkPath[] = Array.from(
  logoSvg.matchAll(/<path[^>]*d="([^"]+)"[^>]*fill="(#[0-9A-Fa-f]{3,8})"[^>]*\/?>|<path[^>]*fill="(#[0-9A-Fa-f]{3,8})"[^>]*d="([^"]+)"[^>]*\/?>/g),
  (m) => ({ d: m[1] ?? m[4], fill: m[2] ?? m[3] }),
);

/** Primary highlight color for legacy single-color callers. */
export const LOGO_COLOR = LOGO_MARK_PATHS[0]?.fill ?? '#D5DBE2';

/** Individual path data for the logo mark (viewBox 0 0 500 500). */
export const LOGO_MARK_PATH_DATA: readonly string[] = LOGO_MARK_PATHS.map((p) => p.d);

/** Logo mark SVG paths as raw HTML string (without container SVG). */
export const LOGO_MARK_PATHS_HTML = LOGO_MARK_PATHS
  .map((p) => `<path d="${p.d}" fill="${p.fill}"/>`)
  .join('\n');

/** Complete logo mark SVG with 500x500 viewBox. */
export const LOGO_MARK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 500" fill="none">${LOGO_MARK_PATHS_HTML}</svg>`;

/**
 * Get logo mark SVG with custom dimensions.
 * @param width - Width in pixels
 * @param height - Height in pixels
 */
export function getLogoMarkSvg(width: number, height: number): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 500 500" fill="none">${LOGO_MARK_PATHS_HTML}</svg>`;
}
