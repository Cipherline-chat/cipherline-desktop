/**
 * An app's own chat on the computer (contract §2.1, docs/plans/apps/app-chat.md §3). The chat is the app channel's chat
 * in the pane a channel's chat takes beside an app: Dashboard holds the open channel, so it publishes here which app
 * channels have a chat, which one is on screen, and how to open and close one. The app's header and the full-screen
 * bar read it.
 */
import { createContext, useSyncExternalStore } from 'react';
import type { Miniapps } from '@cipherline/shared';
import { channelUnreadStore } from '../utils/channelMessageStore';

export interface AppChatHost {
    /** Channel id -> what its chat allows. An app without a chat is not in here. */
    chats: Record<string, Miniapps.AppChat>;
    /** The app channel whose chat is on screen. */
    shown: string | null;
    open: (channelId: string) => void;
    close: () => void;
}

let host: AppChatHost | null = null;
const listeners = new Set<() => void>();
export function publishAppChats(next: AppChatHost | null): void { host = next; listeners.forEach((l) => l()); }
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const useAppChatHost = (): AppChatHost | null => useSyncExternalStore(subscribe, () => host, () => host);

export interface AppChatButton { open: boolean; unread: number; toggle: () => void }
/** The speech-bubble button of the app in this channel; null = the app has no chat. */
export function useAppChatButton(channelId: string | null | undefined): AppChatButton | null {
    const h = useAppChatHost();
    const read = () => (channelId ? channelUnreadStore.get()[channelId] ?? 0 : 0);
    const unread = useSyncExternalStore((l) => (channelId ? channelUnreadStore.subscribeKey(channelId, l) : () => {}), read, read);
    if (!h || !channelId || !h.chats[channelId]) return null;
    const open = h.shown === channelId;
    return { open, unread: open ? 0 : unread, toggle: () => (open ? h.close() : h.open(channelId)) };
}

/** Set around the chat in the window beside an app: its one header row draws the app's icon and "X chat" (`appId`), or the channel's own, and the X. */
export const AppChatHeaderContext = createContext<{ appId: string | null; name: string; close: () => void } | null>(null);
