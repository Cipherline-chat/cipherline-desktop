// Music card redesign concepts (2026-12-12, harness/music-cards-main.tsx, shot by harness/music-cards-shots.mjs).
//   MC_PORT=5477 npx vite --config harness/music-cards.vite.config.ts
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
export default defineConfig({
  root: app,
  cacheDir: process.env.MC_CACHE ?? path.join(os.tmpdir(), 'vite-music-cards'),
  plugins: [react()],
  server: { host: '127.0.0.1', port: Number(process.env.MC_PORT ?? 5477), strictPort: true, open: false },
  resolve: { alias: [
    { find: /^(\.\.?\/)+contexts\/AuthContext$/, replacement: path.resolve(__dirname, 'new-message-auth-stub.ts') },
    { find: '@cipherline/shared', replacement: path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
