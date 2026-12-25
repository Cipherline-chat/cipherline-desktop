/**
 * `members.get` and `members.list` (contract §6.3, §20.3).
 *
 * Names come from the roster the member list already holds, then from `GET installs/:id/members` (a large server's
 * roster does not hold everybody). Pictures by the same rule as the server's own chat and member list: everybody in the
 * server is shown with theirs, and in their colour while it loads or when they have none. The answer never waits for a
 * picture: what is in memory goes with it, the rest is loaded behind and announced with `members.changed`.
 */
import { userColor } from '../../utils/avatarColor';
import type { AppUserId } from '../contract';
import type { Handler } from '../bridge/router';
import { NOBODY } from '../sync/eventReader';
import { ensureProfiles, memberProfile, toAppUserIds, toUserIds } from './records';
import { loadPicture, peekPicture, pictureFailed, type Picture } from './pictures';

export interface MemberHandlerDeps {
    installId: string;
    token: string;
    memberName: (userId: string) => string | null;
    rosterIds: () => string[];
    memberAvatar?: (userId: string) => string | null;
    friends?: () => ReadonlyArray<{ userId: string; avatarId: string | null }>;
    /** Pictures arrived for these ids after they were answered without one. */
    changed: (ids: AppUserId[]) => void;
}

export interface MemberRuntime { handlers: Record<string, Handler> }

const clip = (s: string) => s.slice(0, 64);

export function createMemberHandlers(d: MemberHandlerDeps): MemberRuntime {
    const nameOf = (userId: string) => d.memberName(userId) ?? memberProfile(d.installId, userId)?.name ?? '';
    /** Names (and avatar ids) of people the roster does not hold. A server that will not answer leaves them unnamed. */
    const fillIn = async (userIds: string[]) => {
        const unknown = userIds.filter(u => d.memberName(u) === null);
        if (unknown.length) await ensureProfiles(d.token, d.installId, unknown).catch(() => { /* unnamed this time */ });
    };

    return {
        handlers: {
            'members.get': async p => {
                const ids = (p.ids as AppUserId[]).filter(id => id !== NOBODY);
                if (!ids.length) return [];
                // The same map the events' authors went through, so a name is always that of the member who signed the event.
                const map = await toUserIds(d.token, d.installId, ids);
                await fillIn([...map.values()]);
                const friends = new Map((d.friends?.() ?? []).map(f => [f.userId, f.avatarId]));
                const waiting = new Map<string, AppUserId[]>();
                const out = [...map].map(([id, uid]) => {
                    let picture: Picture | null = null;
                    const att = d.memberAvatar?.(uid) ?? friends.get(uid) ?? memberProfile(d.installId, uid)?.avatar_url ?? null;
                    if (att) {
                        picture = peekPicture(att);
                        if (!picture && !pictureFailed(att)) waiting.set(att, [...(waiting.get(att) ?? []), id]);
                    }
                    return { id, name: clip(nameOf(uid)), ...(picture ? { avatar: { mime: picture.mime, bytes: picture.bytes } } : {}), ...(p.look === true ? { color: userColor(uid) } : {}) };
                });
                if (waiting.size) {
                    void Promise.all([...waiting].map(async ([att, who]) => (await loadPicture(att, d.token) ? who : []))).then(got => {
                        const late = got.flat();
                        if (late.length) d.changed(late.slice(0, 200));
                    });
                }
                return out;
            },
            'members.list': async () => {
                // The roster we already hold, mapped by the API, which keeps only people who can view the app channel.
                const ids = d.rosterIds().slice(0, 1000);
                const map = await toAppUserIds(d.token, d.installId, ids);
                return [...map.entries()].slice(0, 500).map(([uid, id]) => ({ id, name: clip(nameOf(uid)) }));
            },
        },
    };
}
