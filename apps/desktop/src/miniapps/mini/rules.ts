/**
 * Which open apps may stay in sight in the small window, and what the window says about them (contract §23). Pure.
 */
import { t } from '../../i18n';
import type { InstallMe } from '../api';
import { trustTierOf } from '../ui/appTrust';

export type MiniNeed = 'turn' | 'again' | 'ready';

/** Only Cipherline's own apps float, and none with a website view of the host's over its frame. (A video is fine: the
 *  player itself is what the small window then shows.) */
export function canFloat(me: Pick<InstallMe, 'trust' | 'capabilities'>): boolean {
    return trustTierOf(me) === 'cipherline' && !me.capabilities.includes('web.page');
}

export const needText = (need: MiniNeed): string => ({
    turn: t('Your turn'),
    again: t('Wants to play again'),
    ready: t('Ready to start'),
}[need]);

/** The app's own word for a room, where the host knows it. Whole sentences: a word can not be slotted into them. */
export type RoomWord = 'table' | 'party' | 'room';
export const roomWord = (appId: string): RoomWord =>
    appId === 'cl.partynight' || appId === 'cl.watchparty' ? 'party' : appId === 'cl.boardnight' || appId === 'cl.wordnight' ? 'table' : 'room';

/** How long a window stays after its game ended or its room closed, so one can still see how. */
export const MINI_END_MS = 4_000;
/** One more calm pulse when the member has not come back. */
export const MINI_REMIND_MS = 20_000;
