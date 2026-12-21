// Server-banner switch bench: the REAL ServerIcon + useEncryptedAvatar + attachmentCache (IndexedDB) + crypto, against a
// stubbed network (RTT) and a stubbed blob-cache key.  npx vite --config harness/server-banner-switch.vite.config.ts (:5391)
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
export default defineConfig({
  root: app,
  cacheDir: path.join(os.tmpdir(), `cipherline-banner-switch-vite-${process.env.TAG ?? 'x'}`),
  plugins: [react()],
  optimizeDeps: { entries: ['harness/server-banner-switch.html'] },
  server: { host: '127.0.0.1', port: Number(process.env.PORT ?? 5391), strictPort: true, open: false, fs: { strict: false } },
  define: { 'import.meta.env.VITE_APP_VERSION': JSON.stringify('harness'), 'import.meta.env.VITE_BUILD_COMMIT': JSON.stringify('harness') },
  resolve: { alias: [{ find: '@cipherline/shared', replacement: path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') }] },
})
