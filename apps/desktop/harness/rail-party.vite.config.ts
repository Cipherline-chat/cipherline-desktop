import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
// Game badge on the server rail (harness/rail-party-main.tsx, strips by
// harness/rail-party-shots.mjs):
//   npx vite --config harness/rail-party.vite.config.ts   (serves :5391, RP_PORT to change)
//   node harness/rail-party-shots.mjs <outDir>
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
export default defineConfig({
  root: app,
  // never the (shared, symlinked) node_modules
  cacheDir: process.env.RP_CACHE ?? path.join(os.tmpdir(), 'vite-rail-party'),
  plugins: [react()],
  server: { host: '127.0.0.1', port: Number(process.env.RP_PORT ?? 5391), strictPort: true, open: false },
  resolve: { alias: { '@cipherline/shared': path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') } },
})
