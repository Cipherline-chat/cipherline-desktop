/**
 * User and message commands (Discord's "Apps" entries on a right-click). The server lists them with the chat commands
 * (types 2 and 3); choosing one seals Discord's `data` to the bot like any other command. A message command also carries
 * the chosen message (`shared_message`), sealed to that bot only, after a one-time confirm per bot.
 */
import { Bots } from '@cipherline/shared';
import secureLocalStore from '../secureLocalStore';
import { safeAppName } from './appMessageModel';
import { invoke, recordFailure, type InvokeArgs } from './appsClient';
import type { PaletteApp } from './commandModel';
import { pickerDirectory } from './pickerDirectory';

export interface ContextCommand {
    app: PaletteApp;
    command: Bots.ApplicationCommand;
}

/** The message a member picked, as the bot receives it (contract 5, `shared_message`). */
export interface SharedMessage {
    id: string;
    author_id: string;
    body: { content: string; embeds?: { title?: string; description?: string }[] };
}

/** Text of a shared message is cut to this, so the sealed envelope stays under the server's 16 KB. */
export const SHARED_MAX_CHARS = 4000;
export const SHARED_MAX_BYTES = 8000;

export function contextCommands(apps: readonly PaletteApp[], type: Bots.ApplicationCommandType): ContextCommand[] {
    return apps.flatMap((app) => app.commands.filter((c) => c.type === type).map((command) => ({ app, command })));
}

const bytes = (v: unknown): number => new TextEncoder().encode(JSON.stringify(v)).length;

/** null = there is no text here to hand over. */
export function sharedMessage(id: string, authorId: string | null | undefined, content: unknown, embeds: readonly { title?: string | null; description?: string | null }[] = []): SharedMessage | null {
    if (!id || !authorId) return null;
    let text = typeof content === 'string' ? content.slice(0, SHARED_MAX_CHARS) : '';
    const cards = embeds
        .slice(0, 10)
        .map((e) => ({ ...(e.title ? { title: e.title.slice(0, 256) } : {}), ...(e.description ? { description: e.description.slice(0, 1000) } : {}) }))
        .filter((e) => Object.keys(e).length);
    const body: SharedMessage['body'] = { content: text, ...(cards.length ? { embeds: cards } : {}) };
    while (bytes(body) > SHARED_MAX_BYTES && body.embeds?.length) body.embeds.pop();
    if (body.embeds && !body.embeds.length) delete body.embeds;
    while (bytes(body) > SHARED_MAX_BYTES && text) {
        text = text.slice(0, Math.floor(text.length * 0.9));
        body.content = text;
    }
    // A cut can split a surrogate pair; drop the half.
    body.content = body.content.replace(/[\uD800-\uDBFF]$/, '');
    return body.content || body.embeds ? { id, author_id: authorId, body } : null;
}

/** Discord's user-command data: the target plus `resolved`, from the member list this app already shows. */
export function userCommandData(command: Bots.ApplicationCommand, serverId: string, userId: string, name: string): Record<string, unknown> {
    const m = pickerDirectory(serverId)?.members.find((x) => x.id === userId.toLowerCase());
    return {
        id: command.id,
        name: command.name,
        type: Bots.ApplicationCommandType.User,
        target_id: userId,
        resolved: {
            users: { [userId]: { id: userId, username: m?.username ?? name } },
            ...(m ? { members: { [userId]: { nick: m.nick, roles: m.roleIds } } } : {}),
        },
    };
}

export interface ContextTarget {
    serverId: string;
    /** The text channel the command runs in; the bot's reply shows there. */
    channelId: string;
}

function send(t: ContextTarget, c: ContextCommand, data: Record<string, unknown>, shared?: SharedMessage): Promise<void> {
    const args: InvokeArgs = {
        serverId: t.serverId,
        channelId: t.channelId,
        appId: c.app.id,
        appName: safeAppName(c.app.name, 'Bot'),
        type: Bots.InteractionType.ApplicationCommand,
        data,
        sharedMessage: shared,
        commandId: c.command.id,
        commandName: c.command.name,
        label: c.command.name,
    };
    return invoke(args).then((r) => { if (!r.ok) recordFailure(args, r.code); });
}

export function runUserCommand(t: ContextTarget, c: ContextCommand, userId: string, name: string): Promise<void> {
    return send(t, c, userCommandData(c.command, t.serverId, userId, name));
}

// ── the one-time confirm for handing a bot a message (decision 17.3) ──

const okKey = (accountId: string, appId: string) => `cipherline_botshare_${accountId}_${appId}`;

export interface PendingShare { appName: string; confirm(): void; cancel(): void }
let pendingShare: PendingShare | null = null;
const listeners = new Set<() => void>();
const setPending = (p: PendingShare | null) => { pendingShare = p; for (const l of [...listeners]) l(); };
export const currentShare = (): PendingShare | null => pendingShare;
export function subscribeShare(l: () => void): () => void {
    listeners.add(l);
    return () => { listeners.delete(l); };
}

export function runMessageCommand(accountId: string, t: ContextTarget, c: ContextCommand, shared: SharedMessage): void {
    const go = () => void send(t, c, { id: c.command.id, name: c.command.name, type: Bots.ApplicationCommandType.Message, target_id: shared.id }, shared);
    if (secureLocalStore.getItem(okKey(accountId, c.app.id)) === '1') { go(); return; }
    setPending({
        appName: safeAppName(c.app.name, 'Bot'),
        confirm: () => {
            setPending(null);
            try { secureLocalStore.setItem(okKey(accountId, c.app.id), '1'); } catch { /* asked again next time */ }
            go();
        },
        cancel: () => setPending(null),
    });
}
