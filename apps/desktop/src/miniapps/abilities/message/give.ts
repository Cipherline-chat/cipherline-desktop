/**
 * The member chose an app's entry in a message's menu (contract §40.2): ask, then hand the one message over and open the
 * app. Nothing goes to the server but what opening an app already tells it, plus the app-only ids of the people whose
 * messages are on screen (asked for all at once, so it does not show which one was chosen).
 */
import { miniappsStore } from '../../store';
import { mentionsLinks } from '../../mentions/host';
import { toAppUserIds } from '../../runtime/records';
import { fileOfBlob, handOver, type HandedFile, type HandOver } from './handover';
import { messageLink } from './link';
import type { MessageApp } from './menu';
import { attachmentsOf, refusalFor, refusalWords, textOf, timeOf, type ChatRow } from './pick';
import { askHandOver } from './sheetState';

export interface GiveHost {
    token: string;
    /** The channel the message is in (the app sits in its own). */
    channelId: string;
    /** The row as the chat holds it now; undefined once deleted. */
    rowNow(): ChatRow | undefined;
    expiresAt(row: ChatRow): number | null;
    /** User ids the member has blocked. */
    blocked(): ReadonlySet<string>;
    /** The name the chat shows for the writer, and their user id; `userId` null for imported history. */
    author(row: ChatRow): { userId: string | null; name: string };
    /** The writers of the messages loaded here. */
    writers(): string[];
    /** The decrypted contents of the row's attachment, when this device has them. */
    blobUrl(): string | null;
    notice(words: string): void;
}

const WRITERS_MAX = 100;

export async function giveMessageToApp(app: MessageApp, actionId: string, label: string, host: GiveHost): Promise<void> {
    const check = (): ChatRow | null => {
        const row = host.rowNow();
        const why = refusalFor(row, { blocked: host.blocked(), expiresAt: row ? host.expiresAt(row) : null, now: Date.now() });
        if (why) { host.notice(refusalWords(why)); return null; }
        return row!;
    };
    const first = check();
    if (!first) return;
    const url = host.blobUrl();
    const who = host.author(first);
    const attachments = attachmentsOf(first);
    const ticked = await askHandOver({
        app: app.name, server: mentionsLinks()?.findApp?.(app.installId)?.serverName ?? '', action: label, goesTo: app.goesTo, author: who.name, text: textOf(first),
        attachments: attachments.map((a) => ({ ...a, ready: !!url })),
    });
    if (!ticked) return;
    // While the window was open it may have been deleted, edited or expired: what goes is what is there now.
    const row = check();
    if (!row) return;

    const files = new Map<string, HandedFile>();
    const list: HandOver['message']['attachments'] = attachmentsOf(row);
    for (const i of ticked) {
        const at = host.blobUrl();
        if (!list[i] || !at) continue;
        const blob = await fetch(at).then((r) => r.blob()).catch(() => null);
        if (!blob) { host.notice(refusalWords('unreadable')); return; }
        const h = crypto.randomUUID();
        files.set(h, fileOfBlob(blob));
        list[i] = { ...list[i], size: blob.size, h };
    }
    const writer = host.author(row);
    let author: string | null = null;
    if (writer.userId) {
        const ids = [writer.userId, ...host.writers().filter((w) => w !== writer.userId)].slice(0, WRITERS_MAX);
        try {
            author = (await toAppUserIds(host.token, app.installId, [...ids].sort())).get(writer.userId) ?? null;
        } catch { /* offline: the name alone */ }
    }
    if (!check()) return;
    handOver(app.installId, {
        id: crypto.randomUUID(),
        action: actionId,
        files,
        message: {
            text: textOf(row), author, author_name: writer.name.slice(0, 64), at_ms: timeOf(row),
            link: messageLink(host.channelId, row.id!), attachments: list,
        },
    });
    miniappsStore.openStage({ installId: app.installId, serverId: app.serverId, channelId: app.channelId, appId: app.appId });
}
