// §32 host surfaces (drop zone, transfers window, share window). npx vite --config harness/abilities-files.vite.config.ts
//   node harness/abilities-files-shots.mjs <outDir>
// Fake: window.electronAPI.miniapps (canned transfers); everything drawn is the real FilesHost.
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { whatsNewPlugin } from '../vite-plugin-whats-new'
import { rnnoiseWorkletPlugin } from '../vite-plugin-rnnoise-worklet'
import { tfjsWasmPlugin } from '../vite-plugin-tfjs-wasm'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
export default defineConfig({
  root: app,
  cacheDir: process.env.SR_CACHE ?? path.join(os.tmpdir(), "vite-ab-files"),
  plugins: [whatsNewPlugin(), tfjsWasmPlugin({ fromDir: app }), rnnoiseWorkletPlugin({ fromDir: app }), react()],
  server: { host: '127.0.0.1', port: Number(process.env.SR_PORT ?? 5447), strictPort: true, open: false },
  define: {
    'import.meta.env.VITE_APP_VERSION': JSON.stringify('1.0.23'),
    'import.meta.env.VITE_BUILD_COMMIT': JSON.stringify('harness'),
  },
  resolve: { alias: [
    { find: /^(\.\.?\/)*(contexts\/)?AuthContext(\.tsx)?$/, replacement: path.resolve(__dirname, 'settings-merge-auth-stub.ts') },
    { find: /^(\.\.?\/)+hooks\/useEncryptedAvatar$/, replacement: path.resolve(__dirname, 'abilities-files-avatar-stub.ts') },
    { find: 'mammoth', replacement: 'mammoth/mammoth.browser.min.js' },
    { find: 'exceljs', replacement: 'exceljs/dist/exceljs.min.js' },
    { find: '@cipherline/shared', replacement: path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
