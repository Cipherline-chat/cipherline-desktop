/**
 * The signed-in member as the rules engine should see them, for sends that do not come from the message box (an app's card, a quick
 * reply). The box takes roles and join date from the live member list of the open server; these paths can point at a server whose list
 * is not loaded (never opened, or pushed out of the cache) or only partly loaded, and judging without it ignored every role
 * exemption: the same words the member could type were refused.
 */
import type { RuleEvalAuthor } from '@cipherline/shared';
import { deriveMentionRoster } from '../mentionRoster';
import { peekRoster, refreshRoster } from '../serverRosterCache';
import { memberFacts } from './authorFacts';
import { peekRuntime } from './rulesRegistry';

export async function ownRulesAuthor(serverId: string, userId: string, token: string | null): Promise<RuleEvalAuthor> {
    const mine = () => peekRoster(serverId)?.members.find(m => m.user_id === userId);
    // Only a server with rules running needs the list; a failed load leaves the member without roles, as before.
    if (!mine() && peekRuntime(serverId)) await refreshRoster(serverId, token).catch(() => null);
    const me = mine();
    if (!me) return { user_id: userId };
    return { user_id: userId, roles: deriveMentionRoster(peekRoster(serverId), userId).myRoleIds, ...memberFacts(me) };
}
