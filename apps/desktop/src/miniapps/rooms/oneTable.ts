/**
 * One open table per person, across the game apps (owner 2026-12-24: "never more than one open table per person", "no
 * new game without leaving the current one; a little warning"). Each game app asks this about its own tables (the game
 * kit's `clear`); only the host can see the OTHER apps' tables, so it asks about those, before the server is asked to
 * open or join one. Client rule only: the server's limits are unchanged, and a second table harms nobody else.
 *
 * Which tables count is the kit's own rule: one I opened, or one I sit at. A game played over days, one that is over,
 * and one I only watch do not stop another. One per person means on every server (owner, the same day): the server is
 * asked once for my open rooms everywhere (`GET me/rooms`), so a table taken on another device counts too. An API that
 * does not have the route yet is asked app by app about this server only. No answer within ANSWER_MS never stops play.
 */
import { MiniappError } from '../contract';
import { miniappsApi, type InstallMe, type MyRoom, type RoomRow } from '../api';
import { miniappsHost } from '../host';
import { mentionsLinks } from '../mentions/host';
import { loadInstall } from '../runtime/installData';
import { openRoomCard, toRoomInfos } from '../runtime/rooms';
import { prefetchKeys, type RecordScope } from '../runtime/records';
import { openMiniapp } from '../cards/openMiniapp';
import { t } from '../../i18n';

/** Apps whose rooms are a table of a game. */
export const GAME_APPS: ReadonlySet<string> = new Set(['cl.boardnight', 'cl.partynight', 'cl.wordnight']);

/** What a game app says of a room in its card: who sits (`s`), a round is on (`r`), over (`x`), over days (`d`), only watching (`w`). */
export interface TableData { s?: unknown; r?: unknown; x?: unknown; d?: unknown; w?: unknown }
const dataOf = (v: unknown): TableData => (v && typeof v === 'object' ? v as TableData : {});

/** Does walking into (or opening) a table with this card ask about my other tables at all? */
export function asksBefore(how: 'create' | 'join', card: unknown): boolean {
    const d = dataOf(card);
    return how === 'create' || (d.x !== 1 && d.d !== 1 && d.w !== 1);
}

/** Is this table of mine one that stops me starting another? */
export function holds(mine: { owner: boolean; member: string; card: unknown }): { playing: boolean; others: boolean } | null {
    const d = dataOf(mine.card);
    const seats = Array.isArray(d.s) ? d.s : [];
    const seated = seats.includes(mine.member);
    if (d.x === 1 || d.d === 1 || !(mine.owner || seated)) return null;
    return { playing: seated && d.r === 1, others: seats.some(x => x !== mine.member) };
}

export interface HeldTable {
    installId: string; appId: string; appName: string; room: string; title: string;
    owner: boolean; playing: boolean; others: boolean; canEnd: boolean;
    serverId: string;
    /** Named in the question when it is another server than the one being played in. */
    serverName: string | null;
}
export interface OneTableAsk { held: HeldTable; how: 'create' | 'join'; answer: (a: 'leave' | 'back' | 'cancel') => void }

let current: OneTableAsk | null = null;
const listeners = new Set<() => void>();
const set = (v: OneTableAsk | null) => { current = v; for (const l of listeners) l(); };
export const subscribeOneTable = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const currentOneTable = (): OneTableAsk | null => current;

/** How long the answers may take altogether. What has not answered by then does not count. */
export const ANSWER_MS = 2_500;
/** A second press right after the first asks nothing again. Short: a table closed on another device is gone at once. */
export const CACHE_MS = 2_000;

interface App { installId: string; appId: string; name: string; serverId: string; serverName: string | null }

let asked: { token: string; at: number; rooms: Promise<MyRoom[] | null> } | null = null;
export const _resetOneTableForTests = (): void => { asked = null; };
/** My open rooms everywhere; null = this API cannot say (older, or it failed). */
function myRooms(token: string): Promise<MyRoom[] | null> {
    if (asked && asked.token === token && Date.now() - asked.at < CACHE_MS) return asked.rooms;
    const rooms = miniappsApi.myRooms(token, ANSWER_MS).then(r => (Array.isArray(r?.rooms) ? r.rooms : null), () => null);
    asked = { token, at: Date.now(), rooms };
    void rooms.then(r => { if (!r && asked?.rooms === rooms) asked = null; });
    return rooms;
}

const scopeOf = (token: string, installId: string, channelId: string): RecordScope | null => {
    const host = miniappsHost();
    return host ? { token, host, installId, channelId, sessionId: installId } as RecordScope : null;
};

/** One of the rooms the server named, if it is a table that stops me. The card stays sealed to the server, not to me. */
async function heldMine(token: string, app: App, r: MyRoom): Promise<HeldTable | null> {
    const scope = scopeOf(token, r.install_id, r.channel_id);
    const card = scope ? await openRoomCard({ ...scope, sessionId: r.session_id }, r.card) : null;
    const h = holds({ owner: r.me === 'owner', member: r.app_user_id, card: card?.data });
    // A card this device cannot open says nothing about seats: the member count then says whether anybody else is there.
    return h ? { installId: r.install_id, appId: r.app_id, appName: app.name, serverId: app.serverId, serverName: app.serverName, room: r.session_id, title: card?.title || t('A table'), owner: r.me === 'owner', canEnd: r.can_manage, playing: h.playing, others: card ? h.others : r.members > 1 } : null;
}

/** Of these rows of one app, the ones that stop me starting another table. */
async function heldAmong(token: string, app: App, me: InstallMe, rows: RoomRow[]): Promise<HeldTable[]> {
    if (!rows.length) return [];
    // Without this build's host the card stays sealed: then only a table I opened is known to be mine.
    const scope = scopeOf(token, app.installId, me.channel_id);
    const rooms = scope ? await toRoomInfos(scope, rows, me.app_user_id) : [];
    return rows.flatMap((row, i): HeldTable[] => {
        const card = rooms[i]?.card as { title?: string; data?: unknown } | null | undefined;
        const h = holds({ owner: row.me === 'owner', member: me.app_user_id, card: card?.data });
        return h ? [{ installId: app.installId, appId: app.appId, appName: app.name, serverId: app.serverId, serverName: app.serverName, room: row.session_id, title: card?.title || t('A table'), owner: row.me === 'owner', canEnd: row.can_manage, ...h }] : [];
    });
}

async function heldElsewhere(token: string, serverId: string, installId: string): Promise<HeldTable | null> {
    const links = mentionsLinks();
    const servers = links?.servers?.() ?? [];
    const nameOf = (id: string) => (id === serverId ? null : servers.find(x => x.serverId === id)?.name ?? null);
    const found: HeldTable[] = [];
    const look = async () => {
        const mine = await myRooms(token);
        if (mine) {
            const games = mine.filter(r => r.install_id !== installId && GAME_APPS.has(r.app_id));
            await prefetchKeys(token, games.flatMap(r => (r.card ? [r.card.author_user_id] : []))).catch(() => undefined);
            await Promise.all(games.map(async r => {
                try {
                    const h = await heldMine(token, {
                        installId: r.install_id, appId: r.app_id, name: links?.findApp?.(r.install_id)?.name ?? appName(r.app_id), serverId: r.server_id, serverName: nameOf(r.server_id),
                    }, r);
                    if (h) found.push(h);
                } catch { /* a room that cannot be read does not stop anybody playing */ }
            }));
            return;
        }
        // An API without the route: the game apps of this server, each asked for my rooms.
        await Promise.all((links?.apps?.(serverId) ?? []).filter(a => a.installId !== installId && GAME_APPS.has(a.appId)).map(async a => {
            try {
                const [{ me }, list] = await Promise.all([loadInstall(token, a.installId), miniappsApi.rooms(token, a.installId, { mine: true, limit: 50 })]);
                found.push(...await heldAmong(token, { ...a, serverId, serverName: null }, me, list.rooms));
            } catch { /* an app that cannot be read does not stop anybody playing */ }
        }));
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([look(), new Promise<void>(done => { timer = setTimeout(done, ANSWER_MS); })]);
    clearTimeout(timer);
    // The one I am playing first, then one of mine, then this server's.
    return [...found].sort((a, b) => Number(b.playing) - Number(a.playing) || Number(b.owner) - Number(a.owner) || Number(!!a.serverName) - Number(!!b.serverName))[0] ?? null;
}

const appName = (appId: string): string => (appId === 'cl.partynight' ? t('Party Box') : appId === 'cl.wordnight' ? t('Word Noodle') : t('Table Flip'));

/**
 * May this member open or join a table of `installId`? Asks about each table they hold in another game, on any server.
 * False = they stay where they are (cancelled, or gone back to their game, which this opens).
 */
export async function mayTakeTable(a: { token: string; serverId: string; installId: string; how: 'create' | 'join' }): Promise<boolean> {
    if (current) return false;
    for (let i = 0; i < 10; i++) {
        const held = await heldElsewhere(a.token, a.serverId, a.installId);
        if (!held) return true;
        const empty = !held.others && !held.playing;
        // Walking in elsewhere while mine waits for nobody: it closes, nothing to ask (the kit does the same).
        const answer = empty && a.how === 'join' && held.owner && held.canEnd ? 'leave' as const
            : await new Promise<'leave' | 'back' | 'cancel'>(done => {
                if (current) return done('cancel');
                set({ held, how: a.how, answer: v => { set(null); done(v); } });
            });
        if (answer === 'back') { openMiniapp(held.serverId, held.installId, null, held.room); return false; }
        if (answer === 'cancel') return false;
        try { await (empty && held.canEnd ? miniappsApi.endRoom(a.token, held.room) : miniappsApi.leaveRoom(a.token, held.room)); }
        catch { throw new MiniappError('MINIAPP_OFFLINE', 'could not leave the other table'); }
        asked = null;
    }
    return false;
}

/** Signing out or closing: nothing stays asked. */
export const dropOneTableAsk = (): void => current?.answer('cancel');
