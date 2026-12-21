/**
 * Bot parity item 11: the editor logic behind Server settings → Bots → Command permissions (Discord's Integrations
 * page). Pure, so it is unit-tested; the dialog (components/apps/CommandPermissionsDialog.tsx) only renders it.
 *
 * Model: one list of overwrites for the bot-wide defaults (row id = the bot's application id) and, per command, either
 * `null` ("uses the defaults", Discord's synced) or its own list. Wire shape and precedence: contract 9.5.c,
 * packages/shared/bots.ts. The server re-checks everything (ids belong to the server, at most 100, Manage Apps).
 */
import { Bots } from '@cipherline/shared';

export type Overwrite = Bots.ApplicationCommandPermission;
export const ALL_CHANNELS = Bots.COMMAND_PERMISSION_ALL_CHANNELS;
export const MAX_ENTRIES = Bots.COMMAND_PERMISSIONS_MAX;
export const T_ROLE = 1 as const;
export const T_USER = 2 as const;
export const T_CHANNEL = 3 as const;

export interface PermsDraft {
    /** Bot-wide defaults (applies to every command without its own list). */
    app: Overwrite[];
    /** Command id → its own list, or null = uses the bot-wide defaults. */
    commands: Record<string, Overwrite[] | null>;
}

/** Stable order: @everyone, roles, members, All channels, channels (ids within a kind sorted), so diffs are exact. */
function rank(o: Overwrite, serverId: string): number {
    if (o.type === T_ROLE) return o.id === serverId ? 0 : 1;
    if (o.type === T_USER) return 2;
    return o.id === ALL_CHANNELS ? 3 : 4;
}
export function sortEntries(list: readonly Overwrite[], serverId: string): Overwrite[] {
    return [...list].sort((a, b) => rank(a, serverId) - rank(b, serverId) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Build the draft from the server's view: every listed command starts as "uses defaults" unless it has a row. */
export function draftFromView(view: Bots.ServerAppCommandPermissionsView): PermsDraft {
    const sid = view.guild_id.toLowerCase();
    const aid = view.application_id.toLowerCase();
    const rows = new Map(view.permissions.map((r) => [r.id.toLowerCase(), r.permissions]));
    const commands: Record<string, Overwrite[] | null> = {};
    for (const c of view.commands) {
        const own = rows.get(c.id.toLowerCase());
        commands[c.id.toLowerCase()] = own && own.length ? sortEntries(own, sid) : null;
    }
    return { app: sortEntries(rows.get(aid) ?? [], sid), commands };
}

const same = (a: readonly Overwrite[] | null, b: readonly Overwrite[] | null, sid: string): boolean => {
    if (a === null || b === null) return a === b;
    if (a.length !== b.length) return false;
    const x = sortEntries(a, sid);
    const y = sortEntries(b, sid);
    return x.every((o, i) => o.id === y[i].id && o.type === y[i].type && o.permission === y[i].permission);
};

/** What must be PUT to go from `saved` to `draft`: `[target id, list]` (an empty list = back to the defaults). */
export function changedTargets(saved: PermsDraft, draft: PermsDraft, appId: string, serverId: string): Array<[string, Overwrite[]]> {
    const out: Array<[string, Overwrite[]]> = [];
    const sid = serverId.toLowerCase();
    if (!same(saved.app, draft.app, sid)) out.push([appId.toLowerCase(), sortEntries(draft.app, sid)]);
    for (const id of Object.keys(draft.commands)) {
        const a = saved.commands[id] ?? null;
        const b = draft.commands[id] ?? null;
        // An own list that was emptied is "uses defaults" too: both send [].
        const an = a && a.length ? a : null;
        const bn = b && b.length ? b : null;
        if (!same(an, bn, sid)) out.push([id, bn ? sortEntries(bn, sid) : []]);
    }
    return out;
}

export const isDirty = (saved: PermsDraft, draft: PermsDraft, appId: string, serverId: string) =>
    changedTargets(saved, draft, appId, serverId).length > 0;

/** Add or replace one entry (same id + type). */
export function upsert(list: readonly Overwrite[], o: Overwrite, serverId: string): Overwrite[] {
    const rest = list.filter((x) => !(x.id === o.id && x.type === o.type));
    return sortEntries([...rest, { id: o.id.toLowerCase(), type: o.type, permission: o.permission }], serverId);
}

export function removeEntry(list: readonly Overwrite[], id: string, type: number): Overwrite[] {
    return list.filter((x) => !(x.id === id && x.type === type));
}

/** The "All channels" switch: on unless an All-channels entry turns it off. */
export function allChannelsOn(list: readonly Overwrite[]): boolean {
    const e = list.find((o) => o.type === T_CHANNEL && o.id === ALL_CHANNELS);
    return e ? e.permission : true;
}

/**
 * Flip "All channels". Turning it off adds the deny entry; on removes it (Discord's default). Per-channel exceptions
 * that now say the same thing as the switch are dropped, so the list never holds a no-op entry.
 */
export function setAllChannels(list: readonly Overwrite[], on: boolean, serverId: string): Overwrite[] {
    let next = removeEntry(list, ALL_CHANNELS, T_CHANNEL);
    if (!on) next = [...next, { id: ALL_CHANNELS, type: T_CHANNEL, permission: false }];
    next = next.filter((o) => !(o.type === T_CHANNEL && o.id !== ALL_CHANNELS && o.permission === on));
    return sortEntries(next, serverId);
}

/** A channel exception is the opposite of the switch (on everywhere → off here; off everywhere → on here). */
export function addChannelException(list: readonly Overwrite[], channelId: string, serverId: string): Overwrite[] {
    return upsert(list, { id: channelId, type: T_CHANNEL, permission: !allChannelsOn(list) }, serverId);
}

export function validate(list: readonly Overwrite[]): 'TOO_MANY' | null {
    return list.length > MAX_ENTRIES ? 'TOO_MANY' : null;
}

export interface EntrySummary { roles: number; members: number; channelsOff: number; channelsOn: number; allOff: boolean; everyone: boolean | null }

/** Counts for the command list's second line ("2 roles · off in 3 channels"). */
export function summarise(list: readonly Overwrite[], serverId: string): EntrySummary {
    const sid = serverId.toLowerCase();
    const allOff = !allChannelsOn(list);
    const chans = list.filter((o) => o.type === T_CHANNEL && o.id !== ALL_CHANNELS);
    const ev = list.find((o) => o.type === T_ROLE && o.id === sid);
    return {
        roles: list.filter((o) => o.type === T_ROLE && o.id !== sid).length,
        members: list.filter((o) => o.type === T_USER).length,
        channelsOff: chans.filter((o) => !o.permission).length,
        channelsOn: chans.filter((o) => o.permission).length,
        allOff,
        everyone: ev ? ev.permission : null,
    };
}

export interface PickItem { id: string; type: 1 | 2 | 3; name: string; hint?: string; color?: number | null }

/**
 * The picker's list: candidates not already in `list`, filtered by a case-insensitive substring of the name, @everyone
 * first, roles before members, at most `limit`.
 */
export function pickCandidates(all: readonly PickItem[], list: readonly Overwrite[], query: string, limit = 50): PickItem[] {
    const taken = new Set(list.map((o) => `${o.type}:${o.id}`));
    const q = query.trim().toLowerCase();
    return all
        .filter((c) => !taken.has(`${c.type}:${c.id}`))
        .filter((c) => !q || c.name.toLowerCase().includes(q) || (c.hint ?? '').toLowerCase().includes(q))
        .slice(0, limit);
}

/** A server error code → the sentence the dialog shows. */
export function permsErrorText(code: string | null | undefined, t: (s: string) => string): string {
    switch (code) {
        case 'AGE_ADULT_REQUIRED': return t('Only adults can change bot settings.');
        case 'APP_STAFF_PREVIEW': return t('Changing bot settings is not open yet.');
        case 'RATE_LIMITED': return t('Slow down a little, then try again.');
        case 'FORBIDDEN': return t('You do not have permission to change this.');
        case 'MIGRATION_PENDING':
        case 'UNAVAILABLE': return t('Command permissions are not available on this server yet.');
        case 'OFFLINE': return t('You are offline. Your changes are kept here; save again when you are back.');
        default: return t('Could not save. Your changes are kept here; try again.');
    }
}
