/**
 * `chat.shareFile` (contract §32): the member picks a text channel, the file lands in that chat's message box, and they
 * send it from there, so it goes the way every attachment does (limits, the server's rules, encryption).
 */
export interface ShareRequest {
    serverId: string;
    appName: string;
    name: string;
    size: number;
    /** Reads the bytes into a File; `progress` 0..1. */
    load: (progress: (p: number) => void) => Promise<File>;
    done: () => void;
}

let current: ShareRequest | null = null;
const listeners = new Set<() => void>();
const tell = () => { for (const l of [...listeners]) l(); };
export const currentShare = (): ShareRequest | null => current;
export const subscribeShare = (l: () => void): (() => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

export function openShare(r: ShareRequest): boolean {
    if (current) return false;
    current = r;
    tell();
    return true;
}
export function closeShare(): void {
    const was = current;
    current = null;
    tell();
    was?.done();
}

// ── handing the file to the chat ──
interface Waiting { channelId: string; files: File[] }
let waiting: Waiting | null = null;
const takers = new Set<() => void>();

export function handToChat(channelId: string, files: File[]): void {
    waiting = { channelId, files };
    for (const l of [...takers]) l();
}

/** The chat that shows `channelId` takes what waits for it (ChatPane). Returns the unsubscribe. */
export function takeSharedFiles(channelId: string | undefined, take: (files: File[]) => void): () => void {
    const look = () => {
        if (!channelId || waiting?.channelId !== channelId) return;
        const { files } = waiting;
        waiting = null;
        take(files);
    };
    takers.add(look);
    look();
    return () => { takers.delete(look); };
}
