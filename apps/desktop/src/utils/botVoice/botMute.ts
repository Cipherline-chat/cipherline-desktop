/** "Mute" (for me) on a voice bot: kept on this device, shared by the call's bot cards and the channel list. */
import { useCallback, useSyncExternalStore } from 'react';
import secureLocalStore from '../secureLocalStore';

const PREFIX = 'cipherline_bot_voice_muted_';
const listeners = new Set<(botUserId: string, muted: boolean) => void>();

export function readBotMuted(botUserId: string): boolean {
    try { return secureLocalStore.getItem(`${PREFIX}${botUserId}`) === '1'; } catch { return false; }
}

export function writeBotMuted(botUserId: string, muted: boolean): void {
    try {
        if (muted) secureLocalStore.setItem(`${PREFIX}${botUserId}`, '1');
        else secureLocalStore.removeItem(`${PREFIX}${botUserId}`);
    } catch { /* a UI preference; best-effort */ }
    for (const l of listeners) l(botUserId, muted);
}

export function subscribeBotMuted(l: (botUserId: string, muted: boolean) => void): () => void {
    listeners.add(l);
    return () => { listeners.delete(l); };
}

export function useBotMuted(botUserId: string): boolean {
    const sub = useCallback((l: () => void) => subscribeBotMuted(l), []);
    return useSyncExternalStore(sub, () => readBotMuted(botUserId), () => false);
}
