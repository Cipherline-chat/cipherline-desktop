import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { whatsNewPlugin } from '../vite-plugin-whats-new'
import { rnnoiseWorkletPlugin } from '../vite-plugin-rnnoise-worklet'
import * as path from 'path'
import * as os from 'os'
import * as fs from 'fs'
import { fileURLToPath } from 'url'
// An open app, a call and a chat together (harness/app-call-chat-main.tsx, shot by harness/app-call-chat-shots.mjs).
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
const pictures = (): Plugin => ({
  name: 'app-call-chat-pictures', enforce: 'pre',
  load: (id) => (id.split('?')[0].endsWith('/src/components/EncryptedAvatar.tsx') ? `export { EncryptedAvatar, AVATAR_LOAD_AHEAD } from '/harness/app-call-chat-avatar.tsx'` : null),
})
const framePage = (): Plugin => ({
  name: 'app-call-chat-frame', apply: 'build',
  generateBundle() { this.emitFile({ type: 'asset', fileName: 'harness/app-call-chat-frame.html', source: fs.readFileSync(path.resolve(__dirname, 'app-call-chat-frame.html'), 'utf8') }) },
})
const stubs = path.resolve(__dirname, 'window-sizes-stubs.ts')
export default defineConfig({
  root: app,
  cacheDir: process.env.ACC_CACHE ?? path.join(os.tmpdir(), 'vite-app-call-chat'), // never the (shared, symlinked) node_modules
  plugins: [pictures(), framePage(), rnnoiseWorkletPlugin({ fromDir: app }), whatsNewPlugin(), react()],
  optimizeDeps: { entries: ['harness/app-call-chat.html'] },
  worker: { format: 'es' },
  // Pictures are taken from a build (quick to load, many times): `vite build`, then `vite preview`.
  build: { outDir: process.env.ACC_OUT ?? path.join(os.tmpdir(), 'app-call-chat-build'), emptyOutDir: true, minify: false, target: 'esnext', rollupOptions: { input: 'harness/app-call-chat.html' } },
  preview: { host: '127.0.0.1', port: Number(process.env.ACC_PORT ?? 5561), strictPort: true },
  server: { host: '127.0.0.1', port: Number(process.env.ACC_PORT ?? 5561), strictPort: true, open: false },
  define: { 'import.meta.env.VITE_APP_VERSION': JSON.stringify('0.2.7'), 'import.meta.env.VITE_BUILD_COMMIT': JSON.stringify('harness') },
  resolve: { alias: [
    { find: '@livekit/components-react', replacement: path.resolve(__dirname, 'app-call-chat-livekit-stub.tsx') },
    { find: /^(\.\.?\/)*(contexts\/)?AuthContext(\.tsx)?$/, replacement: stubs },
    { find: /^(\.\.?\/)*(contexts\/)?SubscriptionContext(\.tsx)?$/, replacement: stubs },
    { find: /^(\.\.?\/)+hooks\/useEncryptedAvatar$/, replacement: path.resolve(__dirname, 'settings-polish-avatar-stub.ts') },
    { find: /^@stripe\/react-stripe-js$/, replacement: path.resolve(__dirname, 'window-sizes-stripe-stub.tsx') },
    { find: /^@stripe\/stripe-js\/pure$/, replacement: path.resolve(__dirname, 'window-sizes-stripe-stub.tsx') },
    { find: 'mammoth', replacement: 'mammoth/mammoth.browser.min.js' },
    { find: 'exceljs', replacement: 'exceljs/dist/exceljs.min.js' },
    { find: '@cipherline/shared', replacement: path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
