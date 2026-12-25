// The invite dialog and the live room card (harness/invite-room-main.tsx, shot by harness/invite-room-shots.mjs):
// the REAL components; REST (axios adapter), the platform host and avatar decryption are faked.
//   INV_PORT=5497 npx vite --config harness/invite-room.vite.config.ts
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
export default defineConfig({
  root: app,
  cacheDir: process.env.INV_CACHE ?? path.join(os.tmpdir(), 'vite-invite-room-harness'),
  plugins: [react()],
  optimizeDeps: { entries: ['harness/invite-room.html'] },
  server: { host: '127.0.0.1', port: Number(process.env.INV_PORT ?? 5497), strictPort: true, open: false },
  resolve: { alias: [
    { find: /^(\.\.?\/)+hooks\/useEncryptedAvatar$/, replacement: path.resolve(__dirname, 'invite-room-avatar-stub.ts') },
    { find: '@cipherline/shared', replacement: path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
