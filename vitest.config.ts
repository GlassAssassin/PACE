import { defineConfig } from 'vitest/config';

// Web tests opt into a DOM with a `// @vitest-environment happy-dom` comment at the top of the file.
export default defineConfig({
  test: {
    include: ['packages/**/src/**/*.test.ts', 'apps/server/src/**/*.test.ts', 'apps/web/src/**/*.test.{ts,tsx}', 'apps/desktop/src/**/*.test.ts'],
    testTimeout: 20000,
  },
});
