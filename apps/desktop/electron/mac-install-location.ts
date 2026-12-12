/**
 * mac-install-location — can Squirrel.Mac actually replace THIS app bundle?
 *
 * Why (owner 2026-12-12, macOS: "the update downloads, the app restarts, and the
 * same update is offered again"): Squirrel.Mac's ShipIt swaps the running .app
 * for the downloaded one. It cannot when the app runs from a mounted disk image
 * (/Volumes/…, read-only), from Gatekeeper's randomized read-only copy
 * (…/AppTranslocation/…, what a freshly downloaded app launched from Downloads
 * gets), or from a folder the user cannot write to. ShipIt then fails after the
 * app has quit and the old bundle is relaunched — to the user that is an
 * endless "update, restart, same update" loop with no error shown.
 *
 * `checkMacInstallLocation` is the pure verdict; main.ts asks it before an
 * install is handed over and, on `not-installable`, offers "Move to
 * Applications" (app.moveToApplicationsFolder) instead of looping.
 *
 * No `electron` import: unit-testable (mac-install-location.test.ts).
 */

export type MacInstallProblem = 'disk-image' | 'translocated' | 'not-writable';
export type MacInstallLocation = { ok: true } | { ok: false; problem: MacInstallProblem; bundlePath: string };

/** `/Applications/Cipherline.app/Contents/MacOS/Cipherline` -> `/Applications/Cipherline.app` (null when not inside a .app). */
export function bundlePathOf(exePath: string): string | null {
    const i = exePath.indexOf('.app/');
    return i < 0 ? null : exePath.slice(0, i + 4);
}

export interface MacInstallLocationDeps {
    /** process.execPath / app.getPath('exe'). */
    exePath: string;
    /** fs.accessSync(p, W_OK) succeeded. */
    isWritable(p: string): boolean;
}

export function checkMacInstallLocation(d: MacInstallLocationDeps): MacInstallLocation {
    const bundle = bundlePathOf(d.exePath);
    // Not a packaged .app (dev run): nothing to say, the updater is off there anyway.
    if (!bundle) return { ok: true };
    if (bundle.startsWith('/Volumes/')) return { ok: false, problem: 'disk-image', bundlePath: bundle };
    if (bundle.includes('/AppTranslocation/')) return { ok: false, problem: 'translocated', bundlePath: bundle };
    const parent = bundle.slice(0, bundle.lastIndexOf('/')) || '/';
    // ShipIt renames the bundle inside its parent folder, so it needs write access to both.
    if (!d.isWritable(parent) || !d.isWritable(bundle)) return { ok: false, problem: 'not-writable', bundlePath: bundle };
    return { ok: true };
}

/** Plain-language text for the dialog (no paths: they hold the user's account name). */
export function macInstallProblemText(p: MacInstallProblem): { title: string; detail: string } {
    const why = p === 'disk-image'
        ? 'Cipherline is running straight from the downloaded disk image.'
        : p === 'translocated'
            ? 'macOS is running Cipherline from a temporary, read-only copy because it was never moved out of Downloads.'
            : 'Cipherline is in a folder your account cannot change.';
    return {
        title: 'Move Cipherline to Applications to update',
        detail: `${why} macOS cannot replace it there, so the update would restart the app and offer itself again. Move it to the Applications folder and Cipherline will update normally.`,
    };
}
