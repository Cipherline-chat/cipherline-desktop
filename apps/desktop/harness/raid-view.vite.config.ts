// Live raid view harness: the REAL RaidView (components/modmode) over an app-like backdrop, network stubbed, a raid simulated
// through the real tap (the same calls Dashboard / useRealtime make).
//   npx vite --config harness/raid-view.vite.config.ts      (serves :5379)
//   node harness/raid-view-shots.mjs                        (env: OUT=<dir> SIZES=... THEMES=...)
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
  cacheDir: path.join(os.tmpdir(), `cipherline-raid-view-vite-cache-${process.env.TAG ?? 'x'}`),
  plugins: [react()],
  optimizeDeps: { entries: ['harness/raid-view.html'] },
  server: { host: '127.0.0.1', port: Number(process.env.PORT ?? 5379), strictPort: true, open: false },
  define: {
    'import.meta.env.VITE_APP_VERSION': JSON.stringify('0.1.3-harness'),
    'import.meta.env.VITE_BUILD_COMMIT': JSON.stringify('harness'),
  },
  resolve: { alias: [
    { find: /^(\.\.?\/)+contexts\/AuthContext$/, replacement: stubs },
    { find: /^(\.\.?\/)+contexts\/ToastContext$/, replacement: stubs },
    { find: /^(\.\.?\/)+contexts\/SubscriptionContext$/, replacement: stubs },
    { find: /^(\.\.?\/)+(utils\/)?secureLocalStore$/, replacement: stubs },
    { find: /^(\.\.?\/)+hooks\/useEncryptedAvatar$/, replacement: path.resolve(__dirname, 'server-banner-avatar-stub.ts') },
    { find: /^(\.\.?\/)+hooks\/useAttachments$/, replacement: path.resolve(__dirname, 'server-dialogs-attachments-stub.ts') },
    { find: '@cipherline/shared', replacement: process.env.SHARED_INDEX ?? path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
