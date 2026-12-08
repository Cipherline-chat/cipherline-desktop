// Month One harness (harness/month-one-main.tsx, shots: month-one-shots.mjs).
//   npx vite --config harness/month-one.vite.config.ts      (serves :5631)
//   node harness/month-one-shots.mjs                        (env: OUT=<dir> BASE=... PW_CHROMIUM_EXE=...)
// Every API call is answered in-page by a mock axios adapter (month-one-main.tsx);
// avatars/banners are stubbed (month-one-stubs.tsx) so nothing is downloaded or decrypted.
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
export default defineConfig({
  root: app,
  base: process.env.MO1_BASE ?? '/',
  cacheDir: process.env.MO1_CACHE ?? path.join(os.tmpdir(), 'vite-month-one-harness'),
  plugins: [react()],
  server: { host: '127.0.0.1', port: Number(process.env.MO1_PORT ?? 5631), strictPort: true, open: false },
  build: { outDir: process.env.MO1_OUT ?? path.join(os.tmpdir(), 'month-one-harness-dist'), emptyOutDir: true, rollupOptions: { input: path.resolve(__dirname, 'month-one.html') } },
  resolve: { alias: [
    { find: /^(\.\.?\/)+EncryptedAvatar$/, replacement: path.resolve(__dirname, 'month-one-stubs.tsx') },
    { find: /^(\.\.?\/)+Banner$/, replacement: path.resolve(__dirname, 'month-one-stubs.tsx') },
    { find: '@cipherline/shared', replacement: path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
