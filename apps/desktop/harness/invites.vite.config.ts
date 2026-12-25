import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
// Invites harness (harness/invites-main.tsx, shot by harness/invites-shots.mjs).
//   INV_PORT=5257 npx vite --config harness/invites.vite.config.ts
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
export default defineConfig({
  root: app,
  cacheDir: path.join(os.tmpdir(), 'vite-invites'),
  plugins: [{
    name: 'harness-stubs',
    enforce: 'pre',
    resolveId: (id: string) => (id.startsWith('virtual:') ? '\0' + id : /\/useEncryptedAvatar$/.test(id) ? path.join(__dirname, 'invites-avatar-stub.ts')
      : /runtime\/rooms$/.test(id) ? path.join(__dirname, 'invites-rooms-stub.ts') : null),
    load: (id: string) => (id.startsWith('\0virtual:') ? 'export default null' : null),
  }, react()],
  optimizeDeps: { entries: ['harness/invites.html'] },
  server: { host: '127.0.0.1', port: Number(process.env.INV_PORT ?? 5257), strictPort: true, open: false },
  resolve: { alias: { '@cipherline/shared': path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') } },
})
