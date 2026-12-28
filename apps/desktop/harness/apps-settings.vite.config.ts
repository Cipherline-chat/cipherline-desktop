// Server Settings → Apps and bots → Apps harness (apps-store S1): the REAL ServerSettingsModal on the Apps page over a stubbed API.
//   PORT=5483 npx vite --config harness/apps-settings.vite.config.ts
//   OUT=<dir> node harness/apps-settings-shots.mjs
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
const stubs = path.resolve(__dirname, 'dialogs-wave3-stubs.ts')
export default defineConfig({
  root: app,
  cacheDir: path.join(os.tmpdir(), `cipherline-apps-settings-vite-cache-${process.env.TAG ?? 'x'}`),
  plugins: [react()],
  optimizeDeps: { entries: ['harness/apps-settings.html'] },
  server: { host: '127.0.0.1', port: Number(process.env.PORT ?? 5483), strictPort: true, open: false, fs: { allow: ['..', '../..'] } },
  define: {
    'import.meta.env.VITE_APP_VERSION': JSON.stringify('0.1.10-harness'),
    'import.meta.env.VITE_BUILD_COMMIT': JSON.stringify('harness'),
  },
  resolve: { alias: [
    { find: /^(\.\.?\/)+contexts\/AuthContext$/, replacement: stubs },
    { find: /^(\.\.?\/)+contexts\/ToastContext$/, replacement: stubs },
    { find: /^(\.\.?\/)+contexts\/SubscriptionContext$/, replacement: stubs },
    { find: /^(\.\.?\/)+(utils\/)?secureLocalStore$/, replacement: stubs },
    { find: /^(\.\.?\/)+hooks\/useEncryptedAvatar$/, replacement: path.resolve(__dirname, 'server-banner-avatar-stub.ts') },
    { find: /^(\.\.?\/)+hooks\/useAttachments$/, replacement: path.resolve(__dirname, 'server-dialogs-attachments-stub.ts') },
    { find: /^(\.\.?\/)+utils\/apps\/appsApi$/, replacement: path.resolve(__dirname, 'apps-ui-api-stub.ts') },
    { find: /^\.\/appsApi$/, replacement: path.resolve(__dirname, 'apps-ui-api-stub.ts') },
    { find: '@cipherline/shared', replacement: process.env.SHARED_INDEX ?? path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
