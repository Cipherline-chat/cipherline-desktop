// App settings harness (harness/app-settings-tab-main.tsx, shot by harness/app-settings-tab-shots.mjs): the REAL AppSettingsDialog
// (Overview, Permissions with "What people can do", the app's own tab with the REAL Forms bundle in its frame), the
// "Post in" card dialog and app-link chips in a chat (contract §5.5, §9.5, 2026-12-15).
// Faked: REST (axios adapter) and the platform host (it serves the Forms bundle as the frame). The page is shaped like the app so 1000x720 is as narrow as it gets.
//   AST_PORT=5483 npx vite --config harness/app-settings-tab.vite.config.ts   (FORMS: a built Forms bundle served elsewhere, ?forms=<url>)
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { whatsNewPlugin } from '../vite-plugin-whats-new'
import { rnnoiseWorkletPlugin } from '../vite-plugin-rnnoise-worklet'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
export default defineConfig({
  root: app,
  cacheDir: process.env.AST_CACHE ?? path.join(os.tmpdir(), 'vite-app-settings-tab-harness'),
  // ChatPane (the links scene's text renderer) imports two virtual modules these plugins provide.
  plugins: [whatsNewPlugin(), rnnoiseWorkletPlugin({ fromDir: app }), react()],
  optimizeDeps: { entries: ['harness/app-settings-tab.html'] },
  server: { host: '127.0.0.1', port: Number(process.env.AST_PORT ?? 5483), strictPort: true, open: false },
  // The links scene draws message text with ChatPane's REAL renderer (renderTextWithMentions), as the long-message harness does.
  define: {
    'import.meta.env.VITE_APP_VERSION': JSON.stringify('0.0.0-harness'),
    'import.meta.env.VITE_BUILD_COMMIT': JSON.stringify('harness'),
  },
  resolve: { alias: [
    { find: /^mammoth$/, replacement: 'mammoth/mammoth.browser.min.js' },
    { find: /^exceljs$/, replacement: 'exceljs/dist/exceljs.min.js' },
    { find: '@cipherline/shared', replacement: path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
