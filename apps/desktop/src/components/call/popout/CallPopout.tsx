/**
 * The call in a window of its own (docs/plans/call-popout-2026-12-26.md).
 *
 * This component stays mounted in the app, inside the call's LiveKit room, and draws the app's own fullscreen call view
 * into the other window's page. There is no second player, connection, key or token: the same tracks get one more
 * <video>. Focus is the window's own, so looking at somebody big over there does not change what the app shows.
 */
import React from 'react';
import { createPortal } from 'react-dom';
import { Grid2x2, Maximize2, Minimize2, Pin, Square, SquareArrowDownLeft } from 'lucide-react';
import type { Participant } from 'livekit-client';
import { Track } from 'livekit-client';
import { useLocalParticipant } from '@livekit/components-react';
import { t } from '../../../i18n';
import { CallViewOverride, useCallContext, type FocusedStream } from '../../../contexts/CallContext';
import { ViewWindowProvider } from '../../../contexts/ViewWindowContext';
import { useCallParticipants } from '../../../hooks/useCallParticipants';
import { ROSTER_ONLY } from '../../../utils/callRosterEvents';
import { FullscreenOverlay } from '../FullscreenOverlay';
import ClButton from '../../ClButton';
import { useClTooltip } from '../../cl/useClTooltip';
import { callPopout, useCallPopout, type PopoutController, type PopoutSnapshot } from './popoutController';
import { ViewGuard } from './ViewGuard';
import './CallPopout.css';

export interface CallPopoutProps {
    /** The conversation's name, for the strip on top (never the window's own title: other programs can read that). */
    title: string;
    overlay: React.ComponentProps<typeof FullscreenOverlay>;
    /** The app's own <ControlBar>. Its Full screen button works on this window. */
    controls: React.ReactNode;
    /** Whose camera is large in here: the call must keep decoding that person (the limit on incoming videos). */
    onFocused?: (identity: string | null) => void;
    controller?: PopoutController;
}

/** What Focus shows when nobody was picked: a shared screen being watched, else whoever has video on, others first. */
// eslint-disable-next-line react-refresh/only-export-components -- pure helper, tested on its own
export function firstToFocus(
    people: readonly Pick<Participant, 'identity' | 'isCameraEnabled' | 'isScreenShareEnabled'>[],
    me: string | undefined, watched: ReadonlySet<string>, hidden: ReadonlySet<string>,
): FocusedStream | null {
    const others = people.filter((p) => p.identity !== me);
    const share = others.find((p) => p.isScreenShareEnabled && watched.has(p.identity));
    if (share) return { identity: share.identity, source: Track.Source.ScreenShare };
    const cam = others.find((p) => p.isCameraEnabled && !hidden.has(p.identity)) ?? people.find((p) => p.identity === me && p.isCameraEnabled);
    return cam ? { identity: cam.identity, source: Track.Source.Camera } : null;
}

const fullOf = (w: Window) => !!w.document.fullscreenElement;

function useWindowFull(w: Window): [boolean, () => void] {
    const full = React.useSyncExternalStore(
        React.useCallback((l: () => void) => { w.document.addEventListener('fullscreenchange', l); return () => w.document.removeEventListener('fullscreenchange', l); }, [w]),
        () => fullOf(w), () => false,
    );
    const toggle = React.useCallback(() => {
        // The click that asks is in that window, which is what the browser wants to see.
        if (fullOf(w)) void w.document.exitFullscreen().catch(() => { /* it left by itself */ });
        else void w.document.documentElement.requestFullscreen().catch(() => { /* not allowed now: the window stays as it is */ });
    }, [w]);
    return [full, toggle];
}

export const BarButton: React.FC<{ label: string; word?: string; pressed?: boolean; disabled?: boolean; onClick: () => void; children: React.ReactNode }> = ({ label, word, pressed, disabled, onClick, children }) => {
    const { anchorProps, tooltip } = useClTooltip(label, { preferred: 'bottom' });
    return (
        <>
            <button type="button" {...anchorProps} aria-label={label} aria-pressed={pressed} disabled={disabled} onClick={onClick}>
                {children}{word && <span className="cl-popbar-word">{word}</span>}
            </button>
            {tooltip}
        </>
    );
};

export const CallPopout: React.FC<CallPopoutProps> = ({ controller = callPopout(), ...props }) => {
    const snap = useCallPopout(controller);
    if (!snap.view || snap.face === 'nothing') return null;
    const { window: w, generation } = snap.view;
    return (
        <ViewGuard key={generation} what="call-popout" onBroken={() => controller.bringBack()}>
            <ViewWindowProvider view={w}>
                <Inside {...props} controller={controller} view={w} face={snap.face} onTop={snap.host.alwaysOnTop} asked={snap.asked} />
            </ViewWindowProvider>
        </ViewGuard>
    );
};

const Inside: React.FC<Omit<CallPopoutProps, 'controller'> & { controller: PopoutController; view: Window; face: 'call' | 'locked' | 'waiting'; onTop: boolean; asked: PopoutSnapshot['asked'] }> = ({
    title, overlay, controls, onFocused, controller, view, face, onTop, asked,
}) => {
    const call = useCallContext();
    const people = useCallParticipants(ROSTER_ONLY);
    const { localParticipant } = useLocalParticipant();
    const [full, toggleFull] = useWindowFull(view);
    // Opens on the video it was asked for, else on what the app was showing.
    const [focus, setFocus] = React.useState<FocusedStream | null>(asked?.focus ?? call.focusedStream);
    const [answered, setAnswered] = React.useState(asked);
    if (asked !== answered) { setAnswered(asked); if (asked) setFocus(asked.focus); }
    const large = focus?.source === Track.Source.Camera ? focus.identity : null;
    const told = React.useRef(onFocused);
    React.useLayoutEffect(() => { told.current = onFocused; });
    React.useEffect(() => { told.current?.(large); return () => told.current?.(null); }, [large]);
    const doc = view.document;

    const seen = React.useMemo(() => ({
        focusedStream: focus, setFocusedStream: setFocus, isFullscreen: true, fillRequest: null,
        toggleFocusedStream: (s: FocusedStream) => setFocus((p) => (p && p.identity === s.identity && p.source === s.source ? null : s)),
        // The view asks to leave on Escape and when the last video ends. Neither closes this window: one step back, no more.
        setIsFullscreen: () => setFocus(null),
        requestFill: () => { /* the menu row in here fills this window by itself */ }, takeFillRequest: () => { /* nothing is ever left for it */ },
    }), [focus]);
    // For the bar alone, "full screen" is this window on its monitor.
    const bar = React.useMemo(() => ({ isFullscreen: full, setIsFullscreen: () => toggleFull() }), [full, toggleFull]);

    const target = focus ?? firstToFocus(people, localParticipant?.identity, overlay.subscribedScreenshares, overlay.hiddenVideoIds);
    const root = (id: string) => doc.getElementById(id);
    const barRoot = root('call-popout-bar-root'), controlsRoot = root('call-fullscreen-controls-root');
    // Locked, or between two calls: nothing of the call is in that document, and the app says why (CallPopoutLife). This stays
    // mounted, so what was large is large again afterwards.
    const live = face === 'call';
    React.useLayoutEffect(() => { if (!live) return; controller.setDrawn(true); return () => controller.setDrawn(false); }, [controller, live]);

    return (
        <>
            {live && (
                <CallViewOverride view={seen}>
                    <FullscreenOverlay {...overlay} />
                    {controlsRoot && createPortal(<CallViewOverride view={bar}>{controls}</CallViewOverride>, controlsRoot)}
                </CallViewOverride>
            )}
            {live && barRoot && createPortal(
                <div className="cl-popbar" role="toolbar" aria-label={t('Call window')} data-full={full ? '' : undefined}>
                    <span className="cl-popbar-name">{title}</span>
                    <div className="cl-popbar-group">
                        <BarButton label={t('Show everyone in a grid')} word={t('Grid')} pressed={!focus} onClick={() => setFocus(null)}><Grid2x2 aria-hidden /></BarButton>
                        <BarButton label={t('Show one video large')} word={t('Focus')} pressed={!!focus} disabled={!target} onClick={() => setFocus(target)}><Square aria-hidden /></BarButton>
                    </div>
                    <div className="cl-popbar-group">
                        <BarButton label={t('Keep on top of other windows')} pressed={onTop} onClick={() => controller.setAlwaysOnTop(!onTop)}><Pin aria-hidden /></BarButton>
                        <BarButton label={full ? t('Exit full screen') : t('Full screen')} pressed={full} onClick={toggleFull}>{full ? <Minimize2 aria-hidden /> : <Maximize2 aria-hidden />}</BarButton>
                        <BarButton label={t('Put the call back in Cipherline')} word={t('Bring back')} onClick={() => controller.bringBack()}><SquareArrowDownLeft aria-hidden /></BarButton>
                    </div>
                </div>, barRoot,
            )}
        </>
    );
};

/** In the app, where the videos were: one short line. The people and the controls stay where they are. */
export const CallPopoutNote: React.FC<{ controller?: PopoutController; className?: string }> = ({ controller = callPopout(), className }) => (
    <div className={`cl-popnote${className ? ` ${className}` : ''}`} role="status" data-call-note="">
        <span>{t('Video popped out')}</span>
        <ClButton size="sm" variant="ghost" onClick={() => controller.bringBack()}>{t('Bring back')}</ClButton>
    </div>
);
