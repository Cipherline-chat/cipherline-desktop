// Storage -> "Where your data is kept" move dialog harness: the REAL StorageLocationCard with a mocked bridge.
//   npx vite --config harness/storage-location-ack.vite.config.ts   then: node harness/storage-location-ack-shots.mjs
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
export default defineConfig({
  root: app,
  cacheDir: path.join(os.tmpdir(), 'cipherline-storage-location-ack-vite-cache'),
  plugins: [react()],
  base: './',
  server: { host: '127.0.0.1', port: 5331, strictPort: true, open: false },
  define: {
    'import.meta.env.VITE_APP_VERSION': JSON.stringify('0.0.0-harness'),
    'import.meta.env.VITE_BUILD_COMMIT': JSON.stringify('harness'),
  },
  resolve: { alias: {
    '../hooks/useStepUp': path.resolve(__dirname, 'storage-location-ack-stepup-stub.ts'),
    'mammoth': 'mammoth/mammoth.browser.min.js',
    'exceljs': 'exceljs/dist/exceljs.min.js',
    '@cipherline/shared': path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts'),
  } },
})
