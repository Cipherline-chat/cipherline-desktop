import { msg } from '../i18n';
/**
 * The short lines under the loading screen: a tip, or something dry, changing
 * every few seconds while the app gets ready (components/LoadingTip.tsx).
 *
 * House rules (the test enforces the checkable ones):
 *   - Plain or dry. Never a pun, and nothing nautical (no sea, bubble, dive,
 *     wave, tide, swim, fish...). The wait is not the place to try hard.
 *   - A tip says only what the app actually does. A joke never claims work the
 *     app is not doing.
 *   - Short enough for one line on a small window.
 *   - Static strings only: nothing here reads the user's data.
 */

export const LOADING_TIPS: readonly string[] = [
    // Tips
    msg('Messages are encrypted before they leave this device.'),
    msg('Every keyboard shortcut can be changed in Settings.'),
    msg('Your mute shortcut works even when Cipherline is in the background.'),
    msg('Type # in a server channel to link to another channel.'),
    msg('Type @ to mention someone.'),
    msg('Right-click the DMs button for Mark all as read.'),
    msg('Esc closes whatever is on top.'),
    msg('Safety numbers let you check you are talking to who you think you are.'),
    msg('The Screen Lock hides everything until you enter your PIN.'),
    msg('Encrypted backups can go to a local folder or to Google Drive.'),
    msg('You can message yourself. Search your own name.'),
    msg('Stop watching a screen share and it stops using your bandwidth.'),
    msg('A reaction that did not go through turns red, with Retry and Remove.'),
    msg('The padlock in a call tells you if anyone in it is not encrypted.'),
    msg('A pill at the edge of the channel list points to unread channels out of view.'),
    msg('Echo cancellation is on by default. It lives in Settings, under Voice and Video.'),
    msg('Pressing ? outside a text box shows every shortcut.'),
    msg('Your recovery key is in Settings. Keep a copy somewhere that is not this computer.'),
    // Dry
    msg('We cannot read your messages. It saves us a lot of time.'),
    msg('The bar below has no percentage. We would be guessing.'),
    msg('We did consider a progress bar that lies. We did not.'),
    msg('No ads were loaded during this wait.'),
    msg('This line has been read by more people than most documentation.'),
    msg('If this takes long enough, you can read all of these.'),
    msg('The next line is not better.'),
    msg('Please remain seated. You are already seated. Good.'),
    msg('A watched app loads at exactly the same speed.'),
    msg('No account manager has been assigned to this loading screen.'),
    msg('Loading screens are the elevator music of apps.'),
    msg('Status: loading. Mood: professional.'),
    msg('This is the part where we pretend this is deliberate.'),
    msg('Still here. So are you.'),
    msg('Nothing on this screen is the app. It is nearly here.'),
    msg('Fun fact: this is not a fun fact.'),
    msg('Somewhere, a server is relaying something it cannot read.'),
    msg('You could be looking at a spinner. Consider yourself upgraded.'),
    msg('Reading this counts as productive. We have decided.'),
    msg('Nobody has ever been faster by refreshing.'),
    msg('This screen is the only part of the app we are sure about right now.'),
    msg('Patience is the one feature this screen exists to test.'),
];

/** How long each line stays up. */
export const TIP_MS = 3000;

/** The line to show `elapsedMs` into the wait, starting from `start`. Pure. */
export function tipAt(elapsedMs: number, start: number, lines: readonly string[] = LOADING_TIPS): string {
    const n = lines.length;
    if (n === 0) return '';
    const step = Math.max(0, Math.floor(elapsedMs / TIP_MS));
    return lines[(((start + step) % n) + n) % n];
}

/** A random place in the list to begin, so every launch does not open on the same line. */
export function pickTipStart(rng: () => number = Math.random, lines: readonly string[] = LOADING_TIPS): number {
    return lines.length === 0 ? 0 : Math.floor(rng() * lines.length) % lines.length;
}
