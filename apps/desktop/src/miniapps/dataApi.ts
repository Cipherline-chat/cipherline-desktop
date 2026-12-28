/**
 * REST calls for topics and the private inbox (contract §16.7). Same conventions as api.ts (which covers the rest of
 * the apps routes); ids of members here are MEMBER ids, and `authors` carries what a host needs to check signatures.
 */
import axios from 'axios';
import { apiUrl } from '../utils/apiPath';
import { MiniappsApiError } from './api';

const auth = (token: string) => ({ headers: { Authorization: `Bearer ${token}` } });
async function call<T>(p: Promise<{ data: T }>): Promise<T> {
    try { return (await p).data; } catch (e) {
        const r = (e as { response?: { status?: number; data?: { code?: unknown; cl_code?: unknown } } })?.response;
        const status = r?.status ?? null;
        const code = typeof r?.data?.cl_code === 'string' ? r.data.cl_code : typeof r?.data?.code === 'string' ? r.data.code
            : status === 429 ? 'RATE_LIMITED' : status === 404 ? 'NOT_FOUND' : status === 403 ? 'FORBIDDEN' : status === 400 ? 'BAD_REQUEST'
            : status === 413 ? 'MINIAPP_TOO_LARGE' : status ? 'ERROR' : 'OFFLINE';
        throw new MiniappsApiError(code, status);
    }
}

/** Keys a reply's authors signed with, including people who have left the server. */
export type Authors = Record<string, { app_user_id: string; devices: Record<string, string> }>;

export interface SealedTopicEvent {
    seq: number; author_user_id: string; author_device_id: string; client_event_id: string; created_at: number;
    as?: string; reply?: boolean; card?: boolean; replaces?: number; rules?: string[];
    /** Erased on the server: no sealed fields. */
    redacted?: boolean; epoch?: number; nonce?: string; ct?: string; sig?: string;
}
export interface SealedTopicRow {
    topic_id: string; created_by: string | null; created_at: number; head_seq: number; last_at: number; last_by: string | null;
    replies: number; locked: boolean; card: SealedTopicEvent | null;
}

export interface SealedReason { nonce: string; ct: string; sig: string; by_user_id: string; by_device_id: string }
export interface ServerItem {
    id: string; box: string; status: 'open' | 'approved' | 'rejected' | 'archived'; rev: number; created: number; updated: number;
    author_user_id: string; author_device_id: string; client_id: string; g: number; cert_hash: string; t: number;
    nonce: string; ct: string; wrapped: string; sig: string; reason: SealedReason | null; files: Array<{ file_id: string; bytes: number }>;
}
export interface SignedCertRow { n: number; cert: string; sig: string }
export interface Candidate {
    user_id: string; app_user_id: string;
    devices: Array<{ device_id: string; identity_key: string; signed_prekey: { id: number; public: string; signature: string } }>;
}
export interface KeyShare { g: number; to_user_id: string; to_device_id: string; wrapped: string }
export interface BoxState {
    open: boolean; opens_at: number | null; closes_at: number | null; per_member: number; per_member_counts: 'all' | 'open'; max_total: number | null;
    mine: number; total: number | null; full: boolean; may_submit_action: boolean; latest_n: number;
    /** This app can have no forms here at all (Cipherline has not reviewed it). Absent from an older API. */
    unavailable?: 'not_reviewed';
}

const base = (installId: string) => apiUrl`/miniapps/installs/${installId}`;

export const dataApi = {
    topics: (token: string, installId: string, q: { order?: string; before?: string; limit?: number; ids?: string[] }) =>
        call<{ topics: SealedTopicRow[]; next: string | null; authors: Authors }>(axios.get(`${base(installId)}/topics`, {
            ...auth(token), params: { order: q.order, before: q.before, limit: q.limit, ...(q.ids ? { ids: q.ids.join(',') } : {}) },
        })),
    createTopic: (token: string, installId: string, client_topic_id: string) =>
        call<{ topic_id: string }>(axios.post(`${base(installId)}/topics`, { client_topic_id }, auth(token))),
    topicEvents: (token: string, installId: string, topicId: string, q: { after?: number; before?: number; limit?: number }) =>
        call<{ head_seq: number; locked: boolean; more: boolean; first_seq?: number; last_seq?: number; events: SealedTopicEvent[]; authors: Authors }>(
            axios.get(`${base(installId)}/topics/${encodeURIComponent(topicId)}/events`, { ...auth(token), params: q })),
    appendTopic: (token: string, installId: string, topicId: string, body: Record<string, unknown>) =>
        call<{ seq: number; duplicate?: boolean }>(axios.post(`${base(installId)}/topics/${encodeURIComponent(topicId)}/events`, body, auth(token))),
    lockTopic: (token: string, installId: string, topicId: string, locked: boolean) =>
        call<unknown>(axios.patch(`${base(installId)}/topics/${encodeURIComponent(topicId)}`, { locked }, auth(token))),
    deleteTopic: (token: string, installId: string, topicId: string) =>
        call<unknown>(axios.delete(`${base(installId)}/topics/${encodeURIComponent(topicId)}`, auth(token))),
    redactTopic: (token: string, installId: string, topicId: string, seqs: number[]) =>
        call<{ redacted: number[] }>(axios.post(`${base(installId)}/topics/${encodeURIComponent(topicId)}/redact`, { seqs }, auth(token))),
    topicConfig: (token: string, installId: string) =>
        call<{ create_every_s: number; reply_every_s: number }>(axios.get(`${base(installId)}/topics/config`, auth(token))),
    setTopicConfig: (token: string, installId: string, body: { create_every_s: number; reply_every_s: number }) =>
        call<unknown>(axios.put(`${base(installId)}/topics/config`, body, auth(token))),

    certs: (token: string, installId: string, after: number) =>
        call<{ certs: SignedCertRow[]; latest_n: number }>(axios.get(`${base(installId)}/inbox/certs`, { ...auth(token), params: { after } })),
    writeCert: (token: string, installId: string, body: { device_id: string; cert: string; sig: string; shares: KeyShare[] }) =>
        call<{ n: number }>(axios.post(`${base(installId)}/inbox/certs`, body, auth(token))),
    candidates: (token: string, installId: string) =>
        call<{ users: Candidate[] }>(axios.get(`${base(installId)}/inbox/candidates`, auth(token))),
    shares: (token: string, installId: string, deviceId: string) =>
        call<{ shares: Array<{ g: number; by_user_id: string; by_device_id: string; wrapped: string }> }>(
            axios.get(`${base(installId)}/inbox/shares`, { ...auth(token), params: { device_id: deviceId } })),
    box: (token: string, installId: string, box: string) =>
        call<BoxState>(axios.get(`${base(installId)}/inbox/boxes/${encodeURIComponent(box)}`, auth(token))),
    setBox: (token: string, installId: string, box: string, body: Record<string, unknown>) =>
        call<unknown>(axios.put(`${base(installId)}/inbox/boxes/${encodeURIComponent(box)}`, body, auth(token))),
    clearBox: (token: string, installId: string, box: string) =>
        call<unknown>(axios.delete(`${base(installId)}/inbox/boxes/${encodeURIComponent(box)}`, auth(token))),
    counts: (token: string, installId: string, boxes: string[]) =>
        call<{ counts: Array<{ box: string; open: number; approved: number; rejected: number; archived: number }> }>(
            axios.get(`${base(installId)}/inbox/counts`, { ...auth(token), params: { boxes: boxes.join(',') } })),
    fileSlot: (token: string, installId: string, body: { box: string; author_device_id: string; bytes: number }) =>
        call<{ file_id: string; upload_url: string; expires_in: number }>(axios.post(`${base(installId)}/inbox/files`, body, auth(token))),
    submit: (token: string, installId: string, body: Record<string, unknown>) =>
        call<{ id: string; created: number; duplicate?: boolean }>(axios.post(`${base(installId)}/inbox/submissions`, body, auth(token))),
    submissions: (token: string, installId: string, q: { box?: string; status?: string; before?: string; limit?: number; mine?: boolean }) =>
        call<{ items: ServerItem[]; next: string | null; authors: Authors }>(axios.get(`${base(installId)}/inbox/submissions`, {
            ...auth(token), params: { box: q.box, status: q.status, before: q.before, limit: q.limit, ...(q.mine ? { mine: 1 } : {}) },
        })),
    submission: (token: string, installId: string, id: string) =>
        call<{ item: ServerItem; authors: Authors }>(axios.get(`${base(installId)}/inbox/submissions/${encodeURIComponent(id)}`, auth(token))),
    setStatus: (token: string, installId: string, body: Record<string, unknown>) =>
        call<{ changed: string[] }>(axios.post(`${base(installId)}/inbox/submissions/status`, body, auth(token))),
    deleteSubmissions: (token: string, installId: string, ids: string[]) =>
        call<unknown>(axios.post(`${base(installId)}/inbox/submissions/delete`, { ids }, auth(token))),
    fileUrl: (token: string, installId: string, submissionId: string, fileId: string) =>
        call<{ url: string; bytes: number }>(axios.get(`${base(installId)}/inbox/submissions/${encodeURIComponent(submissionId)}/files/${encodeURIComponent(fileId)}`, auth(token))),
};
export type DataApi = typeof dataApi;

/** §26: one restricted form as the server has it. The lists are sent to people who may change them only. */
export interface ServerDoc {
    box: string; rev: number; also: string[]; role_ids?: string[]; user_ids?: string[];
    record: { author_user_id: string; author_device_id: string; client_event_id: string; epoch: number; nonce: string; ct: string; sig: string } | null;
}
export const docsApi = {
    docs: (token: string, installId: string, have: string[]) =>
        call<{ docs: ServerDoc[]; hidden: string[]; authors: Authors }>(axios.get(`${base(installId)}/inbox/docs`, { ...auth(token), params: have.length ? { have: have.join(',') } : {} })),
    putDoc: (token: string, installId: string, box: string, body: Record<string, unknown>) =>
        call<{ rev: number }>(axios.put(`${base(installId)}/inbox/docs/${encodeURIComponent(box)}`, body, auth(token))),
    deleteDoc: (token: string, installId: string, box: string) =>
        call<unknown>(axios.delete(`${base(installId)}/inbox/docs/${encodeURIComponent(box)}`, auth(token))),
    docFilter: (token: string, installId: string, box: string, userIds: string[]) =>
        call<{ user_ids: string[] }>(axios.post(`${base(installId)}/inbox/docs/${encodeURIComponent(box)}/filter`, { user_ids: userIds }, auth(token))),
};
export type DocsApi = typeof docsApi;
