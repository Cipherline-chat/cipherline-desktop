// Production build of the explicit-image classifier benchmark page (real worker chunk, real bundled model).
//   npx vite build --config harness/explicit-bench.vite.config.ts      (outDir: $OUT_DIR, default /tmp/explicit-bench-dist)
// Served and driven by harness/explicit-bench.mjs, which also reports the worker chunk's size.
import { defineConfig } from 'vite'
import * as path from 'path'
import { fileURLToPath } from 'url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
export default defineConfig({
  root: app,
  base: './',
  publicDir: process.env.PUBLIC_DIR ?? path.resolve(app, 'public'), // the runner points this at a dir holding only nsfw/
  build: {
    outDir: process.env.OUT_DIR ?? '/tmp/explicit-bench-dist',
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: { input: path.resolve(__dirname, 'explicit-bench.html') },
  },
  esbuild: { charset: 'ascii' },
  resolve: { alias: [
    { find: '@cipherline/shared', replacement: path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
