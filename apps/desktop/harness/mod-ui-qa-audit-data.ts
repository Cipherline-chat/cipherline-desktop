/* eslint-disable -- visual harness, not shipped */
import { auditCategoryOf, auditCategoryPatterns, AUDIT_CATEGORY_IDS, AUDIT_MODERATION_VIEW } from '@cipherline/shared';

/**
 * Mock of the audit-log API for the harness: a realistic 90-day dataset and a handler that applies the SAME
 * filters the real API does (view, automated, categories, actor, target, channel, date, search, tuple cursor),
 * so the real AuditLogTab can be exercised end to end without a server.
 */
export const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const PEOPLE: Record<string, { id: string; name: string; color: number; roles: string[] }> = {
    elena: { id: U(3), name: 'Elena', color: 0xffb454, roles: ['r-owner'] },
    kenji: { id: U(5), name: 'Kenji', color: 0x6cb6ff, roles: ['r-mod'] },
    priya: { id: U(6), name: 'Priya', color: 0xb68cff, roles: ['r-mod'] },
    dex: { id: U(7), name: 'Dex', color: 0x6cb6ff, roles: ['r-mod'] },
    wren: { id: U(11), name: 'Wren', color: -1, roles: [] },
    sam: { id: U(12), name: 'Sam', color: -1, roles: [] },
    zed: { id: U(13), name: 'zed.zip', color: -1, roles: [] },
    mira: { id: U(14), name: 'Mira', color: 0x4ade80, roles: ['r-reg'] },
};
export const ROLES = [
    { role_id: 'r-owner', name: 'Owner', color: 0xffb454, position: 10, hoisted: true, is_everyone: false, permissions: '1' },
    { role_id: 'r-mod', name: 'Moderator', color: 0x6cb6ff, position: 8, hoisted: true, is_everyone: false, permissions: String((1 << 4) + (1 << 7) + (1 << 8) + (1 << 18)) },
    { role_id: 'r-helper', name: 'Call helper', color: 0xa78bfa, position: 6, hoisted: false, is_everyone: false, permissions: String((1 << 7) + (1 << 11) + (1 << 12)) },
    { role_id: 'r-reg', name: 'Regular', color: 0x4ade80, position: 3, hoisted: false, is_everyone: false, permissions: '0' },
    { role_id: 'r-ev', name: '@everyone', color: -1, position: 0, hoisted: false, is_everyone: true, permissions: String((1 << 16) + (1 << 17)) },
];
export const CHANNELS = [
    { channel_id: U(101), name: 'general', kind: 'text' }, { channel_id: U(102), name: 'memes', kind: 'text' },
    { channel_id: U(103), name: 'announcements', kind: 'text' }, { channel_id: U(104), name: 'off-topic', kind: 'text' },
];

interface E { id: string; action: string; actor: string | null; label?: string; target?: string; chan?: string; data?: any; at: number }

export function buildAudit(now: number): any[] {
    const MIN = 60_000, HR = 3_600_000, DAY = 86_400_000;
    const out: E[] = [];
    let n = 0;
    const id = () => `aaaaaaaa-0000-4000-8000-${String(++n).padStart(12, '0')}`;
    const add = (ago: number, action: string, actor: string | null, o: Partial<E> = {}) => out.push({ id: id(), action, actor, at: now - ago, ...o });
    add(2 * MIN, 'member.ban', 'kenji', { target: 'wren', data: { reason: 'Spamming invite links in DMs after two warnings', duration_seconds: 7 * 86400, until: new Date(now + 7 * DAY).toISOString() } });
    add(8 * MIN, 'message.delete', null, { label: 'Automod', target: 'wren', chan: 'general', data: { reason: 'Matched “Block invite links”' } });
    add(20 * MIN, 'member.mute', 'kenji', { target: 'wren', data: { duration_seconds: 3600, until: new Date(now + 40 * MIN).toISOString(), reason: 'Posting invite links again after a warning', case_number: 58 } });
    add(26 * MIN, 'member.mute', null, { label: 'Automations', target: 'wren', data: { reason: 'Warn ladder: 3 warnings in 30 days', case_number: 57, duration_seconds: 3600, until: new Date(now - 5 * MIN).toISOString() } });
    add(35 * MIN, 'member.kick', 'kenji', { target: 'wren', data: { reason: 'Invite links to another server in #general', case_number: 57 } });
    add(48 * MIN, 'safety.update', 'elena', { data: { level_from: 'balanced', level_to: 'strict', changed: ['join.min_account_age_hours', 'invites'] } });
    add(55 * MIN, 'lockdown.end', null, { label: 'Raid protection', data: { automatic: true, released: 12 } });
    add(1 * HR, 'lockdown.start', null, { label: 'Raid protection', data: { automatic: true, until: new Date(now + 30 * MIN).toISOString(), quarantined: 18 } });
    add(70 * MIN, 'raid.detected', null, { label: 'Raid protection', data: { joins_last_minute: 31, action: 'lockdown' } });
    // a burst: Priya deletes 42 of zed.zip's messages in #memes within two minutes
    for (let i = 0; i < 42; i++) add(95 * MIN + i * 2800, 'message.delete', 'priya', { target: 'zed', chan: 'memes' });
    add(2 * HR + 5 * MIN, 'channel.update', 'dex', { chan: 'general', data: { name: 'general', before: { slowmode_seconds: 0, nsfw: false }, after: { slowmode_seconds: 30, nsfw: false } } });
    for (let i = 0; i < 5; i++) add(3 * HR + i * 20_000, 'channel.delete', 'dex', { data: { name: `old-${i}` } });
    add(3 * HR + 30 * MIN, 'role.update', 'elena', { data: { name: 'Moderator', before: { hoisted: false }, after: { hoisted: true }, permissions: { added: ['MUTE_MEMBERS'], removed: [] } } });
    add(5 * HR, 'member.unban', null, { label: 'Cipherline', target: 'sam', data: { automatic: true } });
    add(6 * HR, 'member.role_added', 'elena', { target: 'mira', data: { role_name: 'Regular' } });
    add(DAY + 2 * HR, 'member.ban', null, { actor: null, label: 'Former moderator #1', target: 'sam', data: { reason: 'Raid account', duration_seconds: 86400 } });
    add(DAY + 3 * HR, 'invite.create', 'kenji', { data: { code: 'AbCd1234', max_uses: 10 } });
    add(DAY + 4 * HR, 'channel.delete', 'priya', { data: { name: 'old-memes' }, chan: 'memes' });
    add(DAY + 6 * HR, 'safety.update', 'elena', { data: { level_from: 'relaxed', level_to: 'balanced' } });
    add(2 * DAY + 2 * HR, 'server.update', 'elena', { data: { before: { name: 'Game Nite', description: null }, after: { name: 'Game night', description: 'Weekly board games.' } } });
    for (let i = 0; i < 6; i++) add(2 * DAY + 5 * HR + i * 3 * HR, 'member.mute', 'priya', { target: i % 2 ? 'sam' : 'wren', data: { duration_seconds: 600, until: new Date(now - DAY).toISOString(), reason: 'Cool off' } });
    // older filler so paging has something to do
    for (let i = 0; i < 90; i++) {
        const a = ['member.join', 'member.leave', 'member.role_added', 'message.delete', 'channel.pin.create', 'invite.create'][i % 6];
        add(3 * DAY + i * 5.5 * HR, a, i % 6 < 2 ? (['wren', 'sam', 'mira', 'zed'][i % 4]) : ['kenji', 'priya', 'dex'][i % 3], { target: a.startsWith('member.role') ? 'mira' : undefined, data: a === 'member.role_added' ? { role_name: 'Regular' } : {} });
    }
    out.sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1));
    return out.filter(e => e.at > now - 90 * DAY).map(e => {
        const actor = e.actor ? PEOPLE[e.actor] : null;
        const target = e.target ? PEOPLE[e.target] : null;
        const chan = e.chan ? CHANNELS.find(c => c.channel_id === e.chan || c.name === e.chan) : null;
        const label = e.actor === null ? (e.label ?? null) : null;
        const search = [e.action.replace(/[._]/g, ' '), auditCategoryOf(e.action), actor?.name, e.label, target?.name, JSON.stringify(e.data ?? {})].filter(Boolean).join(' ').toLowerCase();
        return {
            id: e.id, server_id: 's-1', action: e.action,
            actor_user_id: actor?.id ?? null, actor_username: actor?.name ?? null, actor_label: label,
            automated: !actor && !!label && !label.startsWith('Former moderator'),
            target_user_id: target?.id ?? null, target_username: target?.name ?? null,
            target_role_id: null, target_channel_id: chan?.channel_id ?? null, target_channel_name: chan?.name ?? null, target_role_name: null,
            names: {}, data_jsonb: e.data ?? {}, created_at: new Date(e.at).toISOString(),
            cursor: `${new Date(e.at).toISOString().replace('Z', '000Z')},${e.id}`, __search: search,
        };
    });
}

const like = (action: string, pats: readonly string[]) => pats.some(p => new RegExp('^' + p.replace(/[.]/g, '\\.').replace(/%/g, '.*').replace(/_/g, '[a-z_]') + '$').test(action));

export function filterAudit(all: any[], p: Record<string, string>, opts: { skipCategories?: boolean } = {}) {
    let r = all;
    if (p.view === 'moderation') r = r.filter(e => like(e.action, AUDIT_MODERATION_VIEW.include) && !like(e.action, AUDIT_MODERATION_VIEW.exclude));
    if (p.view === 'settings') r = r.filter(e => 'before' in (e.data_jsonb ?? {}) || e.action === 'safety.update');
    if (p.automated === 'true') r = r.filter(e => e.automated);
    if (p.automated === 'false') r = r.filter(e => !e.automated);
    if (p.categories && !opts.skipCategories) { const ids = p.categories.split(','); r = r.filter(e => ids.includes(auditCategoryOf(e.action))); }
    if (p.actor_user_id) r = r.filter(e => e.actor_user_id === p.actor_user_id);
    if (p.actor_label) r = r.filter(e => e.actor_label === p.actor_label);
    if (p.target_user_id) r = r.filter(e => e.target_user_id === p.target_user_id);
    if (p.channel_id) r = r.filter(e => e.target_channel_id === p.channel_id);
    if (p.from) r = r.filter(e => e.created_at >= p.from);
    if (p.to) r = r.filter(e => e.created_at <= p.to);
    if (p.q) for (const w of p.q.toLowerCase().split(/\s+/).filter(Boolean)) r = r.filter(e => e.__search.includes(w));
    return r;
}

export function auditHandler(all: any[], url: string, params: Record<string, string> = {}) {
    const strip = (e: any) => { const { __search, ...rest } = e; return rest; };
    if (/\/audit_log\/facets$/.test(url)) {
        const rows = filterAudit(all, params, { skipCategories: true });
        const categories: Record<string, number> = Object.fromEntries(AUDIT_CATEGORY_IDS.map(c => [c, 0]));
        for (const e of rows) categories[auditCategoryOf(e.action)]++;
        const actors = new Map<string, any>();
        for (const e of filterAudit(all, { ...params, actor_user_id: '', actor_label: '', automated: '' })) {
            const k = e.actor_user_id ?? e.actor_label ?? 'none';
            const a = actors.get(k) ?? { actor_user_id: e.actor_user_id, label: e.actor_username ?? e.actor_label, automated: e.automated, count: 0 };
            a.count++; actors.set(k, a);
        }
        return { total: rows.length, categories, actors: [...actors.values()].sort((a, b) => b.count - a.count) };
    }
    if (/\/audit_log\/export$/.test(url)) return 'id,time\r\n';
    const one = /\/audit_log\/([0-9a-f-]{36})$/.exec(url);
    if (one) { const e = all.find(x => x.id === one[1]); return e ? strip(e) : null; }
    let rows = filterAudit(all, params);
    if (params.before) {
        const i = rows.findIndex(e => e.cursor === params.before);
        rows = i >= 0 ? rows.slice(i + 1) : rows.filter(e => e.created_at < params.before);
    }
    return rows.slice(0, Number(params.limit ?? 50)).map(strip);
}
