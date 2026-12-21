/**
 * Electron entry point (package.json "main"). Chooses between:
 *   - the app (./main.ts);
 *   - the out-of-process screen-share source lister (./sources-helper.ts),
 *     which is the same executable started with SOURCES_HELPER_FLAG — see
 *     pickerEnumeration in ./capture-flags.ts;
 *   - the storage shell (./storage-shell.ts), when the user's chosen storage
 *     folder is missing or a storage move is in flight — see
 *     docs/plans/desktop-storage-location.md.
 *
 * Has to be a separate file: main.ts and the modules it imports do real work
 * at load time (paths under the user's profile, the single-instance lock,
 * secure storage), none of which may happen in the helper or the shell.
 * Keep this file to the one decision — nothing else loads before it is made.
 */
import { isSourcesHelperArgv } from './sources-helper-protocol';

/**
 * Keep V8's compiled form of the main process's own files (main.ts alone is ~9k lines plus its
 * imports) in the profile, so a launch reads bytecode instead of parsing and compiling ~all of it
 * again. Node keys every entry by the file's content hash, the V8 version and its flags, so an
 * updated app or a different Electron never reads a stale entry. A failure just means no cache.
 * Only the app role calls this (after the storage decision, so it lands in the real userData).
 */
function enableMainCompileCache(): void {
    if (process.env.CIPHERLINE_NO_COMPILE_CACHE) return; // kill switch, and the A/B switch for timing
    try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { app } = require('electron') as typeof import('electron');
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const nodeModule = require('node:module') as typeof import('node:module') & { enableCompileCache?: (dir?: string) => unknown };
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const path = require('node:path') as typeof import('node:path');
        nodeModule.enableCompileCache?.(path.join(app.getPath('userData'), 'main-compile-cache'));
    } catch { /* no cache: slower start, nothing else */ }
}

// require(), not import: the load must be conditional and synchronous, and
// a static import of any of these files would run its side effects in every role.
if (isSourcesHelperArgv(process.argv)) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require('./sources-helper');
} else {
    // Name the app first (it fixes the default userData folder), then decide
    // where the data is: storage-boot points userData at a chosen folder, or
    // says the folder is missing / a move is pending.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require('./app-identity-init');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { decideStorageBoot } = require('./storage-boot') as typeof import('./storage-boot');
    const boot = decideStorageBoot();
    if (boot.decision.kind === 'missing' || boot.decision.kind === 'move') {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        (require('./storage-shell') as typeof import('./storage-shell')).runStorageShell(boot.bootstrapDir, boot.decision);
    } else {
        enableMainCompileCache();
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        require('./main');
    }
}
