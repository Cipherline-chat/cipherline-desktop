/**
 * The `link` of a handed message (contract §40.4): ids only, opaque to the app, and nothing outside Cipherline can open
 * it. `message.show` asks the Dashboard to take the member there through `onShowMessage`; the channel must be one of the
 * app's own server, and reading it is permission-checked like any other jump.
 */
const PREFIX = 'cipherline-message:';
const LINK_RE = /^cipherline-message:([0-9a-fA-F-]{36}):([0-9a-fA-F-]{36})$/;

export const messageLink = (channelId: string, messageId: string): string => `${PREFIX}${channelId}:${messageId}`;

export function parseMessageLink(link: unknown): { channelId: string; messageId: string } | null {
    const m = typeof link === 'string' ? LINK_RE.exec(link) : null;
    return m ? { channelId: m[1], messageId: m[2] } : null;
}

export interface ShowRequest { serverId: string; channelId: string; messageId: string }
const listeners = new Set<(r: ShowRequest) => void>();

export function onShowMessage(l: (r: ShowRequest) => void): () => void {
    listeners.add(l);
    return () => { listeners.delete(l); };
}
export function requestShowMessage(r: ShowRequest): void {
    for (const l of [...listeners]) l(r);
}
