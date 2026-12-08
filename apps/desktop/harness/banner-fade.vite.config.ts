// Server banner fade harness (harness/banner-fade-main.tsx, shot by harness/banner-fade-shots.mjs): the REAL
// ServerChannelList masthead with a banner; only the network/decrypt hook is stubbed (animated-art-hook-stub.ts).
//   BF_PORT=5461 npx vite --config harness/banner-fade.vite.config.ts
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
  cacheDir: process.env.BF_CACHE ?? path.join(os.tmpdir(), 'vite-banner-fade'),
  plugins: [react()],
  server: { host: '127.0.0.1', port: Number(process.env.BF_PORT ?? 5461), strictPort: true, open: false },
  resolve: { alias: [
    { find: /^(\.\.?\/)+hooks\/useEncryptedAvatar$/, replacement: path.resolve(__dirname, 'animated-art-hook-stub.ts') },
    { find: '@cipherline/shared', replacement: path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
