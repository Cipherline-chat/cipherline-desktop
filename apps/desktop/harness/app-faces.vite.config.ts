import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
// Faces on app rows harness (app-faces-main.tsx, shot by
// app-faces-shots.mjs).
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
export default defineConfig({
  root: app,
  // never the (shared, symlinked) node_modules
  cacheDir: process.env.AF_CACHE ?? path.join(os.tmpdir(), 'vite-app-faces'),
  plugins: [react()],
  server: { host: '127.0.0.1', port: Number(process.env.AF_PORT ?? 5297), strictPort: true, open: false },
  resolve: { alias: { '@cipherline/shared': path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') } },
})
