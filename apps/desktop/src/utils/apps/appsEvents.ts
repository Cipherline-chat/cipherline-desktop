/**
 * Bot platform T8: the WS events bots produce, forwarded by useRealtime onto the window bus (one event name, the WS
 * event inside) and routed by AppsHost into appsClient. Kept apart from appsClient so useRealtime pulls in no bot code.
 */
export const APPS_WS_EVENT = 'cipherline:apps-ws';

export const APPS_WS_EVENTS: ReadonlySet<string> = new Set([
    'app:interaction_reply',
    // A bot wants to post in a channel that has no drop box yet: publish one (Dashboard).
    'channel:inbox_needed',
    'channel:app_message',
    'channel:app_message_update',
    'channel:app_message_delete',
    'server:commands_updated',
    'server:app_installed',
    'server:app_removed',
    'app:dm_message',
    // A bot changed or removed one of its own DM messages (a button's answer, an edited reply).
    'app:dm_message_update',
    'app:dm_message_delete',
    // Bot gap 12: another of my devices read a bot DM (its unread badge clears).
    'app:dm_read',
    // Speak-only voice bots (spec 20.5): join / leave / key_request / key_ack, consumed by BotVoiceBridge in a call.
    'huddle:bot_voice',
]);

export interface AppsWsDetail { event: string; data: unknown }
