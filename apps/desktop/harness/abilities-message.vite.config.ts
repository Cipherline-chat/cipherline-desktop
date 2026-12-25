// Handed messages and rules per item (§40, §41): the menu row, the two windows and Ability Check's try pages.
//   npx vite --config harness/abilities-message.vite.config.ts      (serves :5437)
//   node harness/abilities-message-shots.mjs <outDir>
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import * as path from 'path';
import * as os from 'os';
import { fileURLToPath } from 'url';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = path.resolve(__dirname, '..');
export default defineConfig({
    root: app,
    cacheDir: process.env.SR_CACHE ?? path.join(os.tmpdir(), 'vite-ab-message'),
    plugins: [react()],
    server: { host: '127.0.0.1', port: Number(process.env.SR_PORT ?? 5437), strictPort: true, open: false, fs: { allow: [path.resolve(app, '..', '..'), '/home/antigravity/Cipherline/node_modules'] } },
    resolve: { alias: [
        { find: /^(\.\.?\/)+hooks\/useServerRoster$/, replacement: path.resolve(__dirname, 'abilities-message-roster-stub.ts') },
        { find: /^(\.\.?\/)+hooks\/useEncryptedAvatar$/, replacement: path.resolve(__dirname, 'abilities-connections-avatar-stub.ts') },
        { find: '@cipherline/shared', replacement: path.resolve(app, '..', '..', 'packages', 'shared', 'index.ts') },
    ] },
});
