import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
// Small game window harness (harness/mini-game-main.tsx, driven by
// harness/mini-game-shots.mjs).
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
export default defineConfig({
  root: app,
  // never the (shared, symlinked) node_modules
  cacheDir: process.env.MG_CACHE ?? path.join(os.tmpdir(), 'vite-mini-game'),
  // The app's build-time virtual modules (rnnoise worklet URL, ...) are not
  // part of this harness: each resolves to `export default null`.
  plugins: [{
    name: 'harness-virtual-null',
    resolveId: (id: string) => (id.startsWith('virtual:') ? '\0' + id : null),
    load: (id: string) => (id.startsWith('\0virtual:') ? 'export default null' : null),
  }, react()],
  optimizeDeps: { entries: ['harness/mini-game.html'] },
  server: { host: '127.0.0.1', port: Number(process.env.MG_PORT ?? 5261), strictPort: true, open: false },
  resolve: { alias: { '@cipherline/shared': path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') } },
})
