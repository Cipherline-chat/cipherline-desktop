// GIF folders harness: see gif-folders-main.tsx.
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { whatsNewPlugin } from '../vite-plugin-whats-new'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
const stubs = path.resolve(__dirname, 'discord-history-stubs.ts')
export default defineConfig({
  root: app,
  cacheDir: process.env.GIF_CACHE ?? path.join(os.tmpdir(), 'vite-gif-folders-harness'),
  plugins: [whatsNewPlugin(), react()],
  server: { host: '127.0.0.1', port: Number(process.env.GIF_PORT ?? 5393), strictPort: true, open: false },
  define: {
    'import.meta.env.VITE_API_HOST': JSON.stringify('127.0.0.1:9'),
    'import.meta.env.VITE_KLIPY_API_KEY': JSON.stringify('harnesskey123'),
    'import.meta.env.VITE_APP_VERSION': JSON.stringify('0.0.0-harness'),
    'import.meta.env.VITE_BUILD_COMMIT': JSON.stringify('harness'),
  },
  resolve: { alias: [
    { find: /^(\.\.?\/)+(contexts\/)?AuthContext$/, replacement: stubs },
    { find: /^(\.\.?\/)+(contexts\/)?SubscriptionContext$/, replacement: stubs },
    { find: /^mammoth$/, replacement: 'mammoth/mammoth.browser.min.js' },
    { find: /^exceljs$/, replacement: 'exceljs/dist/exceljs.min.js' },
    { find: '@cipherline/shared', replacement: path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
