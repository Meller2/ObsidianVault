import { ThemeColors as SharedColors } from '@aliasvault/models/colors';

/**
 * The colors used in the app, per color scheme. The shared theme colors come from core/assets/colors/palette.json,
 * the keys below them are specific to the React Native app.
 */
export const Colors = {
  light: {
    ...SharedColors.light,
    primary: '#4f46e5',
    white: '#ffffff',
    errorBackground: '#f8d7da',
    errorBorder: '#f1aeb5',
    errorText: '#842029',
    tint: '#4f46e5',
    tabIconDefault: SharedColors.light.icon,
    tabIconSelected: '#4f46e5',
    headerBackgroundAndroid: SharedColors.light.background,
    headerBackgroundIos: 'rgba(255, 255, 255, 0.7)',
    headerBorder: '#eae9eb',
    tabBarBackground: '#fff',
    loginHeader: '#e0e7ff',
    greenBackground: '#22c55e',
    skeleton: 'rgba(98, 98, 98, 0.33)',
    red: '#ff0000',
    black: '#000000',
    modalBackground: 'rgba(75, 85, 99, 0.6)',
    modalSurface: SharedColors.light.background,
    modalSurfaceRaised: SharedColors.light.elevatedBackground,
    refreshControlTint: '#6366f1',
  },
  dark: {
    ...SharedColors.dark,
    primary: '#6366f1',
    background: '#0b0f19',
    white: '#ffffff',
    errorBackground: '#3d1a1e',
    errorBorder: '#9c2530',
    errorText: '#fae1e3',
    tint: '#6366f1',
    tabIconDefault: SharedColors.dark.icon,
    tabIconSelected: '#818cf8',
    headerBackgroundAndroid: '#0b0f19',
    headerBackgroundIos: 'rgba(11, 15, 25, 0.6)',
    headerBorder: '#1f2937',
    tabBarBackground: '#0b0f19',
    loginHeader: '#1e1b4b',
    greenBackground: '#22c55e',
    skeleton: 'rgba(255, 255, 255, 0.2)',
    red: '#ff0000',
    black: '#000000',
    modalBackground: 'rgba(0, 0, 0, 0.7)',
    modalSurface: '#111827',
    modalSurfaceRaised: SharedColors.dark.elevatedBackground,
    refreshControlTint: '#818cf8',
  },
} as const;

// Export the type for TypeScript support
export type ThemeColors = typeof Colors.light;
