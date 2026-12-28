/**
 * Bot platform T8: the member-side REST calls (contract 5, 8, 8.2, 9.2). Thin: every call returns the parsed body or
 * throws an `AppsApiError` with a stable code the UI turns into a calm sentence. No content travels here in clear:
 * invocations carry only sealed envelopes and routing ids.
 */
import axios from 'axios';
import type { Bots, StoreReviews } from '@cipherline/shared';
import { apiUrl } from '../apiPath';

export class AppsApiError extends Error {
    code: string;
    status: number | null;
    constructor(code: string, status: number | null, message?: string) {
        super(message ?? code);
        this.code = code;
        this.status = status;
    }
}

const auth = (token: string) => ({ headers: { Authorization: `Bearer ${token}` } });

function wrap(e: unknown): AppsApiError {
    const r = (e as { response?: { status?: number; data?: { code?: unknown; cl_code?: unknown; message?: unknown } } })?.response;
    const status = r?.status ?? null;
    const code = typeof r?.data?.cl_code === 'string' ? r.data.cl_code
        : typeof r?.data?.code === 'string' ? r.data.code
        : status === 429 ? 'RATE_LIMITED' : status === 404 ? 'NOT_FOUND' : status === 403 ? 'FORBIDDEN' : status === 503 ? 'UNAVAILABLE' : status ? 'ERROR' : 'OFFLINE';
    return new AppsApiError(code, status, typeof r?.data?.message === 'string' ? r.data.message : undefined);
}

async function call<T>(p: Promise<{ data: T }>): Promise<T> {
    try {
        return (await p).data;
    } catch (e) {
        throw wrap(e);
    }
}

export interface AppsAccess { enabled: boolean; use: boolean; dm: boolean; install: boolean; develop: boolean; webhook: boolean }

export const appsApi = {
    access: (token: string) => call<AppsAccess>(axios.get(apiUrl`/apps/me`, auth(token))),
    /** Item 11: `channelId` lets the server hide commands that are off in that channel (older APIs ignore it). */
    palette: (token: string, serverId: string, channelId?: string | null) =>
        call<unknown>(axios.get(apiUrl`/servers/${serverId}/app-commands`, { ...auth(token), ...(channelId ? { params: { channel_id: channelId } } : {}) })),
    /** The commands one bot offers in my DM with it (same shape as `palette`). */
    dmPalette: (token: string, dmId: string) => call<unknown>(axios.get(apiUrl`/app-dms/${dmId}/commands`, auth(token))),
    serverApps: (token: string, serverId: string) => call<unknown[]>(axios.get(apiUrl`/servers/${serverId}/apps`, auth(token))),
    updateServerApp: (token: string, serverId: string, appId: string, body: { permissions?: string; scopes?: string[] }) =>
        call<unknown>(axios.patch(apiUrl`/servers/${serverId}/apps/${appId}`, body, auth(token))),
    removeServerApp: (token: string, serverId: string, appId: string) => call<unknown>(axios.delete(apiUrl`/servers/${serverId}/apps/${appId}`, auth(token))),
    releaseServerApp: (token: string, serverId: string, appId: string) => call<{ ok?: boolean; still_frozen?: boolean }>(axios.post(apiUrl`/servers/${serverId}/apps/${appId}/release`, {}, auth(token))),
    publicProfile: (token: string, appId: string) => call<Record<string, unknown>>(axios.get(apiUrl`/applications/${appId}/public`, auth(token))),
    devices: (token: string, appId: string) => call<Record<string, unknown>>(axios.get(apiUrl`/applications/${appId}/devices`, auth(token))),
    invoke: (token: string, body: Record<string, unknown>) => call<{ id: string }>(axios.post(apiUrl`/interactions`, body, auth(token))),
    autocomplete: (token: string, body: Record<string, unknown>) => call<{ id: string }>(axios.post(apiUrl`/interactions/autocomplete`, body, auth(token))),
    pending: (token: string) => call<{ items: unknown[] }>(axios.get(apiUrl`/interactions/pending`, auth(token))),
    ack: (token: string, interactionId: string, uptoSeq?: number) =>
        call<unknown>(axios.post(apiUrl`/interactions/${interactionId}/ack`, uptoSeq != null ? { upto_seq: uptoSeq } : {}, auth(token))),
    epoch: (token: string, channelId: string) =>
        call<{ epoch: number; fingerprint_b64: string | null; inbox_pub_b64?: string | null }>(axios.get(apiUrl`/channels/${channelId}/epoch`, auth(token))),
    /** Contract 8.2 for an epoch that already exists: a 'backfill' re-claim with the same fingerprint fills the box. */
    publishInbox: (token: string, channelId: string, epoch: number, fingerprintB64: string, inboxPubB64: string) =>
        call<{ ok: boolean; fingerprint_b64: string | null; inbox_pub_b64?: string | null }>(axios.post(apiUrl`/channels/${channelId}/epoch`,
            { epoch, fingerprint_b64: fingerprintB64, rotation_reason: 'backfill', inbox_pub_b64: inboxPubB64 }, auth(token))),
    webhookKey: (token: string, serverId: string, webhookId: string) =>
        call<{ id: string; signing_pub_b64: string; cl_kind: string; name: string; deleted: boolean }>(axios.get(apiUrl`/servers/${serverId}/webhooks/${webhookId}/key`, auth(token))),
    openDm: (token: string, appId: string) => call<Record<string, unknown>>(axios.post(apiUrl`/app-dms/open/${appId}`, {}, auth(token))),
    report: (token: string, body: Record<string, unknown>) => call<unknown>(axios.post(apiUrl`/reports`, body, auth(token))),
    // ── Per-command permissions (item 11, contract 9.5.c) ──
    commandPermissions: (token: string, serverId: string, appId: string) =>
        call<Bots.ServerAppCommandPermissionsView>(axios.get(apiUrl`/servers/${serverId}/apps/${appId}/commands/permissions`, auth(token))),
    putCommandPermissions: (token: string, serverId: string, appId: string, targetId: string, permissions: Bots.ApplicationCommandPermission[]) =>
        call<Bots.GuildApplicationCommandPermissions>(axios.put(apiUrl`/servers/${serverId}/apps/${appId}/commands/${targetId}/permissions`, { permissions }, auth(token))),
    /** The pickers' directory: roles, text channels and members of the server (existing member routes). */
    serverRoles: (token: string, serverId: string) => call<unknown[]>(axios.get(apiUrl`/servers/${serverId}/roles`, auth(token))),
    serverChannels: (token: string, serverId: string) => call<unknown[]>(axios.get(apiUrl`/servers/${serverId}/channels`, auth(token))),
    serverMembers: (token: string, serverId: string) => call<unknown[]>(axios.get(apiUrl`/servers/${serverId}/members`, auth(token))),
    // ── bot reactions (claude/bot-parity-reactions, contract 9.5.b) ──
    /** A member's reaction on a bot's own post, sealed to that bot (it alone receives it). */
    reactionHandOff: (token: string, body: { channel_id: string; message_id: string; action: 'add' | 'remove'; sealed: unknown[] }) =>
        call<{ delivered: boolean }>(axios.post(apiUrl`/app-reactions`, body, auth(token))),
    // ── bot pictures (contract 9.5.e, branch claude/bot-parity-pictures-ui) ──
    /** `{download_url, mime_type, sha256, expires_in}` of a bot's icon or banner; 404 when unset. */
    appImage: (token: string, appId: string, which: 'icon' | 'banner') =>
        call<{ download_url: string; mime_type: string; sha256?: string; expires_in?: number }>(axios.get(apiUrl`/applications/${appId}/images/${which}`, auth(token))),
    appImageUpload: (token: string, appId: string, which: 'icon' | 'banner', body: { size_bytes: number; mime_type: string }) =>
        call<{ attachment_id: string; upload_url: string }>(axios.post(apiUrl`/applications/${appId}/images/${which}/uploads`, body, auth(token))),
    setAppImage: (token: string, appId: string, which: 'icon' | 'banner', ref: { attachment_id: string; key_b64: string; nonce_b64: string; sha256: string }) =>
        call<unknown>(axios.put(apiUrl`/applications/${appId}/images/${which}`, ref, auth(token))),
    clearAppImage: (token: string, appId: string, which: 'icon' | 'banner') => call<unknown>(axios.delete(apiUrl`/applications/${appId}/images/${which}`, auth(token))),
    // ── bot directory (docs/plans/bot-directory.md section 11) ──
    directory: (token: string, params: { q?: string; category?: string; sort?: string; cursor?: string }) =>
        call<Bots.BotDirectoryPage>(axios.get(apiUrl`/bot-directory`, { ...auth(token), params })),
    directoryCategories: (token: string) => call<{ total: number; categories: { id: string; count: number }[] }>(axios.get(apiUrl`/bot-directory/categories`, auth(token))),
    directoryDetail: (token: string, appId: string) => call<Bots.BotDirectoryDetail>(axios.get(apiUrl`/bot-directory/${appId}`, auth(token))),
    directoryReport: (token: string, appId: string, body: { reason: string; note?: string }) =>
        call<{ ok: boolean }>(axios.post(apiUrl`/bot-directory/${appId}/reports`, body, auth(token))),

    // ── store reviews (docs/specs/store-reviews-api.md) ──
    reviews: (token: string, kind: StoreReviews.StoreReviewKind, id: string, params: { sort?: string; cursor?: string }) =>
        call<StoreReviews.StoreReviewList>(axios.get(apiUrl`/store-reviews/${kind}/${id}`, { ...auth(token), params })),
    writeReview: (token: string, kind: StoreReviews.StoreReviewKind, id: string, body: StoreReviews.StoreReviewWrite) =>
        call<StoreReviews.StoreReview>(axios.put(apiUrl`/store-reviews/${kind}/${id}/mine`, body, auth(token))),
    deleteReview: (token: string, kind: StoreReviews.StoreReviewKind, id: string) =>
        call<{ ok: boolean }>(axios.delete(apiUrl`/store-reviews/${kind}/${id}/mine`, auth(token))),
    setReviewHelpful: (token: string, reviewId: string, on: boolean) =>
        call<{ helpful_count: number; helpful_by_me: boolean }>(on
            ? axios.put(apiUrl`/store-reviews/reviews/${reviewId}/helpful`, {}, auth(token))
            : axios.delete(apiUrl`/store-reviews/reviews/${reviewId}/helpful`, auth(token))),
    reportReview: (token: string, reviewId: string, body: { reason: string; note?: string }) =>
        call<{ ok: boolean }>(axios.post(apiUrl`/store-reviews/reviews/${reviewId}/reports`, body, auth(token))),
    replyToReview: (token: string, reviewId: string, body: string) =>
        call<StoreReviews.StoreReviewReply>(axios.put(apiUrl`/store-reviews/reviews/${reviewId}/reply`, { body }, auth(token))),
    deleteReviewReply: (token: string, reviewId: string) =>
        call<{ ok: boolean }>(axios.delete(apiUrl`/store-reviews/reviews/${reviewId}/reply`, auth(token))),
    // ── DMs with a bot (plan 5.6, contract 9.2): envelopes only, the server never sees what they say ──
    listDms: (token: string) => call<unknown[]>(axios.get(apiUrl`/app-dms`, auth(token))),
    readDm: (token: string, dmId: string, deviceId: string) => call<unknown>(axios.post(apiUrl`/app-dms/${dmId}/read`, { device_id: deviceId }, auth(token))),
    closeDm: (token: string, appId: string) => call<unknown>(axios.delete(apiUrl`/app-dms/open/${appId}`, auth(token))),
    dmMessages: (token: string, dmId: string) => call<{ channel_id: string; messages: unknown[] }>(axios.get(apiUrl`/app-dms/${dmId}/messages`, auth(token))),
    sendDm: (token: string, dmId: string, body: { sender_device_id: string; envelope_b64: string }) =>
        call<Record<string, unknown>>(axios.post(apiUrl`/app-dms/${dmId}/messages`, body, auth(token))),
    /** The member's own devices (self copies of a DM). Claims one-time prekeys, so only call it when sending. */
    ownBundles: (token: string, userId: string) => call<unknown[]>(axios.get(apiUrl`/keys/prekey_bundle`, { ...auth(token), params: { user_id: userId } })),
    /** Identity keys only (no prekey claim): to check a DM copy that came from one of the member's other devices. */
    ownIdentities: (token: string, userId: string) => call<unknown[]>(axios.get(apiUrl`/keys/identity_keys`, { ...auth(token), params: { user_id: userId } })),
    /** Blocking a bot is blocking its account, exactly like a member (the server stops DMs both ways). */
    friendStatus: (token: string, userId: string) => call<{ status?: string }>(axios.get(apiUrl`/friends/status/${userId}`, auth(token))),
    block: (token: string, userId: string) => call<unknown>(axios.post(apiUrl`/friends/block`, { target_id: userId }, auth(token))),
    unblock: (token: string, userId: string) => call<unknown>(axios.post(apiUrl`/friends/unblock`, { target_id: userId }, auth(token))),
    /** Speak-only voice bots (spec 20.5): hand a bot in my call its sealed send key. Shapes only; the server cannot open it. */
    voiceKey: (token: string, callId: string, botUserId: string, body: { epoch: number; key_check_b64: string; sealed: unknown[] }) =>
        call<{ ok: boolean; delivered_to: number }>(axios.post(apiUrl`/huddles/calls/${callId}/bots/${botUserId}/voice-key`, body, auth(token))),
    /** Moderators: remove a voice bot from a call, or turn its voice off / on for this call. */
    moderateVoiceBot: (token: string, callId: string, botUserId: string, action: 'remove' | 'voice_off' | 'voice_on') =>
        call<{ ok: boolean }>(axios.post(apiUrl`/huddles/calls/${callId}/bots/${botUserId}/moderate`, { action }, auth(token))),
};
