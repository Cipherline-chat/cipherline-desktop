/**
 * §38 the words and the join of a status. They are sealed with the app channel's key (the app records' sealing, kind `notice`, type
 * `status.join`), so the server carries bytes it cannot read and only a member who can use the app can open them. Somebody
 * else sees only "In <app>".
 */
import { Miniapps } from '@cipherline/shared';
import { miniappsApi } from '../../api';
import { abilitiesOff, isAbilityOff } from '../off';
import { miniappsHost } from '../../host';
import { loadInstall } from '../../runtime/installData';
import { openRecord, sealHere, type RecordScope } from '../../runtime/records';
import { joinAndOpenRoom } from '../../cards/roomStore';
import { mentionsLinks } from '../../mentions/host';
import { statusLinks } from './links';
import { lineProblem } from './text';

export type JoinTarget = { room: string; code: string } | { link: string };

const JOIN_TYPE = 'status.join';
/** The longest sealed join the API takes (ws.dto GameDetailDto.join). */
export const JOIN_BLOB_MAX = 4000;

const b64url = (s: string): string => btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = (s: string): string => atob(s.replace(/-/g, '+').replace(/_/g, '/'));

/** What people who can use the app read: the lines, and where Join goes. */
export interface StatusBody { text: string; detail?: string; since?: number; party?: { size: number; max: number }; join?: JoinTarget }

export async function sealStatus(scope: RecordScope, body: StatusBody, id: string): Promise<string | null> {
    const s = await sealHere(scope, 'notice', JOIN_TYPE, body, id);
    // Only ids of rows and keys in here: the channel, the install, the sending device.
    const blob = b64url(JSON.stringify([1, scope.channelId, s.epoch, scope.installId, s.author_device_id, s.client_event_id, s.nonce, s.ct, s.sig]));
    if (blob.length <= JOIN_BLOB_MAX) return blob;
    // A very long link does not fit: the words still go.
    if (!body.join) return null;
    const { join: _left, ...words } = body;
    void _left;
    return sealStatus(scope, words, id);
}

export interface OpenedStatus {
    installId: string; serverId: string;
    text: string; detail: string | null; since: number | null; partySize: number | null; partyMax: number | null;
    target: JoinTarget | null;
}
export interface OpenedJoin { installId: string; serverId: string; target: JoinTarget }

interface Parts { channel: string; epoch: number; install: string; device: string; id: string; nonce: string; ct: string; sig: string }

export function parseJoinBlob(blob: string): Parts | null {
    if (!blob || blob.length > JOIN_BLOB_MAX) return null;
    try {
        const a: unknown = JSON.parse(unb64url(blob));
        if (!Array.isArray(a) || a.length !== 9 || a[0] !== 1 || typeof a[2] !== 'number') return null;
        if (![1, 3, 4, 5, 6, 7, 8].every((i) => typeof a[i] === 'string' && (a[i] as string).length < 3500)) return null;
        return { channel: a[1], epoch: a[2], install: a[3], device: a[4], id: a[5], nonce: a[6], ct: a[7], sig: a[8] };
    } catch { return null; }
}

const isTarget = (v: unknown): v is JoinTarget => {
    if (!v || typeof v !== 'object') return false;
    const o = v as Record<string, unknown>;
    if (typeof o.link === 'string') return Miniapps.LINK_URL_RE.test(o.link) && o.link.length <= Miniapps.LinksLimits.LINK_URL_MAX;
    return typeof o.room === 'string' && typeof o.code === 'string' && Miniapps.parseRoomInvite({ $room: o.room, c: o.code }) !== null;
};

const line = (v: unknown): string | null => (typeof v === 'string' && !lineProblem(v) ? v.trim() : null);
const whole = (v: unknown, max: number): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= max ? v : null);

/**
 * `userId`'s status, when this member can use the app. `appId`: what the server says it is from; the install must be that
 * app. Anything that does not fit, or cannot be opened here, reads as nothing: "In <app>".
 */
export async function openStatus(token: string, userId: string, appId: string, blob: string): Promise<OpenedStatus | null> {
    const p = parseJoinBlob(blob);
    const host = miniappsHost();
    if (!p || !host) return null;
    try {
        const serverId = mentionsLinks()?.findApp?.(p.install)?.serverId;
        if (!serverId) return null;
        const { me } = await loadInstall(token, p.install);
        if (me.app_id !== appId || me.channel_id !== p.channel) return null;
        // Join does what the status and links abilities do, so the same switches hold for the person reading.
        const off = [...abilitiesOff(), ...Miniapps.parseAbilitiesOff(me.abilities_off)];
        if (off.includes('status')) return null;
        const barred = [...off, ...Miniapps.parseAbilitiesOff(me.abilities_blocked)];
        const out = await openRecord(
            { token, host, installId: p.install, channelId: p.channel, sessionId: p.install },
            { seq: 0, author: null, sealed: { ct: p.ct, nonce: p.nonce, sig: p.sig, epoch: p.epoch, author_user_id: userId, author_device_id: p.device, client_event_id: p.id } as never },
            'notice',
        );
        if (!out.ok || out.type !== JOIN_TYPE || !out.body || typeof out.body !== 'object') return null;
        const body = out.body as Record<string, unknown>;
        // Written by somebody else's program: held to the same rules as what an app may set here.
        const text = line(body.text);
        if (text === null) return null;
        const party = body.party as { size?: unknown; max?: unknown } | undefined;
        const max = whole(party?.max, Miniapps.StatusLimits.STATUS_PARTY_MAX), size = max === null ? null : whole(party?.size, max);
        let target = isTarget(body.join) ? body.join : null;
        if (target && 'link' in target && (barred.includes('links') || !statusLinks()?.accepts(target.link))) target = null;
        if (barred.includes('status')) target = null;
        return {
            installId: p.install, serverId, text, detail: line(body.detail),
            since: typeof body.since === 'number' && Math.abs(body.since - Date.now()) < 30 * 86_400_000 ? body.since : null,
            partySize: size, partyMax: size === null ? null : max, target,
        };
    } catch { return null; }
}

/** The join of that status; null when there is none, or it cannot be opened here. */
export async function openJoin(token: string, userId: string, appId: string, blob: string): Promise<OpenedJoin | null> {
    const s = await openStatus(token, userId, appId, blob);
    return s?.target ? { installId: s.installId, serverId: s.serverId, target: s.target } : null;
}

/** The member pressed Join. A room opens the app there; a link goes to the link window. False = it did not open. */
export async function pressJoin(token: string, j: OpenedJoin, from: { appId: string; app: string }): Promise<boolean> {
    // A switch thrown after the button was drawn.
    if (isAbilityOff('status') || ('link' in j.target && isAbilityOff('links'))) return false;
    if ('link' in j.target) {
        // the member may say Cancel: that is an answer, not a failure
        await statusLinks().open(j.target.link, { installId: j.installId, ...from });
        return true;
    }
    return (await joinAndOpenRoom({ token, installId: j.installId, serverId: j.serverId, room: j.target.room, code: j.target.code })) === null;
}

/** For a `join: {room}` from the app: the room's code, which only somebody in the room is told. */
export async function roomTarget(token: string, installId: string, room: string): Promise<JoinTarget | null> {
    const row = await miniappsApi.room(token, room);
    return row.install_id === installId && 'code' in row && typeof row.code === 'string' ? { room, code: row.code } : null;
}
