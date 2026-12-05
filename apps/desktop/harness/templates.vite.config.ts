// Server templates (Phase 5a): the REAL Create-a-Server gallery + preview, the Apply-a-template dialog and the Settings card, over a fake API.
//   npx vite --config harness/templates.vite.config.ts      (serves :5323)
//   node harness/templates-shots.mjs                        (env: OUT=<dir> BASE PW_CHROMIUM_EXE)
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
export default defineConfig({
  root: app,
  cacheDir: path.join(os.tmpdir(), 'vite-templates-harness'),
  plugins: [react()],
  // scan only this harness (other harness pages in this folder may not build)
  optimizeDeps: { entries: ['harness/templates.html'] },
  server: { host: '127.0.0.1', port: 5323, strictPort: true, open: false, fs: { allow: [path.resolve(app, '..', '..')] } },
  resolve: { alias: [
    { find: '@cipherline/shared', replacement: path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
