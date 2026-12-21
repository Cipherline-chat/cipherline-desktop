/**
 * "A channel key just landed on this device." A tiny in-renderer bus so things that wait on one channel's key (the server rules'
 * custom lists in the hidden policy channel) can act the instant it arrives instead of on a poll. Pure, no React.
 */
const listeners = new Set<(channelId: string) => void>();

/** Call `fn(channelId)` whenever a key for any channel is stored here. Returns the unsubscribe. */
export function onChannelKeyStored(fn: (channelId: string) => void): () => void {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
}

export function notifyChannelKeyStored(channelId: string): void {
    for (const l of listeners) { try { l(channelId); } catch { /* a listener must never break key storage */ } }
}
