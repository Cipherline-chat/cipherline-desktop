/**
 * The video of whoever is talking, floating over an app in full screen (docs/plans/call-popout-2026-12-26.md).
 *
 * Mounted in the call's LiveKit room, beside the fullscreen view. It shows itself only while an app fills the window, the
 * call is not on screen some other way, and somebody has video on. One <video> more of a track the call already has.
 */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { EyeOff, Monitor, SquareArrowOutUpRight, User } from 'lucide-react';
import { Track } from 'livekit-client';
import { useLocalParticipant } from '@livekit/components-react';
import { t } from '../../../i18n';
import { useCallContext } from '../../../contexts/CallContext';
import { useCallParticipants } from '../../../hooks/useCallParticipants';
import { ROSTER_ONLY } from '../../../utils/callRosterEvents';
import { callVideoFloats } from '../../../utils/callPlacement';
import { useMiniapps } from '../../../miniapps/store';
import { followPointer } from '../../../miniapps/mini/around';
import { useGlide } from '../../../miniapps/mini/glide';
import { nudge, settle, type MiniPlace } from '../../../miniapps/mini/geometry';
import { VideoTile } from '../VideoTile';
import type { FullscreenOverlay } from '../FullscreenOverlay';
import { callPopout, useCallPopout } from '../popout/popoutController';
import { ViewGuard } from '../popout/ViewGuard';
import { hideTalkingVideo, useTalkingVideoHidden } from './hiddenFloat';
import { NOBODY, nextTalker, withVideo } from './talker';
import { TALK_W, TALK_W_MAX, TALK_W_MIN, measureTalk, readTalkPlace, saveTalkPlace, talkRoom, type TalkLayout } from './talkingPlace';
import './TalkingVideo.css';

const LOOK_MS = 400;

export interface TalkingVideoProps {
    callId: string;
    /** The same props the fullscreen view gets. */
    overlay: React.ComponentProps<typeof FullscreenOverlay>;
    /** From the call's own useSpeakerPromotion, so it knows who talked before the app went full screen. */
    promotedIds: readonly string[];
    speakOrder: readonly string[];
    /** Who is on screen: the call must keep decoding that person's video (the limit on incoming videos). */
    onShown?: (identity: string | null) => void;
}

export const TalkingVideo: React.FC<TalkingVideoProps> = (props) => {
    const { fullscreen: app, companion } = useMiniapps();
    const panelBeside = usePanelBeside(!!app && companion);
    const call = useCallContext();
    const out = useCallPopout().out;
    const hidden = useTalkingVideoHidden(props.callId);
    if (hidden || !callVideoFloats({ inOwnWindow: out, fullscreen: call.isFullscreen, appFullscreen: !!app, panelBeside })) return null;
    return <ViewGuard key={props.callId} what="call-float" onBroken={() => hideTalkingVideo(props.callId)}><Floating {...props} /></ViewGuard>;
};

const Floating: React.FC<TalkingVideoProps> = ({ callId, overlay, promotedIds, speakOrder, onShown }) => {
    const people = useCallParticipants(ROSTER_ONLY);
    const { localParticipant } = useLocalParticipant();
    const me = localParticipant?.identity;
    const pool = withVideo(people, me, overlay.hiddenVideoIds);
    const [state, setState] = useState(NOBODY);
    const look = () => setState((s) => nextTalker(s, { pool: pool.map((p) => ({ identity: p.identity, speaking: p.isSpeaking })), promoted: promotedIds, order: speakOrder, now: Date.now() }));
    const lookRef = React.useRef(look);
    useLayoutEffect(() => { lookRef.current = look; });
    // Somebody's video starting or ending counts at once; talking is looked at a few times a second.
    const ids = pool.map((p) => p.identity).join(' ');
    useLayoutEffect(() => { lookRef.current(); }, [ids]);
    useEffect(() => { const id = setInterval(() => lookRef.current(), LOOK_MS); return () => clearInterval(id); }, []);

    // A shared screen never takes over by itself: the member asks for it, and it goes back when the share ends.
    const share = people.find((p) => p.identity !== me && p.isScreenShareEnabled && overlay.subscribedScreenshares.has(p.identity) && !overlay.hiddenScreenShareIds.has(p.identity));
    const [askedFor, setAskedFor] = useState<string | null>(null);
    // By the share, not the person: their next share is a new question.
    const shareSid = share?.getTrackPublication(Track.Source.ScreenShare)?.trackSid ?? null;
    const wantsShare = !!share && !!shareSid && askedFor === shareSid;

    const person = pool.find((p) => p.identity === state.shown) ?? null;
    const shown = wantsShare ? { p: share, source: Track.Source.ScreenShare as const } : person ? { p: person, source: Track.Source.Camera as const } : null;
    const cam = shown?.source === Track.Source.Camera ? shown.p.identity : null;
    const told = React.useRef(onShown);
    useLayoutEffect(() => { told.current = onShown; });
    useEffect(() => { told.current?.(cam); return () => told.current?.(null); }, [cam]);

    const [place, setPlace] = useState<MiniPlace>(readTalkPlace);
    const [drag, setDrag] = useState<{ left: number; top: number } | null>(null);
    const [width, setWidth] = useState<number | null>(null);
    const { gliding, glide, stopGlide } = useGlide();
    const layout = useTalkLayout(useMemo(() => ({ ...place, w: width ?? place.w }), [place, width]), !!shown);
    const keep = (p: MiniPlace) => { setPlace(p); saveTalkPlace(p); };
    if (!shown || !layout) return null;

    const { box, covered, rtl } = layout;
    const growsLeft = (rtl ? 1 - place.x : place.x) > 0.5, growsUp = place.y > 0.5;
    const name = shown.p.name || shown.p.identity;
    const label = shown.source === Track.Source.ScreenShare ? t("{name}'s shared screen. Arrow keys move it.", { name }) : t("{name}'s video. Arrow keys move it.", { name });
    const wide = (dx: number) => Math.min(TALK_W_MAX, Math.max(TALK_W_MIN, Math.round(box.width + (growsLeft ? -dx : dx))));
    const onDrag = (e: React.PointerEvent) => {
        if (e.button !== 0 || (e.target as HTMLElement).closest('button, [role="slider"]')) return;
        const el = e.currentTarget as HTMLElement;
        // Read when the drag begins, not at the press: it may still be floating, and is taken from where it is.
        let from: { left: number; top: number } | null = null;
        const at = (dx: number, dy: number) => {
            from ??= el.getBoundingClientRect();
            return { left: from.left + dx, top: from.top + dy };
        };
        followPointer(e, (dx, dy) => { setDrag(at(dx, dy)); stopGlide(); }, (dx, dy) => {
            keep(settle(at(dx, dy), box, talkRoom(), place.w));
            setDrag(null);
            glide();
        });
    };
    const onKey = (e: React.KeyboardEvent) => {
        if (e.target !== e.currentTarget) return;
        const next = nudge(place, e.key, rtl);
        if (!next) return;
        e.preventDefault(); e.stopPropagation();
        keep(next);
        glide();
    };
    const onResize = (e: React.PointerEvent) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        followPointer(e, (dx) => setWidth(wide(dx)), (dx) => { keep({ ...place, w: wide(dx) }); setWidth(null); });
    };
    const onResizeKey = (e: React.KeyboardEvent) => {
        const step = e.key === 'ArrowLeft' ? -20 : e.key === 'ArrowRight' ? 20 : 0;
        e.stopPropagation();
        if (!step) return;
        e.preventDefault();
        keep({ ...place, w: wide(step) });
    };
    const onResizeReset = () => keep({ ...place, w: TALK_W });
    const id = shown.p.identity;
    const popout = callPopout();

    return createPortal(
        <div className="cl-talk" role="group" aria-label={label} tabIndex={0} data-covered={covered || undefined} data-dragging={drag ? '' : undefined} data-gliding={gliding && !drag ? '' : undefined}
            style={{ left: drag?.left ?? box.left, top: drag?.top ?? box.top, width: box.width, height: box.height }} onPointerDown={onDrag} onKeyDown={onKey}>
            <div className="cl-talk-face" key={`${id} ${shown.source}`}>
                <VideoTile
                    p={shown.p} source={shown.source} localParticipant={localParticipant} token={overlay.token}
                    localAvatarUrl={overlay.localAvatarUrl} remoteAvatarUrl={overlay.remoteAvatarUrl} fallbackAvatars={overlay.fallbackAvatars}
                    isLocalDeafened={overlay.isLocalDeafened} isLocalMuted={overlay.localMutedParticipantIds.has(id)} onToggleLocalMute={(v) => overlay.onToggleLocalMute(id, v)}
                    isGroup={overlay.isGroup} isHiddenVideo={false} isHiddenScreenShare={false}
                    onHideVideoChange={(v) => overlay.onHideVideoChange(id, v)} onHideScreenShareChange={(v) => overlay.onHideScreenShareChange(id, v)}
                    isGridView annotationSurface={false} focusToggleDisabled videoCount={1}
                />
            </div>
            <div className="cl-talk-bar">
                {share && (wantsShare
                    ? <TalkButton label={t('Show who is talking')} onClick={() => setAskedFor(null)}><User aria-hidden /></TalkButton>
                    : <TalkButton label={t('Show the shared screen')} onClick={() => setAskedFor(shareSid)}><Monitor aria-hidden /></TalkButton>)}
                {popout.get().available && <TalkButton label={t('Pop out the call')} onClick={() => popout.popOut()}><SquareArrowOutUpRight aria-hidden /></TalkButton>}
                <TalkButton label={t('Hide for this call')} onClick={() => hideTalkingVideo(callId)}><EyeOff aria-hidden /></TalkButton>
            </div>
            <span className={`cl-talk-grip cl-talk-grip--${growsUp ? 't' : 'b'}${growsLeft ? 'l' : 'r'}`} role="slider" tabIndex={0}
                aria-label={t('Resize the video')} aria-valuemin={TALK_W_MIN} aria-valuemax={TALK_W_MAX} aria-valuenow={box.width}
                onPointerDown={onResize} onKeyDown={onResizeKey} onDoubleClick={onResizeReset} />
        </div>, document.body,
    );
};

const TalkButton: React.FC<{ label: string; onClick: () => void; children: React.ReactNode }> = ({ label, onClick, children }) => (
    <button type="button" aria-label={label} title={label} onClick={onClick}>{children}</button>
);

const same = (a: TalkLayout | null, b: TalkLayout | null) => a === b || (!!a && !!b && a.covered === b.covered && a.rtl === b.rtl
    && a.box.left === b.box.left && a.box.top === b.box.top && a.box.width === b.box.width && a.box.height === b.box.height);

/** The app's chat stands beside it, in the panel that has the call: the app ends there too (miniapps/FrameLayer). Looked at, not
 *  told: the chat can belong to a server that is not on screen, and then the app covers everything. */
function usePanelBeside(asked: boolean): boolean {
    const [there, setThere] = useState(false);
    useLayoutEffect(() => {
        if (!asked) return;
        const look = () => setThere((document.querySelector('.mapp-panelchat')?.getBoundingClientRect().width ?? 0) > 0);
        look();
        const id = setInterval(look, 500);
        return () => clearInterval(id);
    }, [asked]);
    return asked && there;
}

/** Follows the window, the app's bars and whatever opens. Only while there is something to show. */
function useTalkLayout(place: MiniPlace, on: boolean): TalkLayout | null {
    const [layout, setLayout] = useState<TalkLayout | null>(null);
    const measure = useCallback(() => { const next = measureTalk(place); setLayout((prev) => (same(prev, next) ? prev : next)); }, [place]);
    useLayoutEffect(() => {
        if (!on) return;
        measure();
        const id = setInterval(measure, 250);
        window.addEventListener('resize', measure);
        return () => { clearInterval(id); window.removeEventListener('resize', measure); };
    }, [measure, on]);
    return layout;
}
