// The REAL emoji picker (EmojiPickerPopover) with the "Other servers" sections, Hide / Hidden, and a pick
// that is carried as bytes. Network, the on-device store and the image loader are stubbed.
//   npx vite --config harness/other-server-emojis.vite.config.ts      (serves :5533)
//   node harness/other-server-emojis-shots.mjs                        (env: OUT=<dir>)
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import * as path from 'path'
import * as os from 'os'
import { fileURLToPath } from 'url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(__dirname, '..')
const stub = (f: string) => path.resolve(__dirname, 'other-server-emojis-stubs', f)
export default defineConfig({
  root: app,
  cacheDir: path.join(os.tmpdir(), 'vite-other-server-emojis-harness'),
  plugins: [react()],
  server: { host: '127.0.0.1', port: 5533, strictPort: true, open: false },
  resolve: { alias: [
    { find: /^(\.\.?\/)+utils\/secureLocalStore$/, replacement: stub('secureLocalStore.ts') },
    { find: /^(\.\.?\/)+secureLocalStore$/, replacement: stub('secureLocalStore.ts') },
    { find: /^(\.\.?\/)+(utils\/)?personalEmoji\/service$/, replacement: stub('personalService.ts') },
    { find: /^(\.\.?\/)+hooks\/usePersonalEmojis$/, replacement: stub('usePersonalEmojis.ts') },
    { find: /^(\.\.?\/)+hooks\/useServerEmojiUrl$/, replacement: stub('useServerEmojiUrl.ts') },
    { find: /^(\.\.?\/)+serverEmojiLoader$/, replacement: stub('serverEmojiLoader.ts') },
    { find: /^(\.\.?\/)+utils\/otherServerEmojis$/, replacement: stub('otherServerEmojisIndex.ts') },
    { find: /^\.\/useAddMyEmoji$/, replacement: stub('useAddMyEmoji.tsx') },
    { find: '@cipherline/shared', replacement: path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
  ] },
})
