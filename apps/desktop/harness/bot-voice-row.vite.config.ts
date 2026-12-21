// BOT row of the call UI (the REAL BotVoiceStrip + CSS; audio hooks stubbed). Same renderer Electron and Next share.
//   npx vite --config harness/bot-voice-row.vite.config.ts      (serves :5473)
//   node harness/bot-voice-row-shots.mjs                         (env: OUT BASE PW_CHROMIUM_EXE)
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
const stub = path.resolve(__dirname, 'bot-voice-row-stubs.tsx')
export default defineConfig({
  root: app,
  cacheDir: path.join(os.tmpdir(), 'vite-bot-voice-row-harness'),
  plugins: [react()],
  optimizeDeps: { entries: ['harness/bot-voice-row.html'] },
  server: { host: '127.0.0.1', port: 5473, strictPort: true, open: false },
  resolve: { alias: [
    { find: /^(\.\.?\/)+hooks\/useParticipantAudio$/, replacement: stub },
    { find: /^\.\/VideoTile$/, replacement: stub },
    { find: /^(\.\.?\/)+EncryptedAvatar$/, replacement: stub },
    { find: /^(\.\.?\/)+utils\/apps\/appsApi$/, replacement: path.resolve(__dirname, 'apps-ui-api-stub.ts') },
    { find: /^\.\/appsApi$/, replacement: path.resolve(__dirname, 'apps-ui-api-stub.ts') },
    { find: /^(\.\.?\/)+utils\/secureLocalStore$/, replacement: path.resolve(__dirname, 'apps-ui-store-stub.ts') },
    { find: /^\.\/secureLocalStore$/, replacement: path.resolve(__dirname, 'apps-ui-store-stub.ts') },
    { find: '@cipherline/shared', replacement: path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
