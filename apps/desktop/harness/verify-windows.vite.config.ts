// The two windows Cipherline itself draws for the Verification app: what the set-up helper will change, and what written answers send.
//   npx vite --config harness/verify-windows.vite.config.ts      (serves :5417)
//   node harness/verify-windows-shots.mjs                        (env: OUT=<dir>)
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
  cacheDir: path.join(os.tmpdir(), `cipherline-verify-windows-vite-cache-${process.env.TAG ?? 'x'}`),
  plugins: [react()],
  optimizeDeps: { entries: ['harness/verify-windows.html'] },
  server: { host: '127.0.0.1', port: Number(process.env.PORT ?? 5417), strictPort: true, open: false, fs: { allow: [path.resolve(app, '..', '..')] } },
  define: {
    'import.meta.env.VITE_APP_VERSION': JSON.stringify('0.2.5-harness'),
    'import.meta.env.VITE_BUILD_COMMIT': JSON.stringify('harness'),
  },
  resolve: { alias: [
    { find: /^(\.\.?\/)+contexts\/AuthContext$/, replacement: stubs },
    { find: /^(\.\.?\/)+contexts\/ToastContext$/, replacement: stubs },
    { find: /^(\.\.?\/)+contexts\/SubscriptionContext$/, replacement: stubs },
    { find: /^(\.\.?\/)+(utils\/)?secureLocalStore$/, replacement: stubs },
    { find: '@cipherline/shared', replacement: process.env.SHARED_INDEX ?? path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
