// Animated-image modes harness: the REAL GifPlayer in a chat-like message, in each
// Settings → Accessibility → Animated images mode.
//   TIP_PORT=5471 npx vite --config harness/tooltip-top.vite.config.ts
//   node harness/tooltip-top-shots.mjs <outDir>
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
export default defineConfig({
  root: app,
  cacheDir: path.join(os.tmpdir(), 'cipherline-tooltip-top-vite-cache'),
  plugins: [react()],
  server: { host: '127.0.0.1', port: Number(process.env.TIP_PORT ?? 5471), strictPort: true, open: false },
  resolve: { alias: [
    { find: '@cipherline/shared', replacement: path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
