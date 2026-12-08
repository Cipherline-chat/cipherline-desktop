// Production build of the sticker-send timing page. See sticker-send-bench.mjs.
import { defineConfig } from 'vite'
import * as path from 'path'
import { fileURLToPath } from 'url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
export default defineConfig({
  root: app,
  base: './',
  publicDir: process.env.PUBLIC_DIR ?? path.resolve(app, 'public'),
  build: {
    outDir: process.env.OUT_DIR ?? '/tmp/sticker-send-bench-dist',
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: { input: path.resolve(__dirname, 'sticker-send-bench.html') },
  },
  esbuild: { charset: 'ascii' },
  resolve: { alias: [
    { find: '@cipherline/shared', replacement: path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
