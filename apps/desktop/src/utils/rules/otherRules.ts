/**
 * "Other rules" on the Filters page: rules in the server's signed rule set that are not one of the everyday presets. They come
 * from a server template ("Hold links from brand-new members"), a Discord AutoMod import, or a newer app. They used to be kept on
 * save but never shown, so an owner could not see, pause or remove them. PURE: plain-language description only.
 */
import type { RuleDef } from '@cipherline/shared';
import * as i18n from '../../i18n';

export interface OtherRuleView {
    id: string;
    name: string;
    /** "When" sentence: what the rule looks for. */
    when: string;
    /** "Then" sentence: what happens. */
    then: string;
    /** Who and where it applies, or null when it is everyone, everywhere. */
    who: string | null;
    where: string | null;
    testOnly: boolean;
    /** The author's note members see, if any. */
    note: string | null;
}

const p = (r: RuleDef) => (r.params ?? {}) as Record<string, unknown>;
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** "1 day", "3 hours", "10 minutes", "2 weeks". */
export function spanText(secs: number): string {
    const units: Array<[number, string]> = [[604800, 'week'], [86400, 'day'], [3600, 'hour'], [60, 'minute']];
    for (const [n, u] of units) {
        if (secs >= n && secs % n === 0) {
            const c = secs / n;
            switch (u) {
                case 'week': return i18n.t('{c, plural, one {# week} other {# weeks}}', { c });
                case 'day': return i18n.t('{c, plural, one {# day} other {# days}}', { c });
                case 'hour': return i18n.t('{c, plural, one {# hour} other {# hours}}', { c });
                default: return i18n.t('{c, plural, one {# minute} other {# minutes}}', { c });
            }
        }
    }
    return i18n.t('{c, plural, one {# second} other {# seconds}}', { c: secs });
}

function whenText(r: RuleDef): string {
    const q = p(r);
    switch (r.kind) {
        case 'links':
            if (q.block_invites) return i18n.t('A message has an invite link to another server');
            if (q.mode === 'allow') {
                const d = Array.isArray(q.domains) ? q.domains.length : 0;
                return d ? i18n.t('A message has a link to a site not on its allowed list ({d} sites)', { d }) : i18n.t('A message has any link');
            }
            return i18n.t('A message has a link to a blocked site');
        case 'keywords': return i18n.t('A message uses a word or phrase on its list');
        case 'regex': return i18n.t('A message matches one of its patterns');
        case 'mentions': return num(q.max) !== null ? i18n.t('A message mentions more than {n} people or roles', { n: num(q.max) }) : i18n.t('A message mentions too many people or roles');
        case 'caps': return i18n.t('A long message is mostly capital letters');
        case 'emoji': return num(q.max) !== null ? i18n.t('A message has more than {n} emoji', { n: num(q.max) }) : i18n.t('A message has too many emoji');
        case 'duplicate': return i18n.t('Someone sends the same message several times in a row');
        case 'attachments': return i18n.t('A message has a file type it does not allow');
        case 'length': return i18n.t('A message is too long');
        case 'auto_reply': return i18n.t('A message matches, and the server replies automatically');
        default: return i18n.t('A rule this app version cannot describe ({kind})', { kind: String(r.kind) });
    }
}

function thenText(r: RuleDef): string {
    const types = new Set((r.actions ?? []).map(a => String(a.type)));
    const parts: string[] = [];
    if (types.has('block')) parts.push(i18n.t('stop it before it is sent and tell the sender why'));
    else if (types.has('hide')) parts.push(i18n.t('hide it for everyone'));
    if (types.has('flag') || types.size === 0) parts.push(i18n.t('alert the moderators'));
    if (types.has('warn')) parts.push(i18n.t('warn the sender'));
    if (types.has('timeout')) parts.push(i18n.t('time the sender out'));
    if (types.has('delete')) parts.push(i18n.t('delete the message'));
    if (types.has('kick')) parts.push(i18n.t('remove the sender'));
    if (types.has('ban')) parts.push(i18n.t('ban the sender'));
    if (r.kind === 'auto_reply') parts.push(i18n.t('post an automatic reply'));
    const s = parts.join(', ');
    return s.charAt(0).toUpperCase() + s.slice(1);
}

function whoText(r: RuleDef, roleName: (id: string) => string): string | null {
    const out: string[] = [];
    for (const c of r.conditions ?? []) {
        const secs = num((c as { secs?: unknown }).secs);
        const lt = (c as { op?: string }).op === 'lt';
        const neg = !!(c as { negate?: boolean }).negate;
        if (c.type === 'member_age' && secs !== null) out.push((lt !== neg) ? i18n.t('members who joined less than {span} ago', { span: spanText(secs) }) : i18n.t('members who joined {span} ago or more', { span: spanText(secs) }));
        else if (c.type === 'account_age' && secs !== null) out.push((lt !== neg) ? i18n.t('accounts younger than {span}', { span: spanText(secs) }) : i18n.t('accounts {span} old or more', { span: spanText(secs) }));
        else if (c.type === 'has_role') out.push(neg ? i18n.t('members without {role}', { role: roleName(String((c as { role_id?: unknown }).role_id)) }) : i18n.t('members with {role}', { role: roleName(String((c as { role_id?: unknown }).role_id)) }));
        else if (c.type === 'verified') out.push((c as { value?: boolean }).value !== neg ? i18n.t('verified members') : i18n.t('members who have not verified'));
        else if (c.type === 'has_avatar') out.push((c as { value?: boolean }).value !== neg ? i18n.t('members with a profile picture') : i18n.t('members without a profile picture'));
    }
    const skips = (r.exempt_roles ?? []).map(roleName);
    let s = out.length ? i18n.t('Only {who}', { who: out.join(i18n.t(' and ')) }) : '';
    if (skips.length) s = (s ? s + '. ' : '') + i18n.t('Skips {roles}', { roles: skips.join(', ') });
    return s || null;
}

function whereText(r: RuleDef, channelName: (id: string) => string): string | null {
    const sc = r.scope;
    if (!sc || sc.channels === 'all') return null;
    const names = (sc.channel_ids ?? []).map(id => `#${channelName(id)}`).join(', ');
    if (!names) return null;
    return sc.channels === 'include' ? i18n.t('Only in {names}', { names }) : i18n.t('Everywhere except {names}', { names });
}

export function describeOtherRule(r: RuleDef, lookups: { roleName: (id: string) => string; channelName: (id: string) => string }): OtherRuleView {
    return {
        id: r.id,
        name: (r.name ?? '').trim() || i18n.t('Unnamed rule'),
        when: whenText(r),
        then: thenText(r),
        who: whoText(r, lookups.roleName),
        where: whereText(r, lookups.channelName),
        testOnly: r.mode === 'test',
        note: r.explanation?.trim() || null,
    };
}

/** Pause ("test only": counts what it would catch, acts on nothing) or switch back on. */
export function withRuleMode(rules: readonly RuleDef[], id: string, testOnly: boolean): RuleDef[] {
    return rules.map(r => {
        if (r.id !== id) return r;
        const next = { ...r };
        if (testOnly) next.mode = 'test'; else delete next.mode;
        return next;
    });
}
