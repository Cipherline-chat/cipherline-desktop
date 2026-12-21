// Pictures on Make a suggestion / Report a problem harness. REAL: the two modals + ReportImagePicker.
// Stubbed: only the network (send / uploadImages props).
//   RI_PORT=5548 npx vite --config harness/report-images.vite.config.ts
//   RI_PORT=5548 node harness/report-images-shots.mjs <outDir>
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
export default defineConfig({
  root: app,
  cacheDir: path.join(os.tmpdir(), 'vite-report-images'),
  plugins: [react()],
  server: { host: '127.0.0.1', port: Number(process.env.RI_PORT ?? 5548), strictPort: true, open: false },
  define: {
    'import.meta.env.VITE_APP_VERSION': JSON.stringify('0.0.0-harness'),
    'import.meta.env.VITE_BUILD_COMMIT': JSON.stringify('harness'),
  },
  resolve: { alias: [{ find: '@cipherline/shared', replacement: path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') }] },
})
