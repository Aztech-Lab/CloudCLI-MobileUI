import { fileURLToPath, URL } from 'node:url';
import { configDefaults, defineConfig } from 'vitest/config';

// Two projects, chosen by file name (docs/fork/TESTING.md):
//   *.test.ts                  plain Node, no setup file
//   *.test.tsx, *.dom.test.ts  jsdom, with vitest.setup.ts
// Every file still runs in its own process. A jsdom file pays for loading jsdom
// and Testing Library in that process, several seconds each on this repo's disk,
// so a test that needs no DOM must not ask for one. A DOM test left in a plain
// .test.ts fails loudly ("localStorage is not defined") instead of passing slowly.
export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@shared': fileURLToPath(new URL('./shared', import.meta.url)),
    },
  },
  define: {
    __APP_VERSION__: JSON.stringify('0.0.0-test'),
  },
  test: {
    // Pinned so the suite does not silently change shape with a developer's
    // local .env — this workspace has VITE_IS_PLATFORM=true, CI has no .env at
    // all, and the flag decides whether the app authenticates with a bearer
    // token. The tests that care stub it per case and assert both modes.
    env: {
      VITE_IS_PLATFORM: 'false',
    },
    restoreMocks: true,
    projects: [
      {
        extends: true,
        test: {
          name: 'node',
          environment: 'node',
          include: ['src/**/*.test.ts'],
          exclude: [...configDefaults.exclude, 'src/**/*.dom.test.ts'],
        },
      },
      {
        extends: true,
        test: {
          // The hook and component tests rely on real effects, DOM events and
          // localStorage, none of which run under react-dom/server.
          name: 'dom',
          environment: 'jsdom',
          setupFiles: ['./vitest.setup.ts'],
          include: ['src/**/*.test.tsx', 'src/**/*.dom.test.ts'],
        },
      },
    ],
  },
});
