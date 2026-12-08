import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['studio/test/**/*.test.ts'],
    reporters: ['default'],
    testTimeout: 20_000,
  },
});
