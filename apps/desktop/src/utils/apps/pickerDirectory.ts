/**
 * Bot platform, contract 9.5.d: what a bot's user / role / mentionable / channel menu can offer. The open server's
 * chat (ChatPane) publishes the lists this member's app ALREADY shows (server members, roles, the channels the member
 * can see); the menus read them from here, so no new request is made and nothing new is learned by opening a menu.
 * Memory only.
 */
export interface DirMember { id: string; username: string; nick: string | null; roleIds: string[] }
export interface DirRole { id: string; name: string; /** 24-bit colour, null = none. */ color: number | null; position: number }
export interface DirChannel {
    id: string;
    name: string;
    /** Discord channel type: 0 text, 2 voice / Calls, 4 category. */
    type: number;
    parentId: string | null;
    parentName: string | null;
    position: number;
}
export interface PickerDirectory {
    serverId: string;
    members: DirMember[];
    roles: DirRole[];
    channels: DirChannel[];
    /** The member list is still being fetched. */
    loading: boolean;
}

const dirs = new Map<string, PickerDirectory>();
const listeners = new Set<() => void>();
let version = 0;

export function publishPickerDirectory(serverId: string, dir: PickerDirectory | null): void {
    if (dir) dirs.set(serverId, dir); else dirs.delete(serverId);
    version++;
    for (const l of [...listeners]) {
        try { l(); } catch { /* a listener never breaks the store */ }
    }
}

export const pickerDirectory = (serverId: string | null | undefined): PickerDirectory | null => (serverId ? dirs.get(serverId) ?? null : null);
export const pickerDirectoryVersion = (): number => version;
export function subscribePickerDirectory(l: () => void): () => void {
    listeners.add(l);
    return () => { listeners.delete(l); };
}

/** A bot DM's lists (published under the DM's id): the two people in it. No roles, no channels, nothing to load. */
export function botDmDirectory(dmId: string, me: { id: string; name: string } | null, bot: { id: string | null; name: string }): PickerDirectory {
    const people = [me, bot.id ? { id: bot.id, name: bot.name } : null];
    return {
        serverId: dmId,
        members: people.filter((p): p is { id: string; name: string } => !!p).map((p) => ({ id: p.id, username: p.name, nick: null, roleIds: [] })),
        roles: [],
        channels: [],
        loading: false,
    };
}

/** Cipherline channel kinds → Discord channel types (the API's guild snapshot uses the same mapping). */
export function channelTypeOfKind(kind: string): number {
    if (kind === 'voice' || kind === 'huddle') return 2;
    if (kind === 'category') return 4;
    return 0;
}
