/**
 * The app's identity. Its NAME decides where all local data lives:
 * userData = <appData>/<name>, i.e. %APPDATA%\Cipherline, ~/Library/Application Support/Cipherline,
 * ~/.config/Cipherline. Every installed build has its encrypted store, keys and history there.
 *
 * Electron fixes the userData path the FIRST time anything resolves a path: app.getPath(...),
 * crashReporter.start(), and so on. Until app.setName() runs, the name is package.json's `name`
 * ("desktop"), not "Cipherline". So one early path lookup moves the whole app to an empty
 * <appData>/desktop folder. To the user that looks like lost messages: the app is signed out and
 * offers "recovery key or start fresh". This happened on 2026-12-02 with 0.1.10-staging.310, where
 * crashReporter.start() ran at module load, and hit every Windows and Mac PC that updated.
 *
 * So the name is set by electron/app-identity-init.ts, which main.ts imports FIRST, before any other
 * module can run. No `electron` import here, so the logic is unit-testable (app-identity.test.ts).
 */

/** Must stay equal to package.json build.productName: it is the folder every installed build already uses. */
export const APP_NAME = 'Cipherline';
/** Windows notification attribution / Action Center grouping. */
export const APP_USER_MODEL_ID = 'com.cipherline.desktop';

export interface IdentityApp {
    setName(name: string): void;
    setAppUserModelId(id: string): void;
}

export function applyAppIdentity(app: IdentityApp, platform: NodeJS.Platform): void {
    app.setName(APP_NAME);
    if (platform === 'win32') app.setAppUserModelId(APP_USER_MODEL_ID);
}
