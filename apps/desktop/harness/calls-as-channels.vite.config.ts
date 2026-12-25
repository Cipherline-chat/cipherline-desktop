import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
// Server calls as rows of the channel list (harness/calls-as-channels-main.tsx, checked by harness/calls-as-channels-shots.mjs).
// Everything runs unchanged from src/; only profile pictures are drawn here instead of downloaded.
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')

const pictures = (): Plugin => ({
  name: 'calls-as-channels-pictures',
  enforce: 'pre',
  resolveId: (id) => (id.startsWith('virtual:') ? '\0' + id : null),
  load(id) {
    if (id.startsWith('\0virtual:')) return 'export default null'
    if (id.split('?')[0].endsWith('/src/components/EncryptedAvatar.tsx')) return `export { EncryptedAvatar, AVATAR_LOAD_AHEAD } from '/harness/calls-as-channels-avatar.tsx'`
    return null
  },
})

/** Counts how often the list, a call row and a person in a call are drawn (window.__drawn), for harness/calls-as-channels-perf.mjs. */
const count = (): Plugin => ({
  name: 'calls-as-channels-count', enforce: 'pre',
  transform(code, id) {
    const at = ([['/src/components/server/ServerChannelList.tsx', 'list', /(const ServerChannelList(?:Body)?: React\.FC<Props> = \(\{[\s\S]*?\n\}\) => \{)/], ['/server/calls/CallChannelRow.tsx', 'room', /(const Room = React\.memo<RoomProps>\([^\n]*=> \{)/], ['/server/calls/CallPeople.tsx', 'person', /(const CallPersonRow = React\.memo<PersonProps>\([^\n]*=> \{)/]] as const).find(([f]) => id.split('?')[0].endsWith(f))
    if (!at) return null
    const out = code.replace(at[2], `$1 { const d = ((window as any).__drawn ??= {}); d.${at[1]} = (d.${at[1]} ?? 0) + 1; }`)
    if (out === code) throw new Error(`calls-as-channels-count: no start of ${at[1]} in ${id}`)
    return { code: out, map: null }
  },
})

export default defineConfig({
  root: app,
  cacheDir: process.env.CC_CACHE ?? path.join(os.tmpdir(), 'vite-calls-as-channels'),
  plugins: [pictures(), count(), react()],
  optimizeDeps: { entries: ['harness/calls-as-channels.html'] },
  build: { outDir: process.env.CC_OUT ?? path.join(os.tmpdir(), 'calls-as-channels-build'), emptyOutDir: true, rollupOptions: { input: 'harness/calls-as-channels.html' } },
  server: { host: '127.0.0.1', port: Number(process.env.CC_PORT ?? 5288), strictPort: true, open: false },
  resolve: { alias: [
    { find: /^(\.\.?\/)+(contexts\/)?AuthContext$/, replacement: path.resolve(__dirname, 'window-sizes-stubs.ts') },
    { find: /^(\.\.?\/)+(contexts\/)?SubscriptionContext$/, replacement: path.resolve(__dirname, 'window-sizes-stubs.ts') },
    { find: '@cipherline/shared', replacement: path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
