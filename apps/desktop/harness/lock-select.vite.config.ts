// Screen Lock "Lock after inactivity" harness (harness/lock-select-main.tsx): REAL ScreenLockSettings + ClSelect + app CSS.
//   npx vite --config harness/lock-select.vite.config.ts      (serves :5347)
//   node harness/lock-select-shots.mjs                        (env: OUT=<dir> BASE PW_CHROMIUM_EXE)
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
export default defineConfig({
  root: app,
  cacheDir: process.env.LS_CACHE ?? path.join(os.tmpdir(), 'vite-lock-select-harness'),
  plugins: [react()],
  server: { host: '127.0.0.1', port: Number(process.env.LS_PORT ?? 5347), strictPort: true, open: false },
  resolve: { alias: [
    { find: /^(\.\.?\/)+utils\/secureLocalStore$/, replacement: path.resolve(__dirname, 'lock-select-store-stub.ts') },
    { find: '@cipherline/shared', replacement: path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
