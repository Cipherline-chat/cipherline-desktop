/**
 * The AppImage on a Linux that blocks its sandbox (Ubuntu 24.04 and newer).
 *
 * Measured 2026-11-02 on Ubuntu 24.04.4 (kernel.apparmor_restrict_unprivileged_userns = 1) with
 * the staging AppImage from our own update host:
 *   - the bare binary refuses to start: "The SUID sandbox helper binary was found, but is not
 *     configured correctly" (an AppImage cannot carry a setuid helper, and Ubuntu denies the
 *     unprivileged user namespace that would replace it);
 *   - the AppImage itself DOES start - electron-builder's AppRun probes `unshare -Ur true`, sees
 *     it fail, and adds --no-sandbox without saying a word (running its AppRun and listing the
 *     processes shows `--no-sandbox` on the browser process). The sandbox is what contains a
 *     compromised renderer; this is the one build of Cipherline that quietly drops it;
 *   - it also does not start at all without libfuse2, which Ubuntu 24.04 no longer ships.
 * The .deb has neither problem: it installs its own AppArmor profile (userns allowed for
 * /opt/Cipherline/cipherline) and falls back to a setuid chrome-sandbox.
 *
 * We cannot change what the AppRun does, and we do not add or remove --no-sandbox ourselves
 * (the sandbox is not ours to weaken, nor can the app re-enable it after launch). What the app
 * can do is not let it be silent: say so ONCE (the answer is remembered), and offer two ways out:
 * a copy-paste command that installs an AppArmor profile allowing user namespaces for this exact
 * AppImage file (the documented Ubuntu 24.04 remedy for AppImages; the profile is "default_allow",
 * i.e. it confines nothing, it only grants `userns`), or the .deb. Nothing here changes the system
 * by itself: the person runs the command with sudo. It has not been run against a live AppImage
 * by the author (see the worklog). Copying remembers nothing: if the fix did not take, the next
 * launch is still unsandboxed and the notice comes back; if it did, the launch is sandboxed and silent.
 *
 * Deliberately free of any `electron` import: main.ts hands the few things it needs in.
 */

export interface SandboxFacts {
    platform: string;
    /** app.isPackaged: a dev run (npm run dev:windows, a smoke test) is the developer's own business. */
    packaged: boolean;
    /** process.env.APPIMAGE: set by the AppImage runtime, absent for the .deb and the unpacked build. */
    appImageEnv: string | undefined;
    /** app.commandLine.hasSwitch('no-sandbox'). */
    noSandboxSwitch: boolean;
    /** CIPHERLINE_SMOKE_TEST is set (CI starts the unpacked build under Xvfb, sandbox off). */
    smokeTest: boolean;
}

/** Is this an AppImage that is running without Chromium's sandbox? */
export function appImageIsUnsandboxed(f: SandboxFacts): boolean {
    return f.platform === 'linux' && f.packaged && !f.smokeTest && !!f.appImageEnv && f.noSandboxSwitch;
}

/**
 * The AppArmor profile that lets THIS AppImage file create user namespaces. Returns null when the
 * path holds anything we cannot put in a profile or a shell heredoc safely (we then offer only the
 * .deb rather than a command we are unsure of). Path must be absolute.
 */
export function appArmorFixCommand(appImagePath: string | undefined): string | null {
    if (!appImagePath || !appImagePath.startsWith('/')) return null;
    // Conservative whitelist: letters, digits and . _ - + / @ , = and space-free paths only.
    if (!/^[A-Za-z0-9._+\-/@,=]+$/.test(appImagePath) || appImagePath.includes('..')) return null;
    return [
        'sudo tee /etc/apparmor.d/cipherline-appimage >/dev/null <<\'EOF\'',
        'abi <abi/4.0>,',
        'include <tunables/global>',
        `profile cipherline-appimage ${appImagePath} flags=(default_allow) {`,
        '  userns,',
        '}',
        'EOF',
        'sudo apparmor_parser -r /etc/apparmor.d/cipherline-appimage',
    ].join('\n');
}

export const SANDBOX_NOTICE = {
    title: 'One more step for Cipherline’s security sandbox',
    message: 'Your Linux blocks the sandbox for AppImages, so Cipherline started without it.',
    detail:
        'Ubuntu 24.04 and newer do not let an AppImage use Chromium’s sandbox unless it is allowed once. ' +
        'Until then Cipherline runs without it: your messages are still end-to-end encrypted on your device, ' +
        'but the sandbox is what keeps a compromised web page from reaching the rest of your computer.\n\n' +
        'The fix takes one minute: “Copy fix command”, paste it into a terminal (it asks for your password), ' +
        'then restart Cipherline. It allows only this AppImage file to use the sandbox and can be undone with: ' +
        'sudo rm /etc/apparmor.d/cipherline-appimage && sudo apparmor_parser -R /etc/apparmor.d/cipherline-appimage\n\n' +
        'Or install the .deb from cipherline.chat/download (Debian, Ubuntu), which sets this up for you.\n\n' +
        'This message is shown once.',
    detailNoCommand:
        'Ubuntu 24.04 and newer do not let an AppImage use Chromium’s sandbox. Until it is allowed, Cipherline ' +
        'runs without it: your messages are still end-to-end encrypted on your device, but the sandbox is what ' +
        'keeps a compromised web page from reaching the rest of your computer.\n\n' +
        'For full protection install the .deb from cipherline.chat/download (Debian, Ubuntu): it sets the ' +
        'sandbox up for you.\n\nThis message is shown once.',
    copiedMessage: 'Fix command copied',
    copiedDetail: 'Paste it into a terminal and press Enter, then quit and reopen Cipherline. If the sandbox is ' +
        'still off, this message will appear again.',
    buttons: ['Copy fix command', 'Continue without the sandbox', 'Quit'],
    buttonsNoCommand: ['Continue without the sandbox', 'Quit'],
} as const;

/**
 * What the dialog's answer means. `hasCommand` says whether the first button is the copy button.
 * Copying remembers nothing (so the notice returns if the fix did not take); Continue remembers
 * (shown once); Quit quits.
 */
export function sandboxNoticeOutcome(response: number, hasCommand: boolean): { quit: boolean; remember: boolean; copy: boolean } {
    const i = hasCommand ? response : response + 1; // normalise to the 3-button numbering
    if (i === 0) return { quit: false, remember: false, copy: true };
    if (i === 1) return { quit: false, remember: true, copy: false };
    return { quit: true, remember: false, copy: false };
}

export interface SandboxNoticeDeps {
    facts: SandboxFacts;
    /** Has this been shown and answered already? */
    suppressed: () => boolean;
    /** Remember that, content-free (a marker file). */
    remember: () => void;
    copyToClipboard: (text: string) => void;
    showMessageBox: (opts: {
        type: 'warning' | 'info'; title: string; message: string; detail: string; buttons: string[];
        defaultId: number; cancelId: number; noLink: boolean;
    }) => Promise<{ response: number }>;
    quit: () => void;
    log: (line: string) => void;
}

/**
 * Tell the person once (never blocks startup: the caller does not await it). Returns whether a
 * notice was shown, for the tests.
 */
export async function warnIfAppImageUnsandboxed(d: SandboxNoticeDeps): Promise<boolean> {
    if (!appImageIsUnsandboxed(d.facts)) return false;
    d.log('[Main] AppImage is running without the Chromium sandbox (the AppRun adds --no-sandbox where user namespaces are blocked)');
    let suppressed = false;
    try { suppressed = d.suppressed(); } catch { suppressed = false; }
    if (suppressed) return false;
    const command = appArmorFixCommand(d.facts.appImageEnv);
    const hasCommand = command !== null;
    try {
        const r = await d.showMessageBox({
            type: 'warning',
            title: SANDBOX_NOTICE.title,
            message: SANDBOX_NOTICE.message,
            detail: hasCommand ? SANDBOX_NOTICE.detail : SANDBOX_NOTICE.detailNoCommand,
            buttons: hasCommand ? [...SANDBOX_NOTICE.buttons] : [...SANDBOX_NOTICE.buttonsNoCommand],
            defaultId: 0,
            cancelId: hasCommand ? 1 : 0,
            noLink: true,
        });
        const out = sandboxNoticeOutcome(r.response, hasCommand);
        if (out.copy && command) {
            d.copyToClipboard(command);
            await d.showMessageBox({
                type: 'info', title: SANDBOX_NOTICE.title, message: SANDBOX_NOTICE.copiedMessage,
                detail: SANDBOX_NOTICE.copiedDetail, buttons: ['OK'], defaultId: 0, cancelId: 0, noLink: true,
            });
        }
        if (out.remember) { try { d.remember(); } catch { /* it will simply be shown again */ } }
        if (out.quit) d.quit();
    } catch (err) {
        d.log(`[Main] sandbox notice failed: ${(err as Error)?.message ?? 'unknown'}`);
        return false;
    }
    return true;
}
