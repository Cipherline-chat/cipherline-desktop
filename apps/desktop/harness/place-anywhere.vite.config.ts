// Channel list "place anywhere" harness (harness/place-anywhere-main.tsx, shot by harness/place-anywhere-shots.mjs):
// the REAL ServerChannelList in a Dashboard-shaped left pane, fake API in-page.
//   PA_PORT=5471 npx vite --config harness/place-anywhere.vite.config.ts
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
export default defineConfig({
  root: app,
  // never the (shared, symlinked) node_modules
  cacheDir: process.env.PA_CACHE ?? path.join(os.tmpdir(), 'vite-place-anywhere'),
  plugins: [react()],
  server: { host: '127.0.0.1', port: Number(process.env.PA_PORT ?? 5471), strictPort: true, open: false },
  resolve: { alias: [
    { find: /^(\.\.?\/)+hooks\/useEncryptedAvatar$/, replacement: path.resolve(__dirname, 'animated-art-hook-stub.ts') },
    { find: '@cipherline/shared', replacement: path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
