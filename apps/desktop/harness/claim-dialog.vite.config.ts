// Discord import claim dialog ("Your Discord roles came with you"), the REAL component.
//   npx vite --config harness/claim-dialog.vite.config.ts      (serves :5341)
//   node harness/claim-dialog-shots.mjs                        (env: OUT=<dir> BASE PW_CHROMIUM_EXE)
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
export default defineConfig({
  root: app,
  cacheDir: path.join(os.tmpdir(), 'vite-claim-dialog-harness'),
  plugins: [react()],
  server: { host: '127.0.0.1', port: 5341, strictPort: true, open: false },
  resolve: { alias: [
    { find: /^(\.\.?\/)+utils\/secureLocalStore$/, replacement: path.resolve(__dirname, 'alone-notice-store-stub.ts') },
    { find: /^\.\/secureLocalStore$/, replacement: path.resolve(__dirname, 'alone-notice-store-stub.ts') },
    { find: '@cipherline/shared', replacement: path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
