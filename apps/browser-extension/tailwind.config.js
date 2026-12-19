import aliasvaultColors from "../../core/models/src/colors/tailwind-preset.cjs";

/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./src/**/*.{js,jsx,ts,tsx,html}",
    // Test fixtures are not shipped, so strip out of CSS.
    "!./src/**/__tests__/**"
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
    },
  },
  plugins: [],
}