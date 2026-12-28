import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
// App shapes harness (harness/app-shapes-main.tsx, shot by
// harness/app-shapes-shots.mjs).
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
export default defineConfig({
  root: app,
  // never the (shared, symlinked) node_modules
  cacheDir: process.env.AS_CACHE ?? path.join(os.tmpdir(), 'vite-app-shapes'),
  // The app's build-time virtual modules (rnnoise worklet URL, ...) are not
  // part of this harness: each resolves to `export default null`.
  plugins: [{
    name: 'harness-virtual-null',
    resolveId: (id: string) => (id.startsWith('virtual:') ? '\0' + id : null),
    load: (id: string) => (id.startsWith('\0virtual:') ? 'export default null' : null),
  }, react()],
  optimizeDeps: { entries: ['harness/app-shapes.html'] },
  server: { host: '127.0.0.1', port: Number(process.env.AS_PORT ?? 5243), strictPort: true, open: false },
  resolve: { alias: [
    { find: /^(\.\.?\/)+contexts\/AuthContext$/, replacement: path.resolve(__dirname, 'apps-ui-auth-stub.tsx') },
    { find: '@cipherline/shared', replacement: path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
