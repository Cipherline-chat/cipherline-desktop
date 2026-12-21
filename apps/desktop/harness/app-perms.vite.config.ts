// App settings harness (harness/app-perms-main.tsx, shot by harness/app-perms-shots.mjs): the REAL AppSettingsDialog
// (Overview / Permissions / Settings), the REAL channel override editor inside it, the REAL app row and context menu.
// Faked: REST (axios adapter). The page is shaped like the app so 1000x720 is as narrow as it gets.
//   AP_PORT=5481 npx vite --config harness/app-perms.vite.config.ts
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
export default defineConfig({
  root: app,
  cacheDir: process.env.AP_CACHE ?? path.join(os.tmpdir(), 'vite-app-perms-harness'),
  plugins: [react()],
  optimizeDeps: { entries: ['harness/app-perms.html'] },
  server: { host: '127.0.0.1', port: Number(process.env.AP_PORT ?? 5481), strictPort: true, open: false },
  resolve: { alias: [
    { find: '@cipherline/shared', replacement: path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
