import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // SWC emits the decorator metadata Nest's dependency injection needs.
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    globalSetup: './test/global-setup.ts',
    setupFiles: ['reflect-metadata'],
    testTimeout: 15_000,
    hookTimeout: 30_000,
  },
});
