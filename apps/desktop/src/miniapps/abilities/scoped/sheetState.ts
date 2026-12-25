/** The one open "who can do this" window (state only; the window is RuleSheet.tsx). Drawn by Cipherline, outside any frame. */
import { MiniappError } from '../../contract';

export interface RuleAsk { app: string; title: string; serverId: string; roleIds: string[]; userIds: string[]; isNew: boolean }
export interface OpenRuleAsk { ask: RuleAsk; owner: object; answer: (a: { roleIds: string[]; userIds: string[] } | null) => void }

let current: OpenRuleAsk | null = null;
const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) l(); };

/** Rejects (MINIAPP_RATE_LIMITED) while another one is open. */
export function askRule(ask: RuleAsk, owner: object): Promise<{ roleIds: string[]; userIds: string[] } | null> {
    if (current) return Promise.reject(new MiniappError('MINIAPP_RATE_LIMITED', 'another confirmation is open'));
    return new Promise((resolve) => {
        const open: OpenRuleAsk = {
            ask, owner,
            answer: (a) => {
                if (current !== open) return;
                current = null;
                emit();
                resolve(a);
            },
        };
        current = open;
        emit();
    });
}
export const subscribeRuleAsk = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const currentRuleAsk = (): OpenRuleAsk | null => current;
/** The view (or with no owner: the account) is going away: its window goes with it and nothing is saved. */
export function dropRuleSheet(owner?: object): void {
    if (current && (!owner || current.owner === owner)) current.answer(null);
}
