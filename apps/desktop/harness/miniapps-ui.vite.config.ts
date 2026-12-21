// In-chat apps (P5): the REAL APPS rows, app header, layouts, consent sheets, Server Settings → Built-in apps and a card in chat, against a fake API and a fake platform host.
//   npx vite --config harness/miniapps-ui.vite.config.ts     (serves :5371; PORT=... to move it)
//   OUT=<dir> node harness/miniapps-ui-shots.mjs              (add BROKEN=1 to prove the overflow check fails on a deliberately broken row)
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
export default defineConfig({
  root: app,
  cacheDir: path.join(os.tmpdir(), `cipherline-miniapps-ui-vite-cache-${process.env.TAG ?? 'x'}`),
  plugins: [react()],
  optimizeDeps: { entries: ['harness/miniapps-ui.html'] },
  server: { host: '127.0.0.1', port: Number(process.env.PORT ?? 5371), strictPort: true, open: false },
  define: {
    'import.meta.env.VITE_APP_VERSION': JSON.stringify('1.0.23-harness'),
    'import.meta.env.VITE_BUILD_COMMIT': JSON.stringify('harness'),
  },
  resolve: { alias: [
    { find: '@cipherline/shared', replacement: process.env.SHARED_INDEX ?? path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
