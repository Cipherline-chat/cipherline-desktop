// What apps can do in a server (harness/apps-doing-main.tsx, shot by harness/apps-doing-shots.mjs): the REAL automations sheet
// behind `automations.edit` with the REAL builder, the REAL consent dialogs and the REAL app header menu. Faked: REST.
//   AD_PORT=5521 npx vite --config harness/apps-doing.vite.config.ts
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
export default defineConfig({
  root: app,
  cacheDir: process.env.AD_CACHE ?? path.join(os.tmpdir(), 'vite-apps-doing-harness'),
  plugins: [react()],
  optimizeDeps: { entries: ['harness/apps-doing.html'] },
  server: { host: '127.0.0.1', port: Number(process.env.AD_PORT ?? 5521), strictPort: true, open: false },
  resolve: { alias: [
    { find: '@cipherline/shared', replacement: path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
