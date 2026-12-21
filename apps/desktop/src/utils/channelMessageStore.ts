/**
 * The three records that used to be Dashboard `useState`: channel message
 * threads and the per-channel unread / mention counts. See utils/keyedStore.ts
 * for why. One Dashboard exists at a time; it resets these on mount and on
 * unmount (sign-out), so nothing leaks between accounts.
 */
import { createKeyedStore } from './keyedStore';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the thread rows are untyped REST/WS payloads (same as the old Dashboard state)
export const channelMessageStore = createKeyedStore<any[]>();
export const channelUnreadStore = createKeyedStore<number>();
export const channelMentionStore = createKeyedStore<number>();

/** Stable empty thread so `?? EMPTY_THREAD` never changes identity between renders. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const EMPTY_THREAD: any[] = [];

/** Drop-in for the old `channelMessagesRef`: `.current` is always the live record. */
export const channelMessagesLive = {
    get current() { return channelMessageStore.get(); },
};

export const channelUnreadLive = { get current() { return channelUnreadStore.get(); } };
export const channelMentionLive = { get current() { return channelMentionStore.get(); } };

/** Longest a count change waits before Dashboard (rail badges, tray) re-renders from it. */
export const COUNT_PUBLISH_MS = 250;
