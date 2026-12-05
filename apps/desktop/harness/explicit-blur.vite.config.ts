// Explicit-image comfort filter QA harness: the REAL blur / reveal / upload-warning / settings components in an app-like
// frame, with the classifier's VERDICT seeded as explicit on a harmless generated stand-in picture (no model, no real imagery).
//   npx vite --config harness/explicit-blur.vite.config.ts      (serves :5373)
//   node harness/explicit-blur-shots.mjs                        (env: OUT=<dir> LABEL=<x> SIZES=... THEMES=...)
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
const stubs = path.resolve(__dirname, 'dialogs-wave3-stubs.ts')
const avatarStub = path.resolve(__dirname, 'explicit-blur-stubs.ts')
export default defineConfig({
  root: app,
  cacheDir: path.join(os.tmpdir(), `cipherline-explicit-blur-vite-cache-${process.env.TAG ?? 'x'}`),
  plugins: [react()],
  optimizeDeps: { entries: ['harness/explicit-blur.html'] },
  server: { host: '127.0.0.1', port: Number(process.env.PORT ?? 5373), strictPort: true, open: false, fs: { allow: ['..', '../..'] } },
  define: {
    'import.meta.env.VITE_APP_VERSION': JSON.stringify('1.0.23-harness'),
    'import.meta.env.VITE_BUILD_COMMIT': JSON.stringify('harness'),
  },
  resolve: { alias: [
    { find: /^(\.\.?\/)+contexts\/AuthContext$/, replacement: stubs },
    { find: /^(\.\.?\/)+contexts\/ToastContext$/, replacement: stubs },
    { find: /^(\.\.?\/)+contexts\/SubscriptionContext$/, replacement: stubs },
    { find: /^(\.\.?\/)+(utils\/)?secureLocalStore$/, replacement: stubs },
    { find: /^(\.\.?\/)+(hooks\/)?useEncryptedAvatar$/, replacement: avatarStub },
    { find: '@cipherline/shared', replacement: process.env.SHARED_INDEX ?? path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
