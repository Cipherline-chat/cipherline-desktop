// Instagram / TikTok frame-player harness (harness/ig-embeds-main.tsx, driven by harness/ig-embeds-shots.mjs).
//   IG_PORT=5491 npx vite --config harness/ig-embeds.vite.config.ts
// AuthContext / SubscriptionContext are the window-sizes stubs. No API: thumbnails are inline.
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
export default defineConfig({
  root: app,
  cacheDir: process.env.IG_CACHE ?? path.join(os.tmpdir(), 'vite-ig-embeds'),
  plugins: [react()],
  server: { host: '127.0.0.1', port: Number(process.env.IG_PORT ?? 5491), strictPort: true, open: false, hmr: { overlay: false } },
  resolve: { alias: [
    { find: /^(\.\.?\/)+(contexts\/)?AuthContext$/, replacement: path.resolve(__dirname, 'window-sizes-stubs.ts') },
    { find: /^(\.\.?\/)+(contexts\/)?SubscriptionContext$/, replacement: path.resolve(__dirname, 'window-sizes-stubs.ts') },
    { find: '@cipherline/shared', replacement: path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
