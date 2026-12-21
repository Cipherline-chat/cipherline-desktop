// Webhooks page harness (harness/webhooks-ui-main.tsx, shot by harness/webhooks-ui-shots.mjs): the REAL Webhooks panel, the
// REAL Channel settings dialog and the REAL bot chat row. Faked: REST (axios adapter + the apps-ui appsApi stub), the
// encrypted local store, auth, the explicit-picture gate and the avatar decrypt (returns a drawn picture).
//   WH_PORT=5472 npx vite --config harness/webhooks-ui.vite.config.ts
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
export default defineConfig({
  root: app,
  cacheDir: process.env.WH_CACHE ?? path.join(os.tmpdir(), 'vite-webhooks-ui-harness'),
  plugins: [react()],
  optimizeDeps: { entries: ['harness/webhooks-ui.html'] },
  server: { host: '127.0.0.1', port: Number(process.env.WH_PORT ?? 5472), strictPort: true, open: false },
  resolve: { alias: [
    { find: /^(\.\.?\/)+utils\/apps\/appsApi$/, replacement: path.resolve(__dirname, 'apps-ui-api-stub.ts') },
    { find: /^\.\/appsApi$/, replacement: path.resolve(__dirname, 'apps-ui-api-stub.ts') },
    { find: /^(\.\.?\/)+apps\/appsApi$/, replacement: path.resolve(__dirname, 'apps-ui-api-stub.ts') },
    { find: /^(\.\.?\/)+secureLocalStore$/, replacement: path.resolve(__dirname, 'apps-ui-store-stub.ts') },
    { find: /^\.\/secureLocalStore$/, replacement: path.resolve(__dirname, 'apps-ui-store-stub.ts') },
    { find: /^(\.\.?\/)+contexts\/AuthContext$/, replacement: path.resolve(__dirname, 'apps-ui-auth-stub.tsx') },
    { find: /^(\.\.?\/)+hooks\/useServerEmojiUrl$/, replacement: path.resolve(__dirname, 'webhooks-ui-emoji-stub.ts') },
    { find: /^(\.\.?\/)+explicit\/useIdentityImageGate$/, replacement: path.resolve(__dirname, 'webhooks-ui-gate-stub.ts') },
    { find: '@cipherline/shared', replacement: path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
