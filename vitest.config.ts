import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

// 与 apps/web/vite.config.ts 的别名保持一致，测试里可以直接 import @core/*。
const alias = (dir: string) => resolve(import.meta.dirname, dir);

export default defineConfig({
  test: {
    globalSetup: ['./vitest.globalSetup.ts'],
  },
  resolve: {
    alias: {
      '@core': alias('apps/web/src/core'),
      '@web': alias('apps/web/src/web'),
      '@assets': alias('apps/web/src/assets'),
      '@lane/lane-protocol': alias('packages/lane-protocol/src/index.ts'),
      '@lane/kernel': alias('packages/kernel/src/index.ts'),
      '@lane/lane-client': alias('packages/lane-client/src/index.ts'),
      '@lane/lane-view-api': alias('packages/lane-view-api/src/index.ts'),
      '@lane/lane-views': alias('packages/lane-views/src/index.ts'),
      '@lane/lane-plugin/lifecycle': alias('packages/lane-plugin/src/lifecycle.ts'),
      '@lane/lane-plugin': alias('packages/lane-plugin/src/index.ts'),
    },
  },
});
