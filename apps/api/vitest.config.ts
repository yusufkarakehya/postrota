import swc from 'unplugin-swc';
import { configDefaults, defineConfig } from 'vitest/config';

const SYSTEM_EMAIL = 'test/system-email.test.ts';

export default defineConfig({
  // SWC emits the decorator metadata Nest's dependency injection needs.
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    globalSetup: './test/global-setup.ts',
    setupFiles: ['reflect-metadata'],
    testTimeout: 15_000,
    hookTimeout: 30_000,
    projects: [
      {
        extends: true,
        test: {
          name: 'api',
          exclude: [...configDefaults.exclude, SYSTEM_EMAIL],
          sequence: { groupOrder: 0 },
        },
      },
      // Changes how everybody logs in, so nothing else may run at the same time.
      {
        extends: true,
        test: { name: 'system', include: [SYSTEM_EMAIL], sequence: { groupOrder: 1 } },
      },
    ],
  },
});
