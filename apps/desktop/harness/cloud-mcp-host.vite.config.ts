// Cloud AI connector QA harness (docs/plans/cloud-mcp.md section 8): the REAL CloudReviewHost (+ AiChangeReview) and the REAL
// Settings → Advanced AI cards (CloudAiSettings) inside the real settings shell classes; network stubbed.
//   PORT=5397 npx vite --config harness/cloud-mcp-host.vite.config.ts
//   node harness/cloud-mcp-host-shots.mjs [scene ...]     (env: OUT=<dir> GRID=<dir> SIZES=... THEMES=...; scene `broken` is the positive control)
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
const stubs = path.resolve(__dirname, 'dialogs-wave3-stubs.ts')
export default defineConfig({
  root: app,
  cacheDir: path.join(os.tmpdir(), `cipherline-cloud-mcp-host-vite-cache-${process.env.TAG ?? 'cmh'}`),
  plugins: [react()],
  optimizeDeps: { entries: ['harness/cloud-mcp-host.html'] },
  server: { host: '127.0.0.1', port: Number(process.env.PORT ?? 5397), strictPort: true, open: false },
  define: {
    'import.meta.env.VITE_APP_VERSION': JSON.stringify('1.0.23-harness'),
    'import.meta.env.VITE_BUILD_COMMIT': JSON.stringify('harness'),
  },
  resolve: { alias: [
    { find: /^(\.\.?\/)+contexts\/AuthContext$/, replacement: stubs },
    { find: /^(\.\.?\/)+contexts\/ToastContext$/, replacement: stubs },
    { find: /^(\.\.?\/)+contexts\/SubscriptionContext$/, replacement: stubs },
    { find: /^(\.\.?\/)+(utils\/)?secureLocalStore$/, replacement: stubs },
    { find: /^(\.\.?\/)+utils\/mcpAssistant\/wiring$/, replacement: path.resolve(__dirname, 'cloud-mcp-host-wiring-stub.ts') },
    { find: '@cipherline/shared', replacement: process.env.SHARED_INDEX ?? path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
