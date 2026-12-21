/**
 * Channel webhooks: the member REST calls behind Channel settings → Webhooks and Server settings → Webhooks
 * (API: apps/api/src/app-webhooks/webhooks.controller.ts `MemberWebhooksController`). Every call is re-checked by the
 * server (MANAGE_WEBHOOKS in the webhook's channel, adults only, rate limited); nothing here is a security boundary.
 * A webhook's token comes back only from create and "New URL"; the server keeps a hash.
 */
import axios from 'axios';
import { apiUrl } from '../apiPath';
import { AppsApiError } from '../apps/appsApi';

export interface Webhook {
    id: string;
    guild_id: string;
    channel_id: string;
    name: string;
    /** The avatar's attachment id, or null for the lettered default. */
    avatar: string | null;
    cl_avatar_key_b64?: string;
    cl_avatar_nonce_b64?: string;
    application_id: string | null;
    user: { id: string } | null;
    cl_kind: 'plain' | 'sealed';
    cl_signing_pub_b64: string;
    cl_delivered_through_cipherline: boolean;
    /** Only on create and "New URL". */
    token?: string;
    url?: string;
}

export interface WebhookSettings { allow_plain: boolean; plain_available: boolean }

const auth = (token: string) => ({ headers: { Authorization: `Bearer ${token}` } });

function wrap(e: unknown): AppsApiError {
    const r = (e as { response?: { status?: number; data?: { code?: unknown; cl_code?: unknown; message?: unknown } } })?.response;
    const status = r?.status ?? null;
    const code = typeof r?.data?.cl_code === 'string' ? r.data.cl_code
        : typeof r?.data?.code === 'string' ? r.data.code
        : typeof r?.data?.code === 'number' && r.data.code === 30007 ? 'WEBHOOK_LIMIT'
        : status === 429 ? 'RATE_LIMITED' : status === 404 ? 'NOT_FOUND' : status === 403 ? 'FORBIDDEN' : status === 503 ? 'UNAVAILABLE' : status === 400 ? 'INVALID' : status ? 'ERROR' : 'OFFLINE';
    return new AppsApiError(code, status, typeof r?.data?.message === 'string' ? r.data.message : undefined);
}

async function call<T>(p: Promise<{ data: T }>): Promise<T> {
    try {
        return (await p).data;
    } catch (e) {
        throw wrap(e);
    }
}

export const webhooksApi = {
    /** The server's channels, for the channel picker and the "Posts to" line. */
    channels: (token: string, serverId: string) =>
        call<Array<{ channel_id: string; name: string; kind: string }>>(axios.get(apiUrl`/servers/${serverId}/channels`, auth(token))),
    listChannel: (token: string, serverId: string, channelId: string) =>
        call<Webhook[]>(axios.get(apiUrl`/servers/${serverId}/channels/${channelId}/webhooks`, auth(token))),
    listServer: (token: string, serverId: string) => call<Webhook[]>(axios.get(apiUrl`/servers/${serverId}/webhooks`, auth(token))),
    create: (token: string, serverId: string, channelId: string, body: { name: string; cl_kind: 'plain' | 'sealed'; signing_pub_b64?: string }) =>
        call<Webhook>(axios.post(apiUrl`/servers/${serverId}/channels/${channelId}/webhooks`, body, auth(token))),
    update: (token: string, serverId: string, webhookId: string, body: { name?: string; channel_id?: string }) =>
        call<Webhook>(axios.patch(apiUrl`/servers/${serverId}/webhooks/${webhookId}`, body, auth(token))),
    remove: (token: string, serverId: string, webhookId: string) => call<unknown>(axios.delete(apiUrl`/servers/${serverId}/webhooks/${webhookId}`, auth(token))),
    newUrl: (token: string, serverId: string, webhookId: string) =>
        call<Webhook>(axios.post(apiUrl`/servers/${serverId}/webhooks/${webhookId}/token`, {}, auth(token))),
    setAvatar: (token: string, serverId: string, webhookId: string, body: { attachment_id: string; key_b64: string; nonce_b64: string }) =>
        call<Webhook>(axios.put(apiUrl`/servers/${serverId}/webhooks/${webhookId}/avatar`, body, auth(token))),
    clearAvatar: (token: string, serverId: string, webhookId: string) =>
        call<Webhook>(axios.delete(apiUrl`/servers/${serverId}/webhooks/${webhookId}/avatar`, auth(token))),
    settings: (token: string, serverId: string) => call<WebhookSettings>(axios.get(apiUrl`/servers/${serverId}/webhook-settings`, auth(token))),
    putSettings: (token: string, serverId: string, allowPlain: boolean) =>
        call<{ allow_plain: boolean }>(axios.put(apiUrl`/servers/${serverId}/webhook-settings`, { allow_plain: allowPlain }, auth(token))),
};
