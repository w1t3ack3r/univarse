import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Spec 0050: a spec may draw a component (the settings forms), as Next compiles it.
  esbuild: { jsx: 'automatic' },
  resolve: { alias: { '@': new URL('./src', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1') } },
  test: { include: ['src/**/*.spec.ts', 'e2e/**/*.spec.ts'], passWithNoTests: false },
});
