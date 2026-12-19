import aliasvaultColors from '../../core/models/src/colors/tailwind-preset.cjs';

/** @type {import('tailwindcss').Config} */
export default {
  content: [
    './index.html',
    './src/**/*.{js,jsx,ts,tsx,html}',
  ],
  presets: [aliasvaultColors],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        primary: {
          '900': '#312e81',
          '800': '#3730a3',
          '700': '#4338ca',
          '600': '#4f46e5',
          '500': '#6366f1',
          '400': '#818cf8',
          '300': '#a5b4fc',
          '200': '#c7d2fe',
          '100': '#e0e7ff',
          '50': '#eef2ff',
        },
      },
      fontFamily: {
        'sans': ['Inter', 'ui-sans-serif', 'system-ui', '-apple-system', 'system-ui', 'Segoe UI', 'Roboto', 'Helvetica Neue', 'Arial', 'Noto Sans', 'sans-serif', 'Apple Color Emoji', 'Segoe UI Emoji', 'Segoe UI Symbol', 'Noto Color Emoji'],
        'body': ['Inter', 'ui-sans-serif', 'system-ui', '-apple-system', 'system-ui', 'Segoe UI', 'Roboto', 'Helvetica Neue', 'Arial', 'Noto Sans', 'sans-serif', 'Apple Color Emoji', 'Segoe UI Emoji', 'Segoe UI Symbol', 'Noto Color Emoji'],
        'mono': ['ui-monospace', 'SFMono-Regular', 'Menlo', 'Monaco', 'Consolas', 'Liberation Mono', 'Courier New', 'monospace'],
      },
      transitionProperty: {
        'width': 'width',
      },
      animation: {
        'drop-slot': 'drop-slot 150ms ease-out',
      },
      keyframes: {
        'drop-slot': {
          'from': { opacity: '0', transform: 'scaleY(0.6)' },
          'to': { opacity: '1', transform: 'scaleY(1)' },
        },
      },
    },
  },
  plugins: [],
};
