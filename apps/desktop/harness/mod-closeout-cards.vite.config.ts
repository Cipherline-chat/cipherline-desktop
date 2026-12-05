// Card images + card role-menu buttons QA harness (real components, network stubbed).
//   npx vite --config harness/mod-closeout-cards.vite.config.ts      (serves :5393)
//   flock /tmp/claude-1001/chrome.lock node harness/mod-closeout-cards-shots.mjs     (env: OUT=<dir> LABEL=<sub dir> SIZES=... THEMES=... KEEP=all)
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
const stubs = path.resolve(__dirname, 'dialogs-wave3-stubs.ts')
const closeout = path.resolve(__dirname, 'mod-closeout-cards-stubs.ts')
export default defineConfig({
  root: app,
  cacheDir: path.join(os.tmpdir(), `cipherline-mod-closeout-cards-vite-cache-${process.env.TAG ?? 'cc'}`),
  plugins: [react()],
  optimizeDeps: { entries: ['harness/mod-closeout-cards.html'] },
  server: { host: '127.0.0.1', port: Number(process.env.PORT ?? 5393), strictPort: true, open: false },
  define: {
    'import.meta.env.VITE_APP_VERSION': JSON.stringify('1.0.23-harness'),
    'import.meta.env.VITE_BUILD_COMMIT': JSON.stringify('harness'),
  },
  resolve: { alias: [
    { find: /^(\.\.?\/)+contexts\/AuthContext$/, replacement: stubs },
    { find: /^(\.\.?\/)+contexts\/ToastContext$/, replacement: stubs },
    { find: /^(\.\.?\/)+contexts\/SubscriptionContext$/, replacement: stubs },
    { find: /^(\.\.?\/)+(utils\/)?secureLocalStore$/, replacement: stubs },
    { find: /^(\.\.?\/)+utils\/explicitBlur\/client$/, replacement: closeout },
    { find: /^(\.\.?\/)+utils\/attachmentDownload$/, replacement: closeout },
    { find: /^(\.\.?\/)+hooks\/useEncryptedAvatar$/, replacement: path.resolve(__dirname, 'server-banner-avatar-stub.ts') },
    { find: /^(\.\.?\/)+hooks\/useAttachments$/, replacement: path.resolve(__dirname, 'server-dialogs-attachments-stub.ts') },
    { find: '@cipherline/shared', replacement: process.env.SHARED_INDEX ?? path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
