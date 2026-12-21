/**
 * Pure helpers for Discover's "Add to a server" (AddToServerMenu, DiscoverBots), kept free of UI imports so they test
 * without a DOM. UX only: the API checks Manage Apps again on every install.
 */
import { Bots, canManageApplications } from '@cipherline/shared';

export interface ServerChoice {
    server_id: string;
    name: string;
    owner_user_id?: string | null;
    icon_attachment?: string | null;
    icon_key_b64?: string | null;
    icon_nonce_b64?: string | null;
}

export interface ServerAccess {
    servers: ServerChoice[];
    userId: string | null;
    /** The caller's resolved permissions per server; a server not in it is not loaded yet. */
    permissions: Record<string, bigint>;
    /** Ask for a server's permissions (Dashboard's loadMyPermissions). */
    loadPermissions: (serverId: string) => void;
}

/** Owner, or the Manage Apps rule (bit, Manage Server or Administrator). Null = not known yet. */
export function canAddHere(a: ServerAccess, s: ServerChoice): boolean | null {
    if (a.userId && s.owner_user_id === a.userId) return true;
    const p = a.permissions[s.server_id];
    if (p === undefined) return null;
    return canManageApplications(p);
}

/** Servers you can add to first (in your rail order), then the rest. */
export function orderChoices(a: ServerAccess): ServerChoice[] {
    const can = a.servers.filter((s) => canAddHere(a, s) !== false);
    const cannot = a.servers.filter((s) => canAddHere(a, s) === false);
    return [...can, ...cannot];
}

/** The install review's preset, built from the listing exactly as Server Settings builds it. */
export function presetFor(bot: Bots.BotDirectoryDetail): Record<string, string> {
    return {
        client_id: bot.application_id,
        scope: (bot.install.scopes.length ? bot.install.scopes : ['bot', 'applications.commands']).join(' '),
        permissions: bot.install.permissions,
        ...(bot.install.cl_scopes.length ? { cl_scopes: bot.install.cl_scopes.join(' ') } : {}),
    };
}

