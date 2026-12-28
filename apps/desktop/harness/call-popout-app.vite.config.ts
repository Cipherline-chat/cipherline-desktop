// The whole call in the app's own frame (harness/call-popout-app-main.tsx), plus the page that plays the other people.
//   node harness/call-popout-run.mjs <out dir> --app
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { whatsNewPlugin } from '../vite-plugin-whats-new'
import { rnnoiseWorkletPlugin } from '../vite-plugin-rnnoise-worklet'
import * as path from 'path'
import { fileURLToPath } from 'url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
/** Profile pictures are drawn here instead of downloaded. */
const pictures = (): Plugin => ({
  name: 'call-popout-app-pictures', enforce: 'pre',
  load: (id) => (id.split('?')[0].endsWith('/src/components/EncryptedAvatar.tsx') ? `export { EncryptedAvatar, AVATAR_LOAD_AHEAD } from ${JSON.stringify(path.join(__dirname, 'calls-as-channels-avatar.tsx'))}` : null),
})
export default defineConfig({
  root: __dirname, base: './', logLevel: 'warn',
  plugins: [pictures(), rnnoiseWorkletPlugin({ fromDir: app }), whatsNewPlugin(), react()],
  worker: { format: 'es' },
  build: { outDir: process.env.OUT_DIR, emptyOutDir: true, target: 'es2022', minify: false, rollupOptions: { input: [path.join(__dirname, 'call-popout.html'), path.join(__dirname, 'call-popout-app.html')] } },
  define: { 'import.meta.env.VITE_APP_VERSION': JSON.stringify('0.0.0-harness'), 'import.meta.env.VITE_BUILD_COMMIT': JSON.stringify('harness') },
  resolve: { alias: [
    { find: /^(\.\.?\/)+(contexts\/)?AuthContext$/, replacement: path.resolve(__dirname, 'window-sizes-stubs.ts') },
    { find: /^(\.\.?\/)+(contexts\/)?SubscriptionContext$/, replacement: path.resolve(__dirname, 'window-sizes-stubs.ts') },
    { find: 'mammoth', replacement: 'mammoth/mammoth.browser.min.js' },
    { find: 'exceljs', replacement: 'exceljs/dist/exceljs.min.js' },
    { find: '@cipherline/shared', replacement: path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
