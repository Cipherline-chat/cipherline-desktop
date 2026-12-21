// Home dashboard concepts (mockups, 2026-12-12): the REAL HomePanel ("current") and three concept homes built from
// the app's own CSS, tokens, fonts and components, inside the light-theme harness's copy of Dashboard's drift shell.
//   HCN_PORT=5461 npx vite --config harness/home-concepts/vite.config.ts      (from apps/desktop)
//   node harness/home-concepts/shots.mjs <outDir>
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { whatsNewPlugin } from '../../vite-plugin-whats-new'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
const here = path.dirname(fileURLToPath(import.meta.url))
const harness = path.resolve(here, '..')
const app = path.resolve(harness, '..')
export default defineConfig({
  root: app,
  cacheDir: process.env.HCN_CACHE ?? path.join(os.tmpdir(), 'vite-home-concepts'),
  plugins: [whatsNewPlugin(), react()],
  server: { host: '127.0.0.1', port: Number(process.env.HCN_PORT ?? 5461), strictPort: true, open: false },
  define: {
    'import.meta.env.VITE_APP_VERSION': JSON.stringify('0.1.12'),
    'import.meta.env.VITE_BUILD_COMMIT': JSON.stringify('harness'),
  },
  resolve: { alias: [
    { find: /^(\.\.?\/)*(contexts\/)?AuthContext(\.tsx)?$/, replacement: path.resolve(harness, 'window-sizes-stubs.ts') },
    { find: /^(\.\.?\/)*(contexts\/)?SubscriptionContext(\.tsx)?$/, replacement: path.resolve(harness, 'window-sizes-stubs.ts') },
    { find: /^(\.\.?\/)+hooks\/useEncryptedAvatar$/, replacement: path.resolve(here, 'avatar-stub.ts') },
    { find: /^@stripe\/react-stripe-js$/, replacement: path.resolve(harness, 'window-sizes-stripe-stub.tsx') },
    { find: /^@stripe\/stripe-js\/pure$/, replacement: path.resolve(harness, 'window-sizes-stripe-stub.tsx') },
    { find: 'mammoth', replacement: 'mammoth/mammoth.browser.min.js' },
    { find: 'exceljs', replacement: 'exceljs/dist/exceljs.min.js' },
    { find: '@cipherline/shared', replacement: path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
