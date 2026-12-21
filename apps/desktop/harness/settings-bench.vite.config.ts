// Settings SCROLL bench build (production):
//   SB_OUT=/tmp/sb npx vite build --config harness/settings-bench.vite.config.ts
//   python3 -m http.server 5430 --bind 0.0.0.0 --directory /tmp/sb ; node harness/settings-bench.mjs
// (copy of settings-redesign.vite.config.ts, built instead of served)
// Settings redesign harness: the REAL SettingsScreen with every pane, real hooks, real providers.
//   npx vite --config harness/settings-redesign.vite.config.ts      (serves :5311)
//   node harness/settings-redesign-shots.mjs <outDir>              (env: BASE, PW_CHROMIUM_EXE)
// Fakes: the network (axios adapter in -main), useAuth + avatar decrypt (aliases), window.electronAPI (partial).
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
  cacheDir: process.env.SR_CACHE ?? path.join(os.tmpdir(), 'vite-settings-bench'),
  // virtual:whats-new (src/utils/whatsNew.ts) is served by the app's own plugin.
  plugins: [{
    name: 'harness-virtual-null',
    resolveId: (id: string) => (id.startsWith('virtual:') && id !== 'virtual:whats-new' ? '\0' + id : null),
    load: (id: string) => (id.startsWith('\0virtual:') ? 'export default null' : null),
  }, whatsNewPlugin(), react()],
  build: { outDir: process.env.SB_OUT ?? path.join(os.tmpdir(), 'cl-settings-bench'), emptyOutDir: true, rollupOptions: { input: [path.resolve(__dirname, 'settings-bench.html')] } },
  server: { host: '127.0.0.1', port: Number(process.env.SR_PORT ?? 5311), strictPort: true, open: false },
  define: {
    'import.meta.env.VITE_APP_VERSION': JSON.stringify('1.0.23'),
    'import.meta.env.VITE_BUILD_COMMIT': JSON.stringify('harness'),
  },
  resolve: { alias: [
    { find: /^(\.\.?\/)*(contexts\/)?AuthContext(\.tsx)?$/, replacement: path.resolve(__dirname, 'settings-redesign-auth-stub.ts') },
    { find: /^(\.\.?\/)+hooks\/useEncryptedAvatar$/, replacement: path.resolve(__dirname, 'settings-polish-avatar-stub.ts') },
    { find: 'mammoth', replacement: 'mammoth/mammoth.browser.min.js' },
    { find: 'exceljs', replacement: 'exceljs/dist/exceljs.min.js' },
    { find: '@cipherline/shared', replacement: path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
