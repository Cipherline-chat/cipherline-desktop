// Built page of the call pop-out harness: OUT_DIR=<dir> node harness/call-popout-run.mjs builds and drives it.
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { whatsNewPlugin } from '../vite-plugin-whats-new'
import { rnnoiseWorkletPlugin } from '../vite-plugin-rnnoise-worklet'
import * as path from 'path'
import { fileURLToPath } from 'url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
export default defineConfig({
  root: __dirname, base: './', logLevel: 'warn',
  plugins: [rnnoiseWorkletPlugin({ fromDir: app }), whatsNewPlugin(), react()],
  worker: { format: 'es' },
  build: { outDir: process.env.OUT_DIR, emptyOutDir: true, target: 'es2022', minify: false, rollupOptions: { input: path.join(__dirname, 'call-popout.html') } },
  define: { 'import.meta.env.VITE_APP_VERSION': JSON.stringify('0.0.0-harness'), 'import.meta.env.VITE_BUILD_COMMIT': JSON.stringify('harness') },
  resolve: { alias: [
    { find: /^(\.\.?\/)+contexts\/AuthContext$/, replacement: path.resolve(__dirname, 'friends-narrow-auth-stub.ts') },
    { find: /^(\.\.?\/)+contexts\/SubscriptionContext$/, replacement: path.resolve(__dirname, 'share-notes-subscription-stub.ts') },
    { find: /^(\.\.?\/)+hooks\/useEncryptedAvatar$/, replacement: path.resolve(__dirname, 'friends-narrow-avatar-stub.ts') },
    { find: /^(\.\.?\/)+utils\/secureLocalStore$/, replacement: path.resolve(__dirname, 'share-hold-store-stub.ts') },
    { find: 'mammoth', replacement: 'mammoth/mammoth.browser.min.js' },
    { find: 'exceljs', replacement: 'exceljs/dist/exceljs.min.js' },
    { find: '@cipherline/shared', replacement: path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
