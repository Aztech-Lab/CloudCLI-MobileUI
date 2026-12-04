import { borderRadius, fontFamily, paletteColors, pulseAnimation, ringColor, themeTokensPlugin, transitionDuration, transitionTimingFunction } from './tailwind.tokens.js';

/** @type {import('tailwindcss').Config} */
export default {
  darkMode: ["class"],
  // hover: styles only where a pointer can hover. On a phone a tap otherwise
  // leaves the hover background stuck on the button until something else is
  // tapped (Tailwind 4 does this by default).
  future: { hoverOnlyWhenSupported: true },
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  // [local] Content scanning reads every word of the source as a possible class,
  // and every class in index.css's @layer rules answers to variants and the !
  // modifier. Negations in code (`!user`, `!error`, `!container`) therefore made
  // Tailwind emit "important" copies of the mobile @media block in which every
  // selector without that class was dropped: about 5 KB of rules with empty
  // selectors, which esbuild reports as CSS syntax errors. None of these is a
  // class anywhere in the app. src/shared/tests/tailwindOutput.test.ts keeps
  // the output free of such rules.
  blocklist: ["!user", "!error", "!container"],
  theme: {
    container: {
      center: true,
      padding: "2rem",
      screens: {
        "2xl": "1400px",
      },
    },
    extend: {
      // [local] `touch:` — a touch screen without hover (the phone, the unfolded Duo).
      screens: {
        touch: { raw: '(hover: none) and (pointer: coarse)' },
      },
      // [local] Fonts, palette colours and radii read CSS variables whose defaults are
      // the previous values (tailwind.tokens.js), so themes can override them.
      fontFamily,
      colors: {
        ...paletteColors,
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        primary: {
          DEFAULT: "hsl(var(--primary))",
          foreground: "hsl(var(--primary-foreground))",
        },
        secondary: {
          DEFAULT: "hsl(var(--secondary))",
          foreground: "hsl(var(--secondary-foreground))",
        },
        destructive: {
          DEFAULT: "hsl(var(--destructive))",
          foreground: "hsl(var(--destructive-foreground))",
        },
        muted: {
          DEFAULT: "hsl(var(--muted))",
          foreground: "hsl(var(--muted-foreground))",
        },
        accent: {
          DEFAULT: "hsl(var(--accent))",
          foreground: "hsl(var(--accent-foreground))",
        },
        popover: {
          DEFAULT: "hsl(var(--popover))",
          foreground: "hsl(var(--popover-foreground))",
        },
        card: {
          DEFAULT: "hsl(var(--card))",
          foreground: "hsl(var(--card-foreground))",
        },
      },
      borderRadius,
      ringColor,
      transitionDuration,
      transitionTimingFunction,
      spacing: {
        'safe-area-inset-bottom': 'env(safe-area-inset-bottom)',
        'mobile-nav': 'var(--mobile-nav-total)',
      },
      keyframes: {
        'dialog-overlay-show': {
          from: { opacity: '0' },
          to: { opacity: '1' },
        },
        'dialog-content-show': {
          from: { opacity: '0', transform: 'translate(-50%, -48%) scale(0.96)' },
          to: { opacity: '1', transform: 'translate(-50%, -50%) scale(1)' },
        },
        'bottom-sheet-content-show': {
          from: { opacity: '0', transform: 'translateY(100%)' },
          to: { opacity: '1', transform: 'translateY(0)' },
        },
        'upload-reveal': {
          from: { opacity: '0' },
          to: { opacity: '1' },
        },
      },
      animation: {
        pulse: pulseAnimation,
        'dialog-overlay-show': 'dialog-overlay-show 150ms ease-out',
        'dialog-content-show': 'dialog-content-show 150ms ease-out',
        'bottom-sheet-content-show': 'bottom-sheet-content-show 220ms cubic-bezier(0.22, 1, 0.36, 1)',
        // [local] An attachment's upload progress fades in only if the upload
        // is still running after 300 ms, so a quick upload never flashes it.
        'upload-reveal': 'upload-reveal 160ms ease-out 300ms both',
      },
    },
  },
  plugins: [require('@tailwindcss/typography'), themeTokensPlugin],
}
