/** The chat's end of contract §40: given a right-clicked message of a server channel, the "Apps" row, or nothing. */
import { useCallback, useEffect, useRef } from 'react';
import type { ContextMenuItem } from '../../../components/primitives/ContextMenu';
import { readCachedFriends } from '../../../utils/bootListCache';
import { useMiniappsUsable } from '../../usable';
import { giveMessageToApp } from './give';
import { appsMenuItem, messageApps, messageAppsLoading, prefetchMessageApps } from './menu';
import { canHandOver, type ChatRow } from './pick';

export interface ChatForApps {
    messages: ChatRow[];
    objectUrls: Record<string, string | undefined>;
    myUserId?: string;
    authorOf(m: ChatRow): { userId: string | null; name: string };
    /** When this message deletes itself; null: kept. */
    expiresAt(m: ChatRow): number | null;
    notice(words: string): void;
}

export function useAppsForMessage(token: string | null, channel: { server_id: string; channel_id: string } | null | undefined) {
    const usable = useMiniappsUsable(channel ? token : null);
    const serverId = channel?.server_id, channelId = channel?.channel_id;
    useEffect(() => {
        if (usable.enabled && token && serverId) prefetchMessageApps(token, serverId);
    }, [usable.enabled, token, serverId, channelId]);
    // What the chat holds NOW, for the checks made while the window is open.
    const latest = useRef<{ chat: ChatForApps | null; channelId?: string }>({ chat: null });
    useEffect(() => { latest.current.channelId = channelId; });

    /** `own` reads a row the message list holds in another form (a bot's or webhook's post). */
    const forMessage = useCallback((msg: ChatRow, chat: ChatForApps, own?: (messages: ChatRow[]) => ChatRow | undefined): ContextMenuItem | null => {
        latest.current.chat = chat;
        if (!usable.enabled || !token || !serverId || !channelId || !canHandOver(msg)) return null;
        prefetchMessageApps(token, serverId);
        return appsMenuItem(messageApps(serverId), (app, action, label) => {
            const now = () => latest.current.chat ?? chat;
            void giveMessageToApp(app, action, label, {
                token,
                channelId,
                rowNow: () => (latest.current.channelId !== channelId ? undefined : own ? own(now().messages) : now().messages.find((m) => m.id === msg.id)),
                expiresAt: (row) => now().expiresAt(row),
                blocked: () => new Set(readCachedFriends(chat.myUserId)?.blocked.map((b) => b.user_id) ?? []),
                author: (row) => now().authorOf(row),
                writers: () => [...new Set(now().messages.map((m) => m.sender_user_id).filter((u): u is string => !!u))],
                blobUrl: () => now().objectUrls[msg.id!] ?? null,
                notice: chat.notice,
            });
        });
    }, [usable.enabled, token, serverId, channelId]);

    /** For a menu drawn while the apps are still being read: the row once they are here. null: nothing is coming. */
    const later = useCallback((msg: ChatRow, chat: ChatForApps, own?: (messages: ChatRow[]) => ChatRow | undefined): Promise<ContextMenuItem | null> | null => {
        if (!usable.enabled || !serverId || !canHandOver(msg)) return null;
        return messageAppsLoading(serverId)?.then(() => forMessage(msg, chat, own)) ?? null;
    }, [usable.enabled, serverId, forMessage]);

    /** Keeps the chat an open window looks at current, once a menu was used. */
    const keep = useCallback((messages: ChatRow[], objectUrls: Record<string, string | undefined>) => {
        if (latest.current.chat) latest.current.chat = { ...latest.current.chat, messages, objectUrls };
    }, []);
    return [forMessage, keep, later] as const;
}
