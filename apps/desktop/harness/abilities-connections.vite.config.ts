// Settings → Privacy → Connections (§31.5): the real SettingsScreen. npx vite --config harness/abilities-connections.vite.config.ts
//   npx vite --config harness/settings-merge.vite.config.ts      (serves :5433)
//   node harness/abilities-connections-shots.mjs <outDir>
// Fakes: the network (axios adapter in -main), useAuth + avatar decrypt (aliases), window.electronAPI (partial).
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
  cacheDir: process.env.SR_CACHE ?? path.join(os.tmpdir(), "vite-ab-connections"),
  plugins: [whatsNewPlugin(), tfjsWasmPlugin({ fromDir: app }), rnnoiseWorkletPlugin({ fromDir: app }), react()],
  server: { host: '127.0.0.1', port: Number(process.env.SR_PORT ?? 5433), strictPort: true, open: false },
  define: {
    'import.meta.env.VITE_APP_VERSION': JSON.stringify('1.0.23'),
    'import.meta.env.VITE_BUILD_COMMIT': JSON.stringify('harness'),
  },
  resolve: { alias: [
    { find: /^(\.\.?\/)*(contexts\/)?AuthContext(\.tsx)?$/, replacement: path.resolve(__dirname, 'settings-merge-auth-stub.ts') },
    { find: /^(\.\.?\/)+hooks\/useEncryptedAvatar$/, replacement: path.resolve(__dirname, 'abilities-connections-avatar-stub.ts') },
    { find: 'mammoth', replacement: 'mammoth/mammoth.browser.min.js' },
    { find: 'exceljs', replacement: 'exceljs/dist/exceljs.min.js' },
    { find: '@cipherline/shared', replacement: path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
