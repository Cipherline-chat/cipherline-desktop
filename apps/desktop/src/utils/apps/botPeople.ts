/**
 * A bot behaves like just another user (owner rule), except that it is messaged in its bot DM: it holds none of the
 * keys a person-to-person chat or a group is encrypted to. Every surface that has only an account id asks here whether
 * that account is a bot, and "Message" opens the bot DM. No friendship is needed.
 *
 * What is learned: the friends list, profile reads, server app lists and open bot DMs.
 */
import { appsUsable } from './appsClient';
import { listAppDmThreads, requestOpenAppDm } from './appDms';
import { knownServerBotByUser } from './serverBots';
import { forgetNotedBots, noteBot, notedBot, type BotRef } from './botRegistry';

export { noteBot };
export type { BotRef };

export function botOf(userId: string | null | undefined): BotRef | null {
    if (!userId) return null;
    const id = userId.toLowerCase();
    const hit = notedBot(id) ?? knownServerBotByUser(id);
    if (hit) return { appId: hit.appId, name: hit.name };
    const th = listAppDmThreads().find((x) => x.botUserId === id);
    return th ? { appId: th.appId, name: th.name } : null;
}

/** Whether to offer "Message" on a bot. An account that may not (under 18) is told why when the DM opens. */
export const canOfferBotMessage = (): boolean => appsUsable();

/** Opens the bot DM when this account is a bot; false when it is a person (the caller opens their chat). */
export function messageIfBot(userId: string): boolean {
    const b = botOf(userId);
    if (!b) return false;
    requestOpenAppDm(b.appId, b.name);
    return true;
}

export const __resetBotPeopleForTests = forgetNotedBots;
