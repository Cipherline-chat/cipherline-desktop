/**
 * Bot platform, contract 9.5.d: the model behind a bot's user / role / mentionable / channel menu. Pure, unit-tested.
 *
 * The entries come from what this member's app already shows (`PickerDirectory`); the result handed to the bot is the
 * picked ids plus Discord's `resolved` object, built HERE and sealed to the bot with the rest of the invocation. Only
 * fields the app shows and that are not secret go in: ids, username, nickname, the member's role ids, role name /
 * colour / position, channel name / type / parent. No avatars, no status, no join dates.
 */
import type { RenderSelect } from './appMessageModel';
import type { PickerDirectory } from './pickerDirectory';

export type PickKind = 'user' | 'role' | 'channel';
export interface PickEntry {
    value: string;
    kind: PickKind;
    label: string;
    /** Second line / quiet text: the username under a nickname, the category of a channel. */
    sub: string | null;
    /** Role colour (#rrggbb) for a role dot. */
    color: string | null;
    /** Discord channel type, for the icon. */
    channelType: number | null;
    /** Heading this entry sits under (Members / Roles, a channel category). */
    group: string | null;
}

type SelectLike = Pick<RenderSelect, 'selectType' | 'channelTypes'>;

const hex = (n: number | null): string | null => (n === null || n < 0 || n > 0xffffff || n === 0 ? null : `#${n.toString(16).padStart(6, '0')}`);
const byName = (a: PickEntry, b: PickEntry) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base', numeric: true });

/** Every entry the menu can offer, in display order. `groups` names the headings (translated by the caller). */
export function pickEntries(sel: SelectLike, dir: PickerDirectory | null, groups: { members: string; roles: string; noCategory: string }): PickEntry[] {
    if (!dir) return [];
    const users = (): PickEntry[] => dir.members
        .map((m) => ({ value: m.id, kind: 'user' as const, label: m.nick || m.username, sub: m.nick ? m.username : null, color: null, channelType: null, group: sel.selectType === 7 ? groups.members : null }))
        .sort(byName);
    const roles = (): PickEntry[] => [...dir.roles]
        .sort((a, b) => b.position - a.position || a.name.localeCompare(b.name))
        .map((r) => ({ value: r.id, kind: 'role' as const, label: r.name, sub: null, color: hex(r.color), channelType: null, group: sel.selectType === 7 ? groups.roles : null }));
    switch (sel.selectType) {
        case 5: return users();
        case 6: return roles();
        case 7: return [...users(), ...roles()];
        case 8: {
            const allowed = sel.channelTypes;
            const cats = new Map(dir.channels.filter((c) => c.type === 4).map((c) => [c.id, c]));
            return dir.channels
                .filter((c) => !allowed || allowed.includes(c.type))
                .map((c) => {
                    const cat = c.type === 4 ? c : c.parentId ? cats.get(c.parentId) : undefined;
                    return { c, catPos: cat ? cat.position : -1, catName: c.type === 4 ? c.name : (c.parentName ?? cat?.name ?? null) };
                })
                .sort((a, b) => a.catPos - b.catPos || Number(b.c.type === 4) - Number(a.c.type === 4) || a.c.position - b.c.position || a.c.name.localeCompare(b.c.name))
                .map(({ c, catName }) => ({ value: c.id, kind: 'channel' as const, label: c.name, sub: null, color: null, channelType: c.type, group: catName ?? groups.noCategory }));
        }
        default: return [];
    }
}

/** Case-insensitive all-words search over the name and second line; at most `limit` shown (the rest = `more`). */
export function filterEntries(entries: PickEntry[], query: string, limit = 50): { shown: PickEntry[]; more: number } {
    const words = query.normalize('NFKC').toLowerCase().split(/\s+/).filter(Boolean);
    const hits = words.length ? entries.filter((e) => { const hay = `${e.label} ${e.sub ?? ''}`.toLowerCase(); return words.every((w) => hay.includes(w)); }) : entries;
    return { shown: hits.slice(0, limit), more: Math.max(0, hits.length - limit) };
}

/** The ids picked when the menu first shows (Discord `default_values`, capped at max). */
export function defaultPicks(sel: Pick<RenderSelect, 'defaults' | 'max'>): string[] {
    return sel.defaults.slice(0, sel.max).map((d) => d.id);
}

/** Can these picks be sent? (Discord's min_values / max_values.) */
export function picksValid(sel: Pick<RenderSelect, 'min' | 'max'>, picks: readonly string[]): boolean {
    return picks.length >= Math.max(sel.min, 1) && picks.length <= sel.max;
}

export interface Resolved {
    users?: Record<string, { id: string; username: string; global_name: string | null; bot: boolean }>;
    members?: Record<string, { nick: string | null; roles: string[] }>;
    roles?: Record<string, { id: string; name: string; color: number; position: number }>;
    channels?: Record<string, { id: string; name: string; type: number; parent_id: string | null }>;
}

/**
 * Discord's `resolved` object for the picked ids, from the directory. A picked id the directory does not know (a
 * default value of someone who left) goes to the bot as a bare id with nothing resolved.
 */
export function buildResolved(selectType: number, values: readonly string[], dir: PickerDirectory | null): Resolved {
    const out: Resolved = {};
    if (!dir) return out;
    for (const id of values) {
        if (selectType === 5 || selectType === 7) {
            const m = dir.members.find((x) => x.id === id);
            if (m) {
                (out.users ??= {})[id] = { id, username: m.username, global_name: null, bot: false };
                (out.members ??= {})[id] = { nick: m.nick, roles: [...m.roleIds] };
                continue;
            }
        }
        if (selectType === 6 || selectType === 7) {
            const r = dir.roles.find((x) => x.id === id);
            if (r) { (out.roles ??= {})[id] = { id, name: r.name, color: r.color ?? 0, position: r.position }; continue; }
        }
        if (selectType === 8) {
            const c = dir.channels.find((x) => x.id === id);
            if (c) (out.channels ??= {})[id] = { id, name: c.name, type: c.type, parent_id: c.parentId };
        }
    }
    return out;
}

/** The sealed interaction `data` for a select pick (Discord's MESSAGE_COMPONENT data). */
export function selectData(sel: Pick<RenderSelect, 'customId' | 'selectType'>, values: string[], dir: PickerDirectory | null): Record<string, unknown> {
    const data: Record<string, unknown> = { custom_id: sel.customId, component_type: sel.selectType, values };
    if (sel.selectType !== 3) {
        const resolved = buildResolved(sel.selectType, values, dir);
        if (Object.keys(resolved).length) data.resolved = resolved;
    }
    return data;
}

/** Merge several `resolved` objects (a form with more than one menu). */
export function mergeResolved(parts: Resolved[]): Resolved {
    const out: Resolved = {};
    for (const p of parts) {
        for (const k of ['users', 'members', 'roles', 'channels'] as const) {
            if (p[k]) out[k] = { ...(out[k] ?? {}), ...p[k] } as never;
        }
    }
    return out;
}
