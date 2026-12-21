/**
 * Linux: remember WHICH wallet backend wrapped store.key, and keep using it.
 *
 * The gap this closes. `store.key` is wrapped by Chromium's OSCrypt with a password that lives in ONE wallet:
 * KWallet 6, KWallet 5, KWallet 4 or the Secret Service (GNOME Keyring, KeePassXC, ksecretd). Chromium
 * re-picks that backend on EVERY launch from the desktop environment variables (XDG_CURRENT_DESKTOP,
 * KDE_SESSION_VERSION, DESKTOP_SESSION). The app never set `--password-store`, so a launch whose environment
 * differs from the one that wrapped the key (the relaunch an update performs, an autostart entry, a different
 * shell, KDE 5 -> 6) picks another backend. The wallet password the person types is then right, the wallet
 * opens, and the unwrap still fails: the key is not in that wallet. The result is the locked-store screen that
 * asks for the recovery key. Nothing is lost (store.key and the vault are never touched), but a person without
 * the recovery key is stuck.
 *
 * What this module decides (pure; no `electron` import, unit-tested):
 *   1. PIN: once an unwrap has worked, the backend is written to `keyring-backend.json` and the next launches
 *      start Chromium with `--password-store=<that backend>` before `ready`. A key can only be opened by the
 *      backend that wrapped it, so pinning it can never make a working store worse.
 *   2. SEARCH: a store that is locked because the unwrap FAILED (the wallet answered) and that has no pin yet
 *      (every install made before this change) is retried by relaunching once per other real backend, in a
 *      fixed order, until one opens it. Bounded by the `tried` list the relaunch carries; never loops.
 *      Nothing is deleted or rewritten by a try. The only side effect a wrong backend can have is that its
 *      wallet service creates an unused "Cipherline Safe Storage" entry when it holds none.
 *
 * Never pins `basic_text`: that backend is the weak fallback, and pinning it would stop a later real wallet
 * from being used.
 */
import * as nodeFs from 'fs';
import * as nodePath from 'path';

export const PIN_FILE = 'keyring-backend.json';
export const PW_TRY_ARG = '--cl-pw-try=';
export const PW_TRIED_ARG = '--cl-pw-tried=';

/** `safeStorage.getSelectedStorageBackend()` name -> `--password-store` value. */
const SWITCH_BY_BACKEND: Readonly<Record<string, string>> = {
    gnome_libsecret: 'gnome-libsecret',
    kwallet: 'kwallet',
    kwallet5: 'kwallet5',
    kwallet6: 'kwallet6',
};
const KNOWN_SWITCHES: ReadonlySet<string> = new Set(Object.values(SWITCH_BY_BACKEND));
/** Search order for a store with no pin: the newest KDE first, the Secret Service last. */
export const SEARCH_ORDER: readonly string[] = ['kwallet6', 'kwallet5', 'kwallet', 'gnome-libsecret'];

export function backendToSwitch(backend: string | null | undefined): string | null {
    return backend && Object.prototype.hasOwnProperty.call(SWITCH_BY_BACKEND, backend) ? SWITCH_BY_BACKEND[backend] : null;
}

export function parsePin(text: string | null): string | null {
    if (!text) return null;
    try {
        const v = JSON.parse(text) as { passwordStore?: unknown };
        return typeof v?.passwordStore === 'string' && KNOWN_SWITCHES.has(v.passwordStore) ? v.passwordStore : null;
    } catch { return null; }
}

export function readPin(dir: string, fs: Pick<typeof nodeFs, 'readFileSync'> = nodeFs): string | null {
    try { return parsePin(fs.readFileSync(nodePath.join(dir, PIN_FILE), 'utf8')); } catch { return null; }
}

/** Writes only a real keyring backend, only when it changed. Cosmetic on failure (no pin = today's behaviour). */
export function writePin(
    dir: string, backend: string | null | undefined, current: string | null,
    fs: Pick<typeof nodeFs, 'writeFileSync' | 'renameSync'> = nodeFs,
): boolean {
    const sw = backendToSwitch(backend);
    if (!sw || sw === current) return false;
    try {
        const p = nodePath.join(dir, PIN_FILE);
        fs.writeFileSync(p + '.tmp', JSON.stringify({ passwordStore: sw, at: new Date().toISOString() }), { mode: 0o600 });
        fs.renameSync(p + '.tmp', p);
        return true;
    } catch { return false; }
}

function argValue(argv: readonly string[], prefix: string): string | null {
    const a = argv.find(x => x.startsWith(prefix));
    return a ? a.slice(prefix.length) : null;
}

export function triedFromArgv(argv: readonly string[]): string[] {
    return (argValue(argv, PW_TRIED_ARG) ?? '').split(',').filter(s => KNOWN_SWITCHES.has(s));
}

/**
 * The `--password-store` value to set before `ready`, or null to leave Chromium's own choice alone.
 * A value the person or a launcher already passed always wins (never override an explicit flag).
 */
export function decidePasswordStore(input: { platform: string; argv: readonly string[]; pin: string | null }): string | null {
    if (input.platform !== 'linux') return null;
    if (input.argv.some(a => a === '--password-store' || a.startsWith('--password-store='))) return null;
    const trying = argValue(input.argv, PW_TRY_ARG);
    if (trying && KNOWN_SWITCHES.has(trying)) return trying;
    return input.pin;
}

/**
 * After the store opened: the backend to record, or null. Only on a real keyring, only for a `v11` key file
 * (a `v10` file was wrapped by the hard-coded-key fallback, which no wallet holds).
 */
export function backendToPin(input: {
    platform: string; storeStatus: string; keyringState: string; backend: string | null; wrappedPrefix: string | null;
}): string | null {
    if (input.platform !== 'linux' || input.storeStatus !== 'ok' || input.keyringState !== 'unlocked') return null;
    if (input.wrappedPrefix !== 'v11') return null;
    return backendToSwitch(input.backend) ? input.backend : null;
}

/**
 * After the store came up LOCKED: the next backend to relaunch with, or null (stop; the recovery-key screen it is).
 * Only when the wallet ANSWERED (`unlocked`) or was absent (`no-service`) yet the unwrap failed, the key file is
 * a wrapped `v11`, nothing is pinned yet, and a backend is left that was not tried.
 */
export function nextBackendToTry(input: {
    platform: string; storeStatus: string; keyringState: string; backend: string | null;
    wrappedPrefix: string | null; pin: string | null; argv: readonly string[];
}): { next: string; tried: string[] } | null {
    if (input.platform !== 'linux' || input.storeStatus !== 'locked') return null;
    if (input.keyringState !== 'unlocked' && input.keyringState !== 'no-service') return null;
    if (input.wrappedPrefix !== 'v11') return null;
    if (input.pin) return null; // a pinned backend that fails is not a flip: do not wander
    if (input.argv.some(a => a === '--password-store' || a.startsWith('--password-store='))) return null;
    const tried = triedFromArgv(input.argv);
    const cur = backendToSwitch(input.backend);
    if (cur && !tried.includes(cur)) tried.push(cur);
    const next = SEARCH_ORDER.find(b => !tried.includes(b));
    return next ? { next, tried: [...tried] } : null;
}

/** argv for the relaunch: the try arguments replaced, everything else kept. */
export function withTryArgs(argv: readonly string[], next: string, tried: readonly string[]): string[] {
    return [
        ...argv.filter(a => !a.startsWith(PW_TRY_ARG) && !a.startsWith(PW_TRIED_ARG)),
        PW_TRY_ARG + next, PW_TRIED_ARG + tried.join(','),
    ];
}
