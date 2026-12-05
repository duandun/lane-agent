import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

import path from 'path';

const resolve = (dir: string) => path.resolve(import.meta.dirname, dir);

export default defineConfig({
  root: 'src/web',
  plugins: [react({ babel: { plugins: ['babel-plugin-react-compiler'] } }), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true,
  },
  resolve: {
    alias: {
      '@core': resolve('src/core'),
      '@web': resolve('src/web'),
      '@assets': resolve('src/assets'),
      '@lane/lane-protocol': resolve('../../packages/lane-protocol/src/index.ts'),
      '@lane/lane-client': resolve('../../packages/lane-client/src/index.ts'),
      '@lane/lane-view-api': resolve('../../packages/lane-view-api/src/index.ts'),
      '@lane/lane-views': resolve('../../packages/lane-views/src/index.ts'),
      '@lane/lane-plugin/lifecycle': resolve('../../packages/lane-plugin/src/lifecycle.ts'),
      '@lane/kernel': resolve('../../packages/kernel/src/index.ts'),
    },
  },
  build: {
    outDir: '../../dist',
    emptyOutDir: true,
  },
});
