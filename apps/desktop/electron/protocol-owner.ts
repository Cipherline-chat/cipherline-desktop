/**
 * Who owns `cipherline://` on Windows when both Electron and Cipherline Next are installed.
 *
 * Windows users are moving to Next, so Next owns the scheme while it is installed. Electron
 * used to call `setAsDefaultProtocolClient` on every start (and its installer rewrites the key
 * on every update), which took the links back each time. Now Electron, on Windows, defers:
 * when a Next install exists it never claims the scheme, and if the key still points at an
 * Electron exe (its own installer just rewrote it) it points it back at Next.
 *
 * Mac and Linux never reach this: Next is Windows-only, so they keep Electron's own claim.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

export const NEXT_EXE = 'cipherline-next.exe';
/** Tauri's currentUser NSIS install dir is `%LOCALAPPDATA%\<productName>`; `Programs\` is the older/MSI-style spot. */
export const NEXT_INSTALL_DIRS = ['Cipherline Next', path.join('Programs', 'Cipherline Next')];

/** The installed Next exe for this user, or null. */
export function findInstalledNext(localAppData: string | undefined, exists: (p: string) => boolean = fs.existsSync): string | null {
    if (!localAppData) return null;
    for (const d of NEXT_INSTALL_DIRS) {
        const p = path.win32.join(localAppData, d, NEXT_EXE);
        if (exists(p)) return p;
    }
    return null;
}

/** The exe named by a `shell\open\command` default value (`"C:\x\y.exe" "%1"`), or null. */
export function exeFromCommand(cmd: string): string | null {
    const m = /^\s*"([^"]+)"/.exec(cmd) ?? /^\s*(\S+)/.exec(cmd);
    return m ? m[1] : null;
}

/** True when the registered command already launches `exe` (case-insensitive path compare). */
export function commandPointsAt(cmd: string | null, exe: string): boolean {
    const have = cmd ? exeFromCommand(cmd) : null;
    return !!have && have.toLowerCase() === exe.toLowerCase();
}

/** The command Next's own registration writes (deeplink_host.rs): `"<exe>" "%1"`. */
export const commandFor = (exe: string): string => `"${exe}" "%1"`;
