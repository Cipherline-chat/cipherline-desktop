// Badge tone harness (owner rule 2026-12-05): the real HomePanel pills and the real channel list + its "Notifications" submenu.
//   npx vite --config harness/badge-tone.vite.config.ts   (serves :5343, BT_PORT to change)
//   node harness/badge-tone-shots.mjs <outDir>
// Fakes: the network (axios adapter in -main), useAuth (alias), window.electronAPI (partial). Avatars fall back to initials.
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
export default defineConfig({
  root: app,
  cacheDir: process.env.HP_CACHE ?? path.join(os.tmpdir(), 'vite-badge-tone'),
  plugins: [react()],
  server: { host: '127.0.0.1', port: Number(process.env.BT_PORT ?? 5343), strictPort: true, open: false },
  define: {
    'import.meta.env.VITE_APP_VERSION': JSON.stringify('1.0.23'),
    'import.meta.env.VITE_BUILD_COMMIT': JSON.stringify('harness'),
  },
  resolve: { alias: [
    { find: /^(\.\.?\/)*(contexts\/)?AuthContext(\.tsx)?$/, replacement: path.resolve(__dirname, 'settings-redesign-auth-stub.ts') },
    { find: 'mammoth', replacement: 'mammoth/mammoth.browser.min.js' },
    { find: 'exceljs', replacement: 'exceljs/dist/exceljs.min.js' },
    { find: '@cipherline/shared', replacement: path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
