/**
 * Linux, Secret Service backend (GNOME Keyring, KeePassXC, ...): let
 * Chromium's ASYNCHRONOUS key provider finish before safeStorage's first
 * SYNCHRONOUS call, so a keyring with no key for this app gets ONE key, not two.
 *
 * The bug (measured 2026-12-02/03 on an empty scratch GNOME Keyring with every
 * Secret Service call traced; numbers in the worklog entry for branch
 * claude/linux-oscrypt-double-key). Two clients inside our own browser process
 * each read-or-create the same keyring item (schema
 * `chrome_libsecret_os_crypt_password_v2`, attribute `application: Cipherline`):
 *
 *   A. Chromium's OSCryptAsync -> FreedesktopSecretKeyProvider: its own D-Bus
 *      client ("plain" session, item label "Cipherline Safe Storage"), started
 *      at start-up ONLY because cookie encryption is on (package.json
 *      `electronFuses.enableCookieEncryption`; with that fuse off it never
 *      appears on the bus);
 *   S. safeStorage's synchronous API -> Chromium's sync OSCrypt -> libsecret
 *      (DH session; it first writes the "Chrome Safe Storage Control" dummy
 *      item), on the main thread, at SecureStore's first `isEncryptionAvailable()`.
 *
 * The losing interleaving, as traced: A searches and finds nothing, but its
 * next step is posted to the MAIN thread, which is now parked inside S. S
 * searches (A has not created yet), finds nothing, creates key 1 and wraps
 * store.key with it. Then A resumes on its stale "not found" and creates key 2.
 * The keyring has no compare-and-set, so nothing stops it. Every later launch
 * takes whichever item the keyring returns first; when that is key 2,
 * `decryptString` throws and the store reports "locked" (StorageLockedScreen,
 * which reads as total data loss).
 *
 * The fix is ordering, not new crypto: await the async provider (the
 * process's one OSCryptAsync instance, which `safeStorage.isAsyncEncryptionAvailable()`
 * shares with cookie encryption) BEFORE the first sync call. Once it has
 * settled, the item exists and S's SearchItems finds it instead of creating a
 * second one.
 *
 * Bounded either way: a provider that never answers must not hold the store
 * closed. On timeout the caller goes ahead exactly as before (the old race,
 * never anything worse). When a keyring password dialog is known to be up
 * (keyring-preflight said so), the provider is waiting on the person, so the
 * budget is the same as the existing "someone else is creating the keyring"
 * wait; otherwise it has nothing to wait for and answers in tens of ms.
 *
 * Pure: the async probe is injected. No `electron` import (unit-testable).
 */

/** The provider has nothing to wait for (keyring already open): it answers in tens of ms. */
export const ASYNC_SETTLE_MS = 5_000;
/** A keyring password dialog is up and the provider is waiting on the person. */
export const ASYNC_SETTLE_PROMPT_MS = 5 * 60_000;

/**
 * Either settled answer means the same thing for the ordering: OSCryptAsync
 * has FINISHED initialising, so its Secret Service provider will not search or
 * create any more. 'available' does not by itself prove a keyring item exists
 * (measured: a locked keyring with no prompter still answers 'available', via
 * a fallback key); the sync call that follows decides that, as it always has.
 */
export type AsyncSettleResult =
    /** OSCryptAsync finished initialising and has an encryption key. */
    | 'available'
    /** OSCryptAsync finished initialising without one (refused, no service, ...). */
    | 'unavailable'
    /** Gave up waiting; the caller goes ahead as it always did. */
    | 'timeout'
    /** The probe threw. Same as timeout for the caller. */
    | 'error'
    /** This Electron has no async safeStorage API. Same as before this module existed. */
    | 'no-api';

/**
 * Only the Secret Service backend has the two clients sharing one item
 * namespace. KWallet's sync backend keeps its key in KWallet's own folder, and
 * basic_text has no keyring at all: there the call is skipped, so those paths
 * behave byte-for-byte as before.
 */
export function shouldSettleAsyncKeyProvider(platform: string, backend: string | null | undefined): boolean {
    return platform === 'linux' && backend === 'gnome_libsecret';
}

/** Which budget: the long one only when the preflight KNOWS a password dialog is coming. */
export function asyncSettleBudgetMs(promptExpected: boolean): number {
    return promptExpected ? ASYNC_SETTLE_PROMPT_MS : ASYNC_SETTLE_MS;
}

/**
 * Wait (asynchronously: the main thread keeps pumping) for the async provider.
 * Never throws, never rejects.
 */
export async function settleAsyncKeyProvider(
    isAsyncAvailable: (() => Promise<boolean>) | null | undefined,
    timeoutMs: number,
): Promise<AsyncSettleResult> {
    if (typeof isAsyncAvailable !== 'function') return 'no-api';
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeout = new Promise<'timeout'>(resolve => {
        timer = setTimeout(() => resolve('timeout'), Math.max(0, timeoutMs));
    });
    let probe: Promise<AsyncSettleResult>;
    try {
        probe = Promise.resolve(isAsyncAvailable()).then(
            (ok): AsyncSettleResult => (ok ? 'available' : 'unavailable'),
            (): AsyncSettleResult => 'error',
        );
    } catch {
        probe = Promise.resolve('error');
    }
    try {
        return await Promise.race([probe, timeout]);
    } finally {
        if (timer) clearTimeout(timer);
    }
}
