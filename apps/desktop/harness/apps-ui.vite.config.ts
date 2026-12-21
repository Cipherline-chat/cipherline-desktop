// Bot platform T8 UI harness (harness/apps-ui-main.tsx, shot by harness/apps-ui-shots.mjs): the REAL apps components
// and the REAL apps store; only the REST module (appsApi) and the Electron bridge are faked.
//   APPS_PORT=5471 npx vite --config harness/apps-ui.vite.config.ts
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
export default defineConfig({
  root: app,
  cacheDir: process.env.APPS_CACHE ?? path.join(os.tmpdir(), 'vite-apps-ui-harness'),
  plugins: [react()],
  optimizeDeps: { entries: ['harness/apps-ui.html'] },
  server: { host: '127.0.0.1', port: Number(process.env.APPS_PORT ?? 5471), strictPort: true, open: false },
  resolve: { alias: [
    { find: /^(\.\.?\/)+utils\/apps\/appsApi$/, replacement: path.resolve(__dirname, 'apps-ui-api-stub.ts') },
    { find: /^\.\/appsApi$/, replacement: path.resolve(__dirname, 'apps-ui-api-stub.ts') },
    { find: /^(\.\.?\/)+utils\/secureLocalStore$/, replacement: path.resolve(__dirname, 'apps-ui-store-stub.ts') },
    { find: /^\.\/secureLocalStore$/, replacement: path.resolve(__dirname, 'apps-ui-store-stub.ts') },
    { find: /^(\.\.?\/)+contexts\/AuthContext$/, replacement: path.resolve(__dirname, 'apps-ui-auth-stub.tsx') },
    { find: /^(\.\.?\/)+embeds\/useEmbedThumb$/, replacement: path.resolve(__dirname, 'apps-ui-thumb-stub.ts') },
    // Webhook avatars (role-icon design): any avatar ref gets a drawn picture, like the webhooks harness.
    { find: /^(\.\.?\/)+hooks\/useServerEmojiUrl$/, replacement: path.resolve(__dirname, 'webhooks-ui-emoji-stub.ts') },
    { find: '@cipherline/shared', replacement: path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
