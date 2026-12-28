/**
 * `rooms.*` for one open app view (contract §19.3), and what follows from being in a room: `ctx.room`, `room.changed`,
 * and the way back to the lobby when the room closes or the member is no longer in it.
 *
 * A frame lives in one session for its whole life, so everything that goes somewhere else (create, join, leave, end,
 * lobby) asks the host to open that session: the frame is torn down and starts again there. That is deferred one turn,
 * so the answer to the request is not lost with the port.
 */
import { asksBefore, GAME_APPS, mayTakeTable } from '../rooms/oneTable';
import { Miniapps } from '@cipherline/shared';
import { t } from '../../i18n';
import { MiniappsApiError, roomOver, type InstallMe, type miniappsApi as MiniappsApi, type RoomRow } from '../api';
import { MiniappError, type AppUserId, type HostEventName, type MiniappManifest, type SessionInfo } from '../contract';
import type { Handler } from '../bridge/router';
import { miniappsStore } from '../store';
import { NOBODY } from '../sync/eventReader';
import { toAppUserIds, toUserIds, type RecordScope } from './records';
import { setRoomLive } from './presence';
import { allRoomMembers, openRoomCard, sealRoomCard, toRoomInfo, toRoomInfos, inviteTitle, type RoomCard, type RoomInfo } from './rooms';
import { buildCardContent } from '../cards/cardModel';
import type { CardDialog } from '../cards/postDialogState';
import type { RoomPush } from './wsBus';

/** `SessionInfo.players` holds at most this many; a room's full list is `rooms.members`. */
const PLAYERS_MAX = 64;

/** `hidden`: this member never got into it and the server will not say what it is. */
export type RoomLeft = 'ended' | 'gone' | 'hidden' | 'full' | 'closed';

/** `name`: the room's own title, when this frame has read it. "That room" alone reads as whatever the member has in mind. */
export const roomLeftText = (why: RoomLeft, name?: string): string => ({
    ended: name ? t('“{room}” has closed. You are back in the lobby.', { room: name }) : t('That room has closed. You are back in the lobby.'),
    gone: name ? t('You are no longer in “{room}”. You are back in the lobby.', { room: name }) : t('You are no longer in that room. You are back in the lobby.'),
    hidden: t('You can\'t open that room. Ask for a new invite.'),
    full: t('That room is full.'),
    closed: t('That room only takes people with its invite link.'),
}[why]);

export interface RoomHandlerDeps {
    view: { installId: string; channelId: string; serverId: string; sessionId: string };
    manifest: MiniappManifest;
    me: InstallMe;
    token: string;
    api: typeof MiniappsApi;
    scope: () => RecordScope;
    newId: () => string;
    toast: (text: string) => void;
    /** Opens a session of this app in a new frame; `payload` is its one `open` event. */
    openSession: (sessionId: string, payload?: string | null) => void;
    openCardDialog: (d: CardDialog) => Promise<void>;
    owner: object;
    /** True on the app's own tab in App Settings, which never switches sessions (contract §5.5). */
    settingsSurface: boolean;
    /** Tests run the move at once. */
    defer?: (fn: () => void) => void;
}

export interface RoomRuntime {
    handlers: Record<string, Handler>;
    /** At `app.ready` in a session that is not the shared one and not a private game: the room, or a way back. */
    resolve: () => Promise<{ session: SessionInfo; room: RoomInfo }>;
    /** The room as this frame last saw it (`ctx.room`); null in the lobby. */
    current: () => RoomInfo | null;
    onPush: (p: RoomPush) => Promise<Array<[HostEventName, unknown]>>;
    onRoomsPush: () => Array<[HostEventName, unknown]>;
    /** After a reconnect: a push may have been missed. */
    recheck: () => Promise<Array<[HostEventName, unknown]>>;
}

export function createRoomHandlers(d: RoomHandlerDeps): RoomRuntime {
    const self = d.me.app_user_id;
    const inLobby = d.view.sessionId === d.view.installId;
    const defer = d.defer ?? ((fn: () => void) => { setTimeout(fn, 0); });
    let info: RoomInfo | null = null;
    let members = new Set<string>();
    /** This frame is on its way elsewhere: a push about the room it left says nothing more. */
    let leaving = false;

    /**
     * The app's view was taken to another session from outside this frame (Join on an invite, a card, the header). Whatever this
     * frame still hears or reads about its own room is old news: acting on it pulled the member out of the room they had just
     * entered and told them it had closed.
     */
    const superseded = (): boolean => {
        const v = miniappsStore.get().views[d.view.installId];
        return !!v && v.sessionId !== d.view.sessionId;
    };
    /** One table per person across the games (rooms/oneTable.ts). Refused as cancelled: the member chose to stay. */
    const oneTable = async (how: 'create' | 'join', data: unknown): Promise<void> => {
        if (!GAME_APPS.has(d.me.app_id) || !asksBefore(how, data)) return;
        if (!await mayTakeTable({ token: d.token, serverId: d.view.serverId, installId: d.view.installId, how })) throw new MiniappError('MINIAPP_CANCELLED', 'stayed at the other table');
    };
    /** §19.5. Only to a server that can keep it: an older one refuses a field it does not know. */
    const keep = (v: unknown): { keep?: boolean } => (typeof v === 'boolean' && d.me.rooms_keep === true ? { keep: v } : {});
    const move = (sessionId: string, payload: string | null = null) => {
        if (d.settingsSurface) return;
        if (sessionId !== d.view.sessionId) leaving = true;
        defer(() => d.openSession(sessionId, payload));
    };
    const backToLobby = (why: RoomLeft) => {
        if (leaving || superseded()) return;
        d.toast(roomLeftText(why, info?.card?.title));
        move(d.view.installId);
    };
    const noSettings = () => { if (d.settingsSurface) throw new MiniappError('MINIAPP_NOT_ALLOWED', 'not on the settings page', 'not_here'); };
    const here = (): string => {
        if (inLobby || !info) throw new MiniappError('MINIAPP_NOT_FOUND', 'you are not in a room');
        return d.view.sessionId;
    };
    const openPayload = (open: unknown): string | null => {
        if (open === undefined) return null;
        if (Miniapps.usesHostKey(open)) throw new MiniappError('MINIAPP_BAD_REQUEST', 'keys starting with $ belong to Cipherline');
        return JSON.stringify(open);
    };
    const loadMembers = async () => {
        // Pictures and `session.players` are extras: a list that will not load does not stop the room from opening.
        try { members = new Set(await allRoomMembers(d.token, d.view.sessionId)); } catch { /* keep the last list */ }
    };
    const remember = async (row: RoomRow): Promise<RoomInfo> => {
        const next = await toRoomInfo(d.scope(), row, self);
        // A card this device cannot open right now does not blank the one it already read.
        if (!next.card && info?.card && info.id === next.id) next.card = info.card;
        if (row.session_id === d.view.sessionId) info = next;
        return next;
    };

    /**
     * Rooms belong to one install. A frame can be pointed at any session (a crafted card carries its own ids) and the server only checks
     * the member's rights in the room's own app, so another app's room is caught here: before it is joined, shown or written to.
     */
    const foreign = (r: { install_id: string }) => r.install_id !== d.view.installId;

    /** The room's row as it stands, or why this member is not in it. */
    const read = async (): Promise<RoomRow | RoomLeft> => {
        try {
            const r = await d.api.room(d.token, d.view.sessionId);
            if (foreign(r)) return 'gone';
            if (roomOver(r)) return 'ended';
            return r.me === 'none' ? 'gone' : r;
        } catch (e) {
            if (e instanceof MiniappsApiError && (e.status === 404 || e.status === 403)) return 'gone';
            if (e instanceof MiniappsApiError && e.status === 410) return 'ended';
            throw e;
        }
    };

    const resolve: RoomRuntime['resolve'] = async () => {
        let r: RoomRow | RoomLeft;
        const first = await d.api.room(d.token, d.view.sessionId).catch((e: unknown) => {
            if (e instanceof MiniappsApiError && (e.status === 404 || e.status === 403 || e.status === 410)) return null;
            throw e;
        });
        if (!first || foreign(first)) r = 'hidden';
        else if (roomOver(first)) r = 'ended';
        else if (first.me !== 'none') r = first;
        else if (first.join !== 'open') r = 'hidden';
        else {
            // An open room this member was sent to (a card posted from inside it): walking in is what the click asked for.
            r = await d.api.joinRoom(d.token, d.view.sessionId).catch((e: unknown): RoomLeft => {
                const code = e instanceof MiniappsApiError ? e.code : '';
                return code === 'MINIAPP_ROOM_FULL' ? 'full' : code === 'MINIAPP_ROOM_ENDED' ? 'ended' : code === 'MINIAPP_ROOM_CLOSED' ? 'closed' : 'hidden';
            });
        }
        if (typeof r === 'string') {
            backToLobby(r);
            throw new MiniappError(r === 'ended' ? 'MINIAPP_ROOM_ENDED' : 'MINIAPP_NOT_FOUND', 'this room is not open to you');
        }
        const room = await remember(r);
        await loadMembers();
        const ids = [...members].slice(0, PLAYERS_MAX);
        const map = await toAppUserIds(d.token, d.view.installId, ids);
        const players = [self, ...ids.map(u => map.get(u)).filter((x): x is AppUserId => !!x && x !== self)].slice(0, PLAYERS_MAX);
        return { session: { id: d.view.sessionId, mode: 'private', players, spectators: false, created_by: room.owner === NOBODY ? self : room.owner }, room };
    };

    const refresh = async (): Promise<Array<[HostEventName, unknown]>> => {
        if (inLobby || !info || leaving) return [];
        const r = await read();
        if (typeof r === 'string') { backToLobby(r); return []; }
        const before = info.members;
        const room = await remember(r);
        if (room.members !== before) await loadMembers();
        return [['room.changed', { room }]];
    };

    /** A room of this app's that this frame is not in, named from the list. */
    const other = async (id: unknown): Promise<boolean> => {
        if (typeof id !== 'string' || (!inLobby && id === d.view.sessionId)) return false;
        noSettings();
        if (foreign(await d.api.room(d.token, id))) throw new MiniappError('MINIAPP_NOT_FOUND', 'no such room');
        return true;
    };

    const handlers: Record<string, Handler> = {
        'rooms.list': async p => {
            const r = await d.api.rooms(d.token, d.view.installId, {
                ...(typeof p.before === 'string' ? { before: p.before } : {}),
                ...(typeof p.limit === 'number' ? { limit: p.limit } : {}),
                ...(p.mine === true ? { mine: true } : {}),
            });
            return { rooms: await toRoomInfos(d.scope(), r.rooms.slice(0, Miniapps.MiniappLimits.ROOM_LIST_PAGE), self), next: r.next };
        },
        'rooms.create': async p => {
            noSettings();
            if (!d.me.actions.includes(Miniapps.ROOMS_ACTION)) throw new MiniappError('MINIAPP_NOT_ALLOWED', 'you can not open rooms here', 'no_action');
            const open = openPayload(p.open);
            await oneTable('create', (p.card as RoomCard).data);
            const sessionId = d.newId();
            // Sealed for the room's own session, so the id is made here, before the room exists.
            const card = await sealRoomCard({ ...d.scope(), sessionId }, p.card as RoomCard, d.newId());
            const row = await d.api.createRoom(d.token, d.view.installId, { session_id: sessionId, join: p.join as 'open' | 'invite', ...(typeof p.max === 'number' ? { max_members: p.max } : {}), ...keep(p.keep), card });
            const room = await toRoomInfo(d.scope(), row, self);
            move(row.session_id, open);
            return room;
        },
        'rooms.join': async p => {
            noSettings();
            const open = openPayload(p.open);
            // A room this member can not see is refused by the join itself, with the reason.
            const seen = await d.api.room(d.token, p.id as string).catch(() => null);
            if (seen && foreign(seen)) throw new MiniappError('MINIAPP_NOT_FOUND', 'no such room');
            if (seen && !roomOver(seen) && seen.me === 'none') await oneTable('join', (await toRoomInfo(d.scope(), seen, self)).card?.data);
            const row = await d.api.joinRoom(d.token, p.id as string);
            if (foreign(row)) throw new MiniappError('MINIAPP_NOT_FOUND', 'no such room');
            const room = await toRoomInfo(d.scope(), row, self);
            move(row.session_id, open);
            return room;
        },
        'rooms.lobby': async () => { noSettings(); move(d.view.installId); return {}; },
        // §22: only about the room on screen, and only this yes or no leaves the frame.
        'rooms.live': async p => { noSettings(); setRoomLive(d.view.installId, here(), p.on === true); return {}; },
        'rooms.get': async () => {
            here();
            const r = await read();
            if (typeof r === 'string') { backToLobby(r); throw new MiniappError(r === 'ended' ? 'MINIAPP_ROOM_ENDED' : 'MINIAPP_NOT_FOUND', 'this room is not open to you'); }
            return remember(r);
        },
        'rooms.members': async p => {
            const r = await d.api.roomMembers(d.token, here(), typeof p.before === 'string' ? p.before : undefined);
            const map = await toAppUserIds(d.token, d.view.installId, r.user_ids);
            return { ids: r.user_ids.map(u => map.get(u)).filter((x): x is AppUserId => !!x), next: r.next };
        },
        'rooms.update': async p => {
            const sid = here();
            const body = {
                ...(p.card !== undefined ? { card: await sealRoomCard(d.scope(), p.card as RoomCard, d.newId()) } : {}),
                ...(p.join !== undefined ? { join: p.join as 'open' | 'invite' } : {}),
                ...(typeof p.max === 'number' ? { max_members: p.max } : {}),
                ...(p.new_link === true ? { new_code: true as const } : {}),
                ...keep(p.keep),
            };
            if (!Object.keys(body).length) return remember(await d.api.room(d.token, sid) as RoomRow);
            return remember(await d.api.updateRoom(d.token, sid, body));
        },
        'rooms.leave': async p => {
            if (await other(p.id)) { await d.api.leaveRoom(d.token, p.id as string); return {}; }
            const sid = here();
            noSettings();
            leaving = true;
            try { await d.api.leaveRoom(d.token, sid); } catch (e) { leaving = false; throw e; }
            move(d.view.installId);
            return {};
        },
        'rooms.end': async p => {
            if (await other(p.id)) { await d.api.endRoom(d.token, p.id as string); return {}; }
            const sid = here();
            noSettings();
            leaving = true;
            try { await d.api.endRoom(d.token, sid); } catch (e) { leaving = false; throw e; }
            move(d.view.installId);
            return {};
        },
        'rooms.kick': async p => {
            const sid = here();
            const uid = (await toUserIds(d.token, d.view.installId, [p.id as AppUserId])).get(p.id as AppUserId);
            if (!uid) throw new MiniappError('MINIAPP_NOT_FOUND', 'no such member');
            await d.api.kickFromRoom(d.token, sid, uid);
            members.delete(uid);
            return {};
        },
        'rooms.invite': async () => {
            const sid = here();
            noSettings();
            // Closed or removed since: the member is told which, not "you don't have permission".
            const row = await read();
            if (typeof row === 'string') { backToLobby(row); throw new MiniappError(row === 'ended' ? 'MINIAPP_ROOM_ENDED' : 'MINIAPP_NOT_FOUND', 'this room is not open to you'); }
            if (!row.code) throw new MiniappError('MINIAPP_NOT_ALLOWED', 'you are not in this room', 'not_in_room');
            const card = (await openRoomCard(d.scope(), row.card)) ?? info?.card ?? null;
            const title = inviteTitle(card?.title, d.manifest.name);
            const payload = Miniapps.roomInvitePayload({ room: sid, code: row.code });
            const content = buildCardContent({
                clientMsgId: d.newId(), installId: d.view.installId, appId: d.manifest.id,
                title, body: card?.subtitle ?? '', button: { label: t('Join'), payload: JSON.stringify(payload) },
            });
            const { client_msg_id: _id, ...rest } = content;
            void _id;
            let link: string | null = null;
            try { link = Miniapps.buildAppLink(d.view.installId, title, payload); } catch { link = null; }
            // The app is answered once the dialog is open and never learns who was picked.
            await d.openCardDialog({ serverId: d.view.serverId, appChannelId: d.view.channelId, appName: d.manifest.name, card: rest, link, owner: d.owner });
            return {};
        },
    };

    return {
        handlers,
        resolve,
        current: () => info,
        onPush: async (p) => {
            if (p.install_id !== d.view.installId) return [];
            // A room I am in, but not the one on screen: the app's own lists are out of date.
            if (p.session_id !== d.view.sessionId) return [['rooms.changed', inLobby ? {} : { mine: true }]];
            if (p.ended) { if (info) backToLobby('ended'); return []; }
            return refresh();
        },
        onRoomsPush: () => [['rooms.changed', {}]],
        recheck: async () => (inLobby ? [['rooms.changed', {}]] : refresh()),
    };
}
