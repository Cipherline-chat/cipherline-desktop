/**
 * The live card for a room in chat (contract §19.4): the server's icon with the app on it, the room's own title and
 * subtitle, which app and server, who is in it, and one button (Join or Open), or why there is none. It reads the room
 * only while it is on screen.
 *
 * Every state keeps the same four rows, so nothing around it moves when the room arrives.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Lock } from 'lucide-react';
import { Miniapps } from '@cipherline/shared';
import { EncryptedAvatar } from '../../components/EncryptedAvatar';
import { miniappsHost } from '../host';
import { ViaLine } from './ViaLine';
import { ClButton } from '../../components/cl';
import { InviteCard } from '../../components/invite/InviteCard';
import { AppInviteIcon, knownServer } from '../../components/invite/AppInviteIcon';
import { useInviteMotion } from '../../components/invite/useInviteMotion';
import { InvitePicture, SHOWS_VIDEO, videoIdOf } from '../../components/invite/InvitePicture';
import { GameArt } from './GameArt';
import { GAME_APPS } from '../rooms/oneTable';
import { EmojiText } from '../emoji/EmojiText';
import { useNearViewport } from '../../hooks/useNearViewport';
import { miniappsSessionToken } from './sendCard';
import { useTooSoon } from './cardPress';
import { faceAvatar, joinAndOpenRoom, refreshRoom, roomLine, roomView, roomWhyText, subscribeRoom, ROOM_REFRESH_MS, type RoomRef, type RoomWhy } from './roomStore';
import { t } from '../../i18n';
import { installRunsHere, OnlyForPhones } from '../platforms';
import '../ui/miniapps.css';

/** A game room's card names its picture in `data.g` (an app wrote it: only a known name counts). */
const artOf = (data: unknown): Miniapps.CardArt => {
    const g = data && typeof data === 'object' ? (data as { g?: unknown }).g : null;
    return Miniapps.CARD_ARTS.find(a => a === g) ?? 'table';
};

export interface RoomInviteCardProps {
    installId: string;
    appId: string;
    appName: string;
    invite: Miniapps.RoomInvite;
    /** The server the app is in. */
    serverId: string | null;
    serverName?: string | null;
    /** What the message itself says, shown until the room's own card is read. */
    title: string;
    body?: string;
}

/** The room's card says its game is over (a game app writes `data.x`): a press then shows how it ended. */
export const gameOver = (appId: string, data: unknown): boolean =>
    GAME_APPS.has(appId) && !!data && typeof data === 'object' && (data as { x?: unknown }).x === 1;

const FACES_SHOWN = 4;
/** Past this many free places "room for everybody" needs no number. */
const SPOTS_SAID = 20;

export const RoomInviteCard: React.FC<RoomInviteCardProps> = (p) => {
    const token = miniappsSessionToken();
    const { room, code } = p.invite;
    const ref = useMemo<RoomRef>(() => ({ token: token ?? '', installId: p.installId, serverId: p.serverId, room, code }), [token, p.installId, p.serverId, room, code]);
    const view = useSyncExternalStore(
        useCallback((l: () => void) => subscribeRoom(ref, l), [ref]),
        () => roomView(ref),
        () => roomView(ref),
    );
    const [busy, setBusy] = useState(false);
    const [why, setWhy] = useState<RoomWhy | null>(null);
    const el = useRef<HTMLDivElement>(null);
    const motion = useInviteMotion(el);
    const near = useNearViewport(el);

    useEffect(() => {
        if (!ref.token || !el.current) return;
        let timer: ReturnType<typeof setInterval> | null = null;
        const see = (visible: boolean) => {
            if (!visible) { if (timer) clearInterval(timer); timer = null; return; }
            void refreshRoom(ref);
            timer ??= setInterval(() => { if (!document.hidden) void refreshRoom(ref, ROOM_REFRESH_MS - 500); }, ROOM_REFRESH_MS);
        };
        if (typeof IntersectionObserver === 'undefined') { see(true); return () => see(false); }
        const io = new IntersectionObserver(entries => see(entries.some(x => x.isIntersecting)), { rootMargin: '300px 0px' }); // ready before it is scrolled to
        io.observe(el.current);
        return () => { io.disconnect(); see(false); };
    }, [ref]);

    const { row, status } = view;
    const mine = !!row && row.me !== 'none';
    const full = !!row && !mine && row.members >= row.max_members;
    const state: RoomWhy | null = status === 'ended' || status === 'stale' || status === 'noaccess' || status === 'off' || status === 'withdrawn' ? status : view.removed && !mine ? 'removed' : full ? 'full' : null;
    const title = view.card?.title || p.title;
    const over = gameOver(p.appId, view.card?.data);
    const titleSeen = Miniapps.plainEmojiText(title);
    // A room that is gone keeps its name only: "1 player waiting" over "This room has closed." reads as a contradiction.
    const subtitle = roomLine(view, p.body ?? '', !!ref.token && !!miniappsHost());
    const loading = status === 'loading' && !!ref.token;
    // What a press was refused for ("This room is full.") is not kept once the room says something else.
    useEffect(() => { setWhy((w) => (w === 'failed' ? w : null)); }, [row?.members, row?.max_members, row?.me, row?.join]);

    const tooSoon = useTooSoon();
    const press = async () => {
        if (busy || tooSoon()) return;
        setBusy(true);
        setWhy(null);
        setWhy(await joinAndOpenRoom(ref));
        setBusy(false);
    };

    const serverName = knownServer(p.serverId)?.name ?? p.serverName;
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    const gone = !!state && !row;
    const spots = row ? row.max_members - row.members : 0;
    const here = installRunsHere(p.installId);
    const who = !row ? '' : [
        row.here ? t('{here} here now', { here: row.here }) : row.members > 1 ? t('Empty right now · {joined} joined earlier', { joined: row.members }) : t('Empty right now'),
        !mine && spots > 0 && spots <= SPOTS_SAID ? t('{spots, plural, one {# spot left} other {# spots left}}', { spots }) : '',
    ].filter(Boolean).join(' · ');
    // What the room says of itself; when it says nothing, who may come in.
    const sub = subtitle || (row ? (row.join === 'invite' ? t('Only with an invite') : t('Anyone here can join')) : '');
    const notice = state ? roomWhyText(state) : why ? roomWhyText(why) : null;
    const next = state === 'stale' ? t('Ask for a new invite.') : state === 'removed' ? t('Ask whoever runs the room if this was a mistake.') : null;

    return (
        <InviteCard
            ref={el} className="inv-room mapp-room" data-app={p.appId} data-room-state={state ?? status} aria-busy={loading || undefined} dead={gone}
            icon={<AppInviteIcon serverId={p.serverId} appId={p.appId} appName={p.appName} animate={motion.animate} still={motion.still} />}
            title={<EmojiText text={title} serverId={p.serverId} />} titleText={Miniapps.plainEmojiText(title)}
            // A game room wears its game's picture; the strip is there from the start, so nothing moves.
            banner={GAME_APPS.has(p.appId) && !gone ? <GameArt art={artOf(view.card?.data)} /> : undefined}
            // A party that is over shows no picture; the box stays, so nothing moves.
            picture={SHOWS_VIDEO.has(p.appId) ? (
                <InvitePicture
                    serverId={p.serverId}
                    videoId={state === 'ended' || state === 'stale' || state === 'removed' ? null : videoIdOf(view.card?.data)}
                    near={near} known={!state && !!view.card}
                />
            ) : undefined}
            // A room that is closed, replaced or full has nothing to press.
            action={state || !here ? undefined : (
                <ClButton
                    size="sm" variant={mine ? 'ghost' : undefined} className="inv-btn" onClick={() => void press()} disabled={busy || !ref.token} loading={busy}
                    ariaLabel={why ? t('Try again: {title}', { title: titleSeen }) : over ? t('See the result: {title}', { title: titleSeen }) : mine ? t('Open {title}', { title: titleSeen }) : t('Join {title}', { title: titleSeen })}
                >
                    {busy ? (mine || over ? t('Opening…') : t('Joining…')) : why ? t('Try again') : over ? t('See the result') : mine ? t('Open') : t('Join')}
                </ClButton>
            )}
        >
            <ViaLine app={p.appName} serverName={serverName}>
                {row?.join === 'invite' && subtitle ? <span className="inv-meta"><Lock size={11} aria-hidden="true" /> {t('Only with an invite')}</span> : null}
            </ViaLine>
            {notice
                ? <div className={`inv-status${why && !state ? ' inv-status--err' : ''}`} role="status">{notice}</div>
                : <div className="inv-sub" title={Miniapps.plainEmojiText(sub)} dir="auto"><EmojiText text={sub} serverId={p.serverId} /></div>}
            {!here && !state && <OnlyForPhones />}
            {gone ? (next && <div className="inv-sub">{next}</div>) : (
                <div className="inv-people">
                    {loading && <span className="inv-skel inv-skel--line" data-testid="mapp-room-skeleton" aria-hidden="true" />}
                    {row && (
                        <>
                            {/* No empty box before the line: it would push the words to the right of the ones above. */}
                            {row.here > 0 && row.faces.length > 0 && (
                                <span className="inv-faces" aria-hidden="true">
                                    {row.faces.slice(0, Math.min(FACES_SHOWN, row.here)).map(uid => (
                                        <span key={uid} className="inv-face">
                                            <EncryptedAvatar
                                                attachmentId={faceAvatar(p.serverId, p.installId, uid)} token={token} userId={uid}
                                                // The server's own rule: its members see each other's pictures (§20.3).
                                                bypassFriendGate disableClickProfile className="w-full h-full object-cover" fallbackSize={11}
                                            />
                                        </span>
                                    ))}
                                </span>
                            )}
                            <span>{who}</span>
                        </>
                    )}
                    {status === 'unavailable' && <span>{offline ? t('You’re offline.') : t('Could not load who is here.')}</span>}
                </div>
            )}
        </InviteCard>
    );
};
