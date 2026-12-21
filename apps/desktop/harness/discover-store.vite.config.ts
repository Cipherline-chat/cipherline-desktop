// Discover tabs + Cipherline Store harness (apps-store S2, renders 01-02): the REAL DiscoverPane with its Servers, Apps
// and Bots tabs, the REAL app page, "Add to a server" list and bot store, over a stubbed API.
//   PORT=5497 npx vite --config harness/discover-store.vite.config.ts
//   OUT=<dir> node harness/discover-store-shots.mjs [scene ...]
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
const stubs = path.resolve(__dirname, 'discover-store-stubs.ts')
export default defineConfig({
  root: app,
  cacheDir: path.join(os.tmpdir(), `cipherline-discover-store-vite-cache-${process.env.TAG ?? 'x'}`),
  plugins: [react()],
  optimizeDeps: { entries: ['harness/discover-store.html'] },
  server: { host: '127.0.0.1', port: Number(process.env.PORT ?? 5497), strictPort: true, open: false, fs: { allow: ['..', '../..'] } },
  define: {
    'import.meta.env.VITE_APP_VERSION': JSON.stringify('0.1.11-harness'),
    'import.meta.env.VITE_BUILD_COMMIT': JSON.stringify('harness'),
  },
  resolve: { alias: [
    { find: /^(\.\.?\/)+contexts\/AuthContext$/, replacement: stubs },
    { find: /^(\.\.?\/)+contexts\/ToastContext$/, replacement: stubs },
    { find: /^(\.\.?\/)+contexts\/SubscriptionContext$/, replacement: stubs },
    { find: /^(\.\.?\/)+(utils\/)?secureLocalStore$/, replacement: stubs },
    { find: /^\.\/secureLocalStore$/, replacement: stubs },
    { find: /^(\.\.?\/)+utils\/apps\/appsApi$/, replacement: path.resolve(__dirname, 'apps-ui-api-stub.ts') },
    { find: /^\.\/appsApi$/, replacement: path.resolve(__dirname, 'apps-ui-api-stub.ts') },
    { find: /^(\.\.?\/)+hooks\/useEncryptedAvatar$/, replacement: path.resolve(__dirname, 'discovery-avatar-stub.ts') },
    { find: /^(\.\.?\/)+hooks\/useAttachments$/, replacement: path.resolve(__dirname, 'server-dialogs-attachments-stub.ts') },
    { find: '@cipherline/shared', replacement: process.env.SHARED_INDEX ?? path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
