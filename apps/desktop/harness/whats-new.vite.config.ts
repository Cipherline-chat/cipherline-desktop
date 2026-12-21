// "What's new" dialog: the regular edition and the Cipherline Next welcome (the REAL component, CHANGELOG.md notes).
//   npx vite --config harness/whats-new.vite.config.ts      (serves :5341)
//   node harness/whats-new-shots.mjs                        (env: OUT=<dir> BASE PW_CORE PW_CHROMIUM_EXE)
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
import { whatsNewPlugin } from '../vite-plugin-whats-new'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
export default defineConfig({
  root: app,
  cacheDir: path.join(os.tmpdir(), 'vite-whats-new-harness'),
  plugins: [whatsNewPlugin(), react()],
  server: { host: '127.0.0.1', port: 5341, strictPort: true, open: false },
  resolve: { alias: [
    { find: /^(\.\.?\/)+utils\/secureLocalStore$/, replacement: path.resolve(__dirname, 'whats-new-store-stub.ts') },
    { find: /^\.\/secureLocalStore$/, replacement: path.resolve(__dirname, 'whats-new-store-stub.ts') },
    { find: '@cipherline/shared', replacement: path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
