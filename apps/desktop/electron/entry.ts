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
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        require('./main');
    }
}
