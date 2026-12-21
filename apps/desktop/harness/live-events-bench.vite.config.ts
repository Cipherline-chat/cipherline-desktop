// Live-events bench (harness/live-events-bench-main.tsx, driven by harness/live-events-bench.mjs): the REAL ChatPane on a long history.
//   LEB_OUT=/tmp/fb npx vite build --config harness/live-events-bench.vite.config.ts
//   python3 -m http.server 5421 --bind 0.0.0.0 --directory /tmp/fb     (production build; timings only from this)
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { whatsNewPlugin } from '../vite-plugin-whats-new'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
export default defineConfig({
  root: app,
  base: './',
  cacheDir: process.env.LEB_CACHE ?? path.join(os.tmpdir(), 'vite-live-events-bench'),
  plugins: [{
    name: 'harness-virtual-null',
    resolveId: (id: string) => (id.startsWith('virtual:') && id !== 'virtual:whats-new' ? '\0' + id : null),
    load: (id: string) => (id.startsWith('\0virtual:') ? 'export default null' : null),
  }, whatsNewPlugin(), react()],
  build: {
    outDir: process.env.LEB_OUT ?? path.join(os.tmpdir(), 'cipherline-live-events-bench-dist'),
    emptyOutDir: true,
    rollupOptions: { input: [path.resolve(__dirname, 'live-events-bench.html')] },
  },
  server: { host: '0.0.0.0', port: Number(process.env.LEB_PORT ?? 5421), strictPort: true, open: false },
  define: {
    'import.meta.env.VITE_APP_VERSION': JSON.stringify('0.0.0-harness'),
    'import.meta.env.VITE_BUILD_COMMIT': JSON.stringify('harness'),
  },
  resolve: { alias: [
    { find: /^(\.\.?\/)+(contexts\/)?AuthContext$/, replacement: path.resolve(__dirname, 'window-sizes-stubs.ts') },
    { find: /^(\.\.?\/)+(contexts\/)?SubscriptionContext$/, replacement: path.resolve(__dirname, 'window-sizes-stubs.ts') },
    { find: /^mammoth$/, replacement: 'mammoth/mammoth.browser.min.js' },
    { find: /^exceljs$/, replacement: 'exceljs/dist/exceljs.min.js' },
    { find: '@cipherline/shared', replacement: path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
