// Feed bench (harness/feed-bench-main.tsx, driven by harness/feed-bench.mjs): the REAL ChatPane on a long history.
//   FEED_OUT=/tmp/fb npx vite build --config harness/feed-bench.vite.config.ts
//   python3 -m http.server 5420 --bind 0.0.0.0 --directory /tmp/fb     (production build; timings only from this)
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
  cacheDir: process.env.FEED_CACHE ?? path.join(os.tmpdir(), 'vite-feed-bench'),
  plugins: [{
    name: 'harness-virtual-null',
    resolveId: (id: string) => (id.startsWith('virtual:') && id !== 'virtual:whats-new' ? '\0' + id : null),
    load: (id: string) => (id.startsWith('\0virtual:') ? 'export default null' : null),
  }, whatsNewPlugin(), react()],
  build: {
    outDir: process.env.FEED_OUT ?? path.join(os.tmpdir(), 'cipherline-feed-bench-dist'),
    emptyOutDir: true,
    minify: process.env.FEED_MINIFY !== '0',
    rollupOptions: { input: [path.resolve(__dirname, 'feed-bench.html')] },
  },
  server: { host: '0.0.0.0', port: Number(process.env.FEED_PORT ?? 5420), strictPort: true, open: false },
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
