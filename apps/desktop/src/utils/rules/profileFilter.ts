/**
 * Name filters: the keyword engine applied to members' NAMES (username, display name, server nickname) instead of their messages, on a MODERATOR's device.
 * Built for the Discord import (AutoMod "member profile" rules), usable by any signed rule.
 *
 * Why client-side: the words are end-to-end encrypted from the server (the server never reads a word list), and names are not message content, so
 * the only place a name can meet the list is a device that holds the decrypted lists: a moderator's. The server is never asked to inspect anything.
 *
 * How a name rule is written: an ordinary rule in the signed rule set with `applies: ['profile']`. That value is in no engine's list of things to run on
 * messages (`pre_send`, `on_receipt`, `verifier`), so the rule NEVER blocks, hides or flags a message, on any version of the engine, and it needs no new
 * engine level. This file compiles those rules into a separate set (the same words and lists, `applies` rewritten to `on_receipt`) from a document the
 * runtime ALREADY verified, and asks it about each name. A name rule can only flag: it cannot refuse a name, and it does not run by itself when someone
 * joins or renames: a moderator's own screen runs it (components/server/NameFilterSection.tsx).
 */
import type { RuleDef, RuleSetBody, RuleSetDocument } from '@cipherline/shared';
import type { RulesEngine, RuleSetHandle } from './index';

export const PROFILE_APPLIES = 'profile';

export const isProfileRule = (r: Pick<RuleDef, 'applies'>): boolean => Array.isArray(r.applies) && (r.applies as string[]).includes(PROFILE_APPLIES);

export interface MemberNames { user_id: string; /** Every name this member shows: username, display name, nickname. */ names: string[]; roles?: string[] }
export interface FlaggedName { user_id: string; name: string; rules: string[] }

/**
 * A handle over the document's name rules, or null when it has none. `lists` are the decrypted lists the runtime holds. The document must already have
 * been verified by the runtime (signature, signer permission, chain): this never takes network data.
 */
export function compileProfileSet(engine: RulesEngine, doc: RuleSetDocument | null, lists: Record<string, string[]>): RuleSetHandle | null {
    if (!doc) return null;
    const rules = doc.rules.filter(isProfileRule).map(r => {
        const out: RuleDef = { ...r, applies: ['on_receipt'], mode: r.mode, actions: [{ type: 'flag' }] };
        delete out.scope; // a name is in no channel
        return out;
    });
    if (rules.length === 0) return null;
    const { sig_b64: _sig, ...rest } = doc;
    void _sig;
    const used = new Set(rules.flatMap(r => {
        const p = (r.params ?? {}) as { lists?: unknown; allow_lists?: unknown };
        return [...(Array.isArray(p.lists) ? p.lists : []), ...(Array.isArray(p.allow_lists) ? p.allow_lists : [])].filter((x): x is string => typeof x === 'string');
    }));
    const body: RuleSetBody = { ...rest, rules, lists: doc.lists.filter(l => used.has(l.id)), min_engine: 1 } as RuleSetBody;
    const have: Record<string, string[]> = {};
    for (const id of used) if (lists[id]) have[id] = lists[id];
    return engine.loadUnverified(body, have);
}

/** Names that match, per member (a member appears once, with the first matching name). Rules in test mode are not reported. Never throws. */
export function flagNames(set: RuleSetHandle, members: readonly MemberNames[], now: number, max = 200): FlaggedName[] {
    const out: FlaggedName[] = [];
    for (const m of members) {
        for (const name of m.names) {
            if (!name || !name.trim()) continue;
            try {
                const v = set.evaluate({ channel_id: '', now, author: { user_id: m.user_id, roles: m.roles ?? [] } }, { text: name }, 'on_receipt');
                if (v.hits.length > 0) {
                    out.push({ user_id: m.user_id, name, rules: [...new Set(v.hits.map(h => h.rule_id))] });
                    break;
                }
            } catch { /* one odd name never stops the scan */ }
        }
        if (out.length >= max) break;
    }
    return out;
}
