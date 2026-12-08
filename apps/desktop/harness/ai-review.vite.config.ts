// "Review changes" window for an AI assistant's proposal (the REAL AiChangeReview) in real Chromium, with edits / deletes / member actions.
//   npx vite --config harness/ai-review.vite.config.ts     (serves :5362; PORT=... to move it)
//   OUT=<dir> node harness/ai-review-shots.mjs              (add BROKEN=1 to prove the overflow check fails on a deliberately broken row)
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
export default defineConfig({
  root: app,
  cacheDir: path.join(os.tmpdir(), `cipherline-ai-review-vite-cache-${process.env.TAG ?? 'x'}`),
  plugins: [react()],
  optimizeDeps: { entries: ['harness/ai-review.html'] },
  server: { host: '127.0.0.1', port: Number(process.env.PORT ?? 5362), strictPort: true, open: false },
  define: {
    'import.meta.env.VITE_APP_VERSION': JSON.stringify('1.0.23-harness'),
    'import.meta.env.VITE_BUILD_COMMIT': JSON.stringify('harness'),
  },
  resolve: { alias: [
    { find: '@cipherline/shared', replacement: process.env.SHARED_INDEX ?? path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
