/**
 * What people read about each ability (contract §31): the install question, the app's details, the "needs your OK" list of an
 * update and the member's Connections page all take their words from here. One place; plain American English.
 */
import type { Miniapps } from '@cipherline/shared';
import { t } from '../../i18n';

/**
 * The version of the sentences a member says yes to. It is stored with each yes; raise it when a question changes in what it
 * promises. An app can never pass text of its own into these questions.
 */
export const ABILITY_WORDS_VERSION = 1;

/** Fixed words of the linked account question (legal review 4). */
export const accountShownSentence = (): string => t('Your name, picture and where your character is will be shown to people who open this app.');

/** One line of Settings → Privacy → Connections. `what`: `account.steam`, `status`, `call.proximity` or `links:<site>`. */
export function yesWords(what: string): string {
    if (what === 'account.steam') return t('See your Steam ID');
    if (what === 'account.minecraft') return t('Know which Minecraft player you are');
    if (what.startsWith('account.')) return t('Know which player you are');
    if (what === 'status') return t('Show what you are doing in it as your status');
    if (what === 'call.proximity') return t('Change how loud you hear people in a call');
    if (what.startsWith('links:')) return t('Open links to {site} without asking', { site: what.slice(6) });
    return what;
}

export interface AbilityWords { label: string; hint: string; risky: boolean }

/** §31.6: the abilities a Not reviewed app's warning names before it opens (the admin's sheet lists every one). */
export const UNREVIEWED_WARNED: readonly Miniapps.AbilityCapability[] = ['net.transfer', 'helper', 'account.link', 'call.proximity', 'message.pick'];

export function abilityWords(cap: Miniapps.AbilityCapability, app: string): AbilityWords {
    const words: Record<Miniapps.AbilityCapability, () => AbilityWords> = {
        'files.pick': () => ({ risky: false, label: t('Open files you pick or drop on it'), hint: t('Only the files you choose, never folders or where they are on your computer. {app} can read what is in them.', { app }) }),
        'net.transfer': () => ({ risky: true, label: t('Send files to its websites and download from them'), hint: t('Only after you press a button, and only to the websites listed for it. A download always asks where to save and is never opened.') }),
        'links': () => ({ risky: false, label: t('Open links and join games when you press them'), hint: t('Cipherline shows you the whole address and asks first. It only opens a web page or a game link, and never starts a program itself.') }),
        'identity': () => ({ risky: false, label: t('Prove to its website which member is asking'), hint: t('A short-lived pass with the stand-in id and what that member may do here. Never your account, name or email.') }),
        'account.link': () => ({ risky: true, label: t('Know which player you are in a game, if you say yes'), hint: t('Through your Steam account or a code typed in the game. Each person is asked first, and can take it back any time in Settings, Privacy, Connections.') }),
        'helper': () => ({ risky: true, label: t('Control a program an admin runs, such as a game server'), hint: t('An admin connects it. Cipherline checks who may do what before anything is sent, and lists what was done.') }),
        'status': () => ({ risky: false, label: t('Show what you are doing in it as your status, if you say yes'), hint: t('Each person is asked first. It follows your privacy settings, and {app} never sees anybody else\'s status.', { app }) }),
        'call.proximity': () => ({ risky: true, label: t('Change how loud you hear people in a call, if you switch it on'), hint: t('Only on your own device, never louder than you set. {app} hears nothing. It is for comfort, not secrecy: the sound still reaches your device.', { app }) }),
        'message.pick': () => ({ risky: false, label: t('Receive a message you hand to it'), hint: t('Only that one message, when you choose it from the right-click menu. It reads nothing else.') }),
        'access.scoped': () => ({ risky: false, label: t('Let some roles or people, and not others, change certain things in it'), hint: t('You pick them in a Cipherline window. {app} only learns how many were picked.', { app }) }),
    };
    return words[cap]();
}
