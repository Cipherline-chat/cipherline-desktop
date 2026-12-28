/**
 * Voice bots in the channel list's call rosters. The API lists them apart from people (`bots` on a call, bot user
 * ids: people drive the call keys, member limit and "last person left"), and tells everyone who sees the channel when
 * one joins or leaves (`huddle:bot_voice`).
 */
import type { HuddleCallInfo } from '../../hooks/useServers';

/** The call map after a `huddle:bot_voice` event. Same object back when nothing changes. */
export function applyBotVoiceEvent(calls: Record<string, HuddleCallInfo[]>, data: unknown): Record<string, HuddleCallInfo[]> {
    const d = (data ?? {}) as { action?: unknown; huddle_id?: unknown; call_id?: unknown; bot_user_id?: unknown };
    if ((d.action !== 'join' && d.action !== 'leave') || typeof d.huddle_id !== 'string' || typeof d.bot_user_id !== 'string') return calls;
    const list = calls[d.huddle_id];
    const call = list?.find(c => c.call_id === d.call_id);
    if (!list || !call) return calls;
    const bot = d.bot_user_id.toLowerCase();
    const bots = call.bots ?? [];
    if (bots.includes(bot) === (d.action === 'join')) return calls;
    const next = d.action === 'join' ? [...bots, bot] : bots.filter(b => b !== bot);
    return { ...calls, [d.huddle_id]: list.map(c => (c === call ? { ...c, bots: next } : c)) };
}
