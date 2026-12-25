/**
 * Rooms (contract §19), the parts the bridge, the chat card and the invite dialog share: sealing and opening a room's
 * card, and turning the API's row (member ids, a sealed card) into what an app is given.
 *
 * The card is sealed exactly like an event of the room's own session with the type `cl.room`, so it is signed by a
 * member's device and bound to that room; the server stores the newest one and never reads it. One that does not open
 * (no key yet, a bad signature) is `null`, and the room is still listed.
 */
import { Miniapps } from '@cipherline/shared';
import { t } from '../../i18n';
import { miniappsApi, type RoomRow, type SealedBody, type SealedRow } from '../api';
import type { AppUserId } from '../contract';
import { NOBODY } from '../sync/eventReader';
import { askForAppKey, openRecord, prefetchKeys, sealHere, toAppUserIds, type RecordScope } from './records';

export interface RoomCard { title: string; subtitle?: string; data?: unknown }
/** What an app is told about a room (`RoomInfoSchema`). */
export interface RoomInfo {
    id: string; join: 'open' | 'invite'; owner: AppUserId; max: number; members: number; here: number; faces: AppUserId[];
    mine: boolean; can_manage: boolean; card: RoomCard | null; created_ms: number; active_ms: number;
}

export const ROOM_CARD_TYPE = 'cl.room';

/** Opened cards, by the sealed bytes: a lobby re-listed every few seconds is not opened again. */
const opened = new Map<string, RoomCard>();
const OPENED_MAX = 500;
export function _resetRoomsForTests(): void { opened.clear(); }

/** `scope.sessionId` is the ROOM's session id: a card moved to another room does not open there. */
export async function openRoomCard(scope: RecordScope, sealed: SealedRow | null): Promise<RoomCard | null> {
    if (!sealed || typeof sealed !== 'object') return null;
    const key = `${scope.installId}/${scope.sessionId}/${sealed.client_event_id}/${sealed.sig}`;
    const hit = opened.get(key);
    if (hit) return hit;
    try {
        const author = (await toAppUserIds(scope.token, scope.installId, [sealed.author_user_id])).get(sealed.author_user_id) ?? null;
        const rec = { seq: 0, author, sealed };
        let o = await openRecord(scope, rec);
        if (!o.ok && o.reason === 'no_key') { await askForAppKey(scope.channelId); o = await openRecord(scope, rec); }
        if (!o.ok || o.type !== ROOM_CARD_TYPE || Miniapps.validate(Miniapps.RoomCardSchema, o.body).length) return null;
        const card = o.body as RoomCard;
        if (opened.size >= OPENED_MAX) opened.delete(opened.keys().next().value!);
        opened.set(key, card);
        return card;
    } catch { return null; }
}

export const sealRoomCard = (scope: RecordScope, card: RoomCard, clientEventId: string): Promise<SealedBody> =>
    sealHere(scope, 'event', ROOM_CARD_TYPE, card, clientEventId);

const ms = (iso: string): number => { const n = Date.parse(iso); return Number.isFinite(n) && n > 0 ? n : 0; };

/** Rows → `RoomInfo`, in order. `scope.sessionId` is not used: each card opens in its own room's. */
export async function toRoomInfos(scope: RecordScope, rows: RoomRow[], self: AppUserId): Promise<RoomInfo[]> {
    const ids = rows.flatMap(r => [r.owner ?? r.created_by, ...r.faces]);
    const map = await toAppUserIds(scope.token, scope.installId, ids);
    await prefetchKeys(scope.token, rows.flatMap(r => (r.card ? [r.card.author_user_id] : [])));
    return Promise.all(rows.map(async (r): Promise<RoomInfo> => ({
        id: r.session_id,
        join: r.join,
        owner: r.me === 'owner' ? self : map.get(r.owner ?? r.created_by) ?? (NOBODY as AppUserId),
        max: r.max_members,
        members: r.members,
        here: r.here,
        faces: r.faces.map(f => map.get(f)).filter((x): x is AppUserId => !!x).slice(0, Miniapps.MiniappLimits.ROOM_FACES),
        mine: r.me !== 'none',
        can_manage: r.can_manage,
        card: await openRoomCard({ ...scope, sessionId: r.session_id }, r.card),
        created_ms: ms(r.created_at),
        active_ms: ms(r.active_at),
    })));
}
export const toRoomInfo = async (scope: RecordScope, row: RoomRow, self: AppUserId): Promise<RoomInfo> => (await toRoomInfos(scope, [row], self))[0];

/** Every member of a room (member ids), a page of 200 at a time, at most `ROOM_MEMBERS_MAX` of them. */
export async function allRoomMembers(token: string, sessionId: string): Promise<string[]> {
    const out: string[] = [];
    let before: string | undefined;
    do {
        const r = await miniappsApi.roomMembers(token, sessionId, before);
        out.push(...r.user_ids);
        before = r.next ?? undefined;
    } while (before && out.length < Miniapps.MiniappLimits.ROOM_MEMBERS_MAX);
    return out;
}

/** A room's title as a link and a card can carry it: one line of plain text, 1-80 characters. */
export function inviteTitle(title: string | null | undefined, fallback: string): string {
    const clean = (v: string) => Array.from(v.replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').trim()).slice(0, Miniapps.MiniappLimits.APP_LINK_TITLE_MAX).join('').trim();
    return clean(title ?? '') || clean(fallback) || t('App');
}
