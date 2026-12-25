/**
 * The small floating window (contract §23): a room of one of our own apps (or a game that says it is on) that the
 * member closed or left, still running, scaled down. This file draws the window round it; the frame layer lays the
 * running frame over the picture box (moving an iframe in the document would reload it). Nothing typed or clicked here
 * reaches the app: the whole window is Cipherline's, and so are leaving and closing a room, which work when the app
 * does not answer.
 */
import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CornerUpLeft, X } from 'lucide-react';
import { miniappsStore, useMiniapps, type StageApp } from '../store';
import { openMiniapp } from '../cards/openMiniapp';
import { AppTile } from '../ui/AppIdentity';
import { miniappsApi, MiniappsApiError } from '../api';
import { onInstallChanged } from '../runtime/wsBus';
import { ClButton } from '../../components/cl';
import { ClModal } from '../../components/cl/ClModal';
import { DialogBody, DialogFooter, DialogHeader, DialogText } from '../../components/dialog/DialogFrame';
import { useEscape } from '../../hooks/useEscape';
import { t } from '../../i18n';
import { MINI_CHROME_H, MINI_W_DEFAULT, MINI_W_MAX, clampWidth, nudge, pictureHeight, placeBox, settle, type Box, type MiniPlace, type Room } from './geometry';
import { appSize, appVideo, setMiniPicture } from './picture';
import { MINI_END_MS, MINI_REMIND_MS, needText, roomWord, type RoomWord } from './rules';
import './mini.css';
import { backWords, miniLabel } from './words';
import { Miniapps } from '@cipherline/shared';
import { EmojiText } from '../emoji/EmojiText';

/** A playing video is never smaller than this across: its player stays at least 200 px high (YouTube's terms). */
const VIDEO_W_MIN = 358;

/** What the window never stands on: the message box, call controls, a ringing call, notices. */
const KEEP_CLEAR = '.cl-composer, [data-testid="app-chat-off"], #call-controlbar-root > *, [data-over-panel]:not([data-over-panel="bar"]), [data-over-panel="bar"] > *, .cl-console, .anh-card, .rp-prompt, [data-mini-avoid] > *, .cl-web-card, .cl-media-consent';
// The last two ask before a website or YouTube is contacted: their buttons must stay reachable.
/** What it stands behind: menus and dialogs, also those that live lower in the page than the window. */
const STAND_BEHIND = '[role="menu"], [role="dialog"], [aria-modal="true"], [role="listbox"], .ctxm, .mod.open';

const boxes = (selector: string, keep: (el: Element, r: DOMRect) => boolean): Box[] => {
    const out: Box[] = [];
    for (const el of document.querySelectorAll(selector)) {
        const r = el.getBoundingClientRect();
        if (r.width < 8 || r.height < 8 || r.right <= 0 || r.bottom <= 0 || r.left >= window.innerWidth || r.top >= window.innerHeight) continue;
        if (!keep(el, r)) continue;
        out.push({ left: r.left, top: r.top, width: r.width, height: r.height });
    }
    return out;
};

const visible = (el: Element): boolean => (typeof el.checkVisibility === 'function' ? el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) : true);

const popups = (): Box[] => boxes(STAND_BEHIND, (el, r) => {
    // Settings is a place the window stays over, not a dialog; so is the window's own choice.
    if (el.closest('.mapp-mini') || el.matches('.sd-root, .sd-veil') || !visible(el)) return false;
    // A list that is part of a page (not a popup over it) does not count.
    return el.getAttribute('role') !== 'listbox' || (r.height <= window.innerHeight * 0.6 && /absolute|fixed/.test(getComputedStyle(el).position));
});

const touches = (a: Box, b: Box) => a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;

/** Below the window's own title bar. */
function roomNow(): Room {
    const bar = document.querySelector('.drag-region')?.getBoundingClientRect();
    return {
        width: window.innerWidth, height: window.innerHeight,
        top: bar && bar.top <= 0 && bar.height < 80 ? Math.max(0, Math.round(bar.bottom)) : 0,
        rtl: document.documentElement.dir === 'rtl',
    };
}

const widthFor = (w: number, video: boolean, room: Room): number => (video ? Math.min(MINI_W_MAX, Math.max(VIDEO_W_MIN, clampWidth(w, room))) : clampWidth(w, room));

interface Layout { box: Box; picH: number; covered: boolean; rtl: boolean; video: boolean }
const sameLayout = (a: Layout | null, b: Layout) => !!a && a.picH === b.picH && a.covered === b.covered && a.rtl === b.rtl && a.video === b.video
    && a.box.left === b.box.left && a.box.top === b.box.top && a.box.width === b.box.width && a.box.height === b.box.height;

/** Follows the window's size, the things it must keep clear of and the app's shape. Only while a window is shown. */
function useLayout(installId: string, place: MiniPlace): Layout | null {
    const [layout, setLayout] = useState<Layout | null>(null);
    const measure = useCallback(() => {
        const room = roomNow();
        const video = appVideo(installId);
        const w = widthFor(place.w, video, room);
        const picH = video ? Math.ceil((w - 2) * 9 / 16) : pictureHeight(w, appSize(installId), room);
        const size = { width: w, height: picH + MINI_CHROME_H };
        const over = popups();
        const clear = boxes(KEEP_CLEAR, el => visible(el));
        // A playing video is never hidden: it moves out from under a menu instead of standing behind it.
        const box = placeBox(place, size, room, video ? [...clear, ...over] : clear);
        const next: Layout = { box, picH, covered: !video && over.some(o => touches(o, box)), rtl: room.rtl, video };
        setLayout(prev => (sameLayout(prev, next) ? prev : next));
    }, [installId, place]);
    useLayoutEffect(() => {
        measure();
        const id = setInterval(measure, 250);
        window.addEventListener('resize', measure);
        return () => { clearInterval(id); window.removeEventListener('resize', measure); };
    }, [measure]);
    return layout;
}

/** The app an open view belongs to, wherever it is kept. */
const entry = (id: string): StageApp | null => {
    const s = miniappsStore.get();
    return [s.float, s.contest, s.stage].find(a => a?.installId === id) ?? null;
};

const nameOf = (id: string): string => {
    const s = miniappsStore.get();
    return s.titles[id] ?? s.roomTitles[id] ?? s.views[id]?.name ?? '';
};

/**
 * Leaves (or closes) the room a view is in, for the member, then drops its window and frame. An app without a room
 * just closes. Throws when the server could not be told: the member stays.
 */
async function quit(token: string, installId: string, how: 'leave' | 'end'): Promise<void> {
    const view = miniappsStore.get().views[installId];
    if (view && view.roomy && view.sessionId !== installId) {
        miniappsStore.setLeavingRoom(installId, true);
        try {
            await (how === 'end' ? miniappsApi.endRoom(token, view.sessionId) : miniappsApi.leaveRoom(token, view.sessionId));
        } catch (e) {
            // Over already, or no longer in it: that is what was asked for.
            if (!(e instanceof MiniappsApiError && (e.status === 404 || e.status === 410))) { miniappsStore.setLeavingRoom(installId, false); throw e; }
        }
    }
    miniappsStore.close(installId);
    miniappsStore.setLeavingRoom(installId, false);
}

/** What was last said aloud: the same turn is not announced again each time the member leaves the game's server. */
let announced = 0;

export const MiniWindow: React.FC<{ token: string }> = ({ token }) => {
    const s = useMiniapps();
    const id = miniappsStore.smallApp();
    const info = id ? s.mini[id] : undefined;
    const need = info?.need ?? null;
    const title = id ? nameOf(id) : '';
    const conflict = miniappsStore.conflict();
    const [said, setSaid] = useState('');

    // Said once, politely. The region is there before the words are, so a screen reader notices them.
    useEffect(() => {
        if (!need || !info) { setSaid(''); return; }
        if (info.seq === announced) return;
        announced = info.seq;
        setSaid(t('{need} in {game}', { need: needText(need), game: Miniapps.plainEmojiText(title) }));
    }, [need, info?.seq]); // eslint-disable-line react-hooks/exhaustive-deps

    // Something that ended keeps its window for a moment.
    const ending = Object.keys(s.linger).join(' ');
    useEffect(() => {
        const timers = ending.split(' ').filter(Boolean).map(x => setTimeout(() => miniappsStore.endMini(x), MINI_END_MS));
        return () => timers.forEach(clearTimeout);
    }, [ending]);

    // Losing the right to use the app, or its removal, closes it at once: nothing else looks while the member is away.
    useEffect(() => onInstallChanged((changed) => {
        if (!miniappsStore.keptRunning(changed)) return;
        void miniappsApi.me(token, changed).catch((e: unknown) => {
            if (e instanceof MiniappsApiError && (e.status === 403 || e.status === 404)) miniappsStore.close(changed);
        });
    }), [token]);

    return (
        <>
            <div className="mapp-mini-said" role="status" aria-live="polite">{said}</div>
            {id && <Shell key={id} token={token} installId={id} title={title} />}
            {conflict && <KeepOne token={token} first={conflict.first} second={conflict.second} />}
        </>
    );
};

const Shell: React.FC<{ token: string; installId: string; title: string }> = ({ token, installId, title }) => {
    const view = miniappsStore.get().views[installId];
    const info = miniappsStore.get().mini[installId];
    const [dragPlace, setDragPlace] = useState<{ left: number; top: number } | null>(null);
    const [width, setWidth] = useState<number | null>(null);
    const saved = miniappsStore.miniPlace();
    const place = useMemo(() => ({ x: saved.x, y: saved.y, w: width ?? saved.w }), [saved.x, saved.y, saved.w, width]);
    const layout = useLayout(installId, place);
    const [reminding, setReminding] = useState(0);
    const [asking, setAsking] = useState(false);
    const xRef = useRef<HTMLButtonElement>(null);
    /** A press that became a drag is not also a click. */
    const dragged = useRef(false);
    const need = info?.need ?? null;
    const seq = info?.seq ?? 0;

    useEffect(() => {
        setReminding(0);
        if (!need) return;
        const id = setTimeout(() => setReminding(seq), MINI_REMIND_MS);
        return () => clearTimeout(id);
    }, [need, seq]);

    if (!layout || !view) return null;
    const { box, picH, covered, rtl, video } = layout;
    const left = dragPlace?.left ?? box.left, top = dragPlace?.top ?? box.top;
    const back = () => {
        const app = entry(installId);
        if (app) openMiniapp(app.serverId, installId, null);
    };
    // The corner that points into the window: it grows away from the edge it stands on.
    const growsLeft = (rtl ? 1 - saved.x : saved.x) > 0.5;
    const growsUp = saved.y > 0.5;
    const minW = video ? VIDEO_W_MIN : 200;

    /** Follows one pointer from press to release, with a mouse, a finger or a pen. */
    const track = (e: React.PointerEvent, move: (dx: number, dy: number) => void, done: (dx: number, dy: number) => void) => {
        const el = e.currentTarget as HTMLElement, pointer = e.pointerId, x0 = e.clientX, y0 = e.clientY;
        let going = false;
        dragged.current = false;
        const onMove = (ev: PointerEvent) => {
            if (ev.pointerId !== pointer) return;
            const dx = ev.clientX - x0, dy = ev.clientY - y0;
            if (!going && Math.hypot(dx, dy) < 6) return;
            going = dragged.current = true;
            move(dx, dy);
        };
        const onEnd = (ev: PointerEvent) => {
            if (ev.pointerId !== pointer) return;
            el.removeEventListener('pointermove', onMove);
            el.removeEventListener('pointerup', onEnd);
            el.removeEventListener('pointercancel', onEnd);
            if (going) done(ev.clientX - x0, ev.clientY - y0);
        };
        try { el.setPointerCapture(pointer); } catch { /* the pointer is gone already */ }
        el.addEventListener('pointermove', onMove);
        el.addEventListener('pointerup', onEnd);
        el.addEventListener('pointercancel', onEnd);
    };

    const onDrag = (e: React.PointerEvent) => {
        if (e.button !== 0 || (e.target as HTMLElement).closest('[data-mini-button]')) return;
        const from = { left: box.left, top: box.top };
        track(e, (dx, dy) => setDragPlace({ left: from.left + dx, top: from.top + dy }), (dx, dy) => {
            miniappsStore.setMiniPlace(settle({ left: from.left + dx, top: from.top + dy }, box, roomNow(), saved.w));
            setDragPlace(null);
        });
    };
    const onResize = (e: React.PointerEvent) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        const from = box.width;
        const wide = (dx: number) => widthFor(from + (growsLeft ? -dx : dx), video, roomNow());
        track(e, (dx) => setWidth(wide(dx)), (dx) => { miniappsStore.setMiniPlace({ ...saved, w: wide(dx) }); setWidth(null); });
    };
    const onKey = (e: React.KeyboardEvent) => {
        if ((e.target as HTMLElement).closest('.mapp-mini-ask')) return;
        const next = nudge(saved, e.key, rtl);
        if (!next) return;
        e.preventDefault();
        e.stopPropagation();
        miniappsStore.setMiniPlace(next);
    };
    const onResizeKey = (e: React.KeyboardEvent) => {
        const step = e.key === 'ArrowLeft' ? (growsLeft ? 20 : -20) : e.key === 'ArrowRight' ? (growsLeft ? -20 : 20) : 0;
        e.stopPropagation();
        if (!step) return;
        e.preventDefault();
        miniappsStore.setMiniPlace({ ...saved, w: widthFor(box.width + step, video, roomNow()) });
    };

    // Like every slider with a default: a double-click puts it back.
    const onResizeReset = () => { miniappsStore.setMiniPlace({ ...saved, w: widthFor(MINI_W_DEFAULT, video, roomNow()) }); setWidth(null); };

    const plain = Miniapps.plainEmojiText(title);
    const openLabel = t('Open {game}. Arrow keys move this window.', { game: plain });
    const backLabel = backWords(view.appId, view.name ?? plain);
    return (
        <div className={`mapp-mini${need ? ' mapp-mini--need' : ''}`} role="group" aria-label={miniLabel(view.appId, plain)}
            style={{ left, top, width: box.width, height: box.height }} data-covered={(covered && !asking) || undefined} data-dragging={dragPlace ? '' : undefined}
            onKeyDown={onKey}>
            <div className="mapp-mini-bar" onPointerDown={onDrag}>
                <AppTile appId={view.appId} name={view.name ?? title} size={18} />
                <span className="mapp-mini-name" title={plain}><EmojiText text={title} serverId={view.serverId} /></span>
                <button ref={xRef} type="button" data-mini-button="" className="mapp-mini-x" aria-haspopup="dialog" aria-expanded={asking}
                    aria-label={t('Leave or close')} title={t('Leave or close')} onClick={() => setAsking(a => !a)}>
                    <X size={15} aria-hidden="true" />
                </button>
            </div>
            {video
                // The player lies here (the frame layer's): nothing of the window's covers it.
                ? <div className="mapp-mini-picture mapp-mini-picture--video" style={{ height: picH }}><span ref={setMiniPicture} className="mapp-mini-box" /></div>
                : <button type="button" className="mapp-mini-picture" style={{ height: picH }} aria-label={openLabel}
                    onPointerDown={onDrag} onClick={(e) => { if (dragged.current && e.detail > 0) { dragged.current = false; return; } back(); }}>
                    <span ref={setMiniPicture} className="mapp-mini-box" />
                </button>}
            <div className="mapp-mini-foot">
                {need && <span className="mapp-mini-need">{needText(need)}</span>}
                <button type="button" data-mini-button="" className="mapp-mini-back" title={backLabel} onClick={back}>
                    <CornerUpLeft size={14} aria-hidden="true" />
                    <span>{backLabel}</span>
                </button>
            </div>
            {need && <span key={seq} className="mapp-mini-ring mapp-mini-ring--pulse" aria-hidden="true" />}
            {need && reminding === seq && <span key={`again-${seq}`} className="mapp-mini-ring mapp-mini-ring--again" aria-hidden="true" />}
            <span className={`mapp-mini-grip mapp-mini-grip--${growsUp ? 't' : 'b'}${growsLeft ? 'l' : 'r'}`} role="slider" tabIndex={0}
                aria-label={t('Resize the small window')} aria-valuemin={minW} aria-valuemax={MINI_W_MAX} aria-valuenow={box.width}
                onPointerDown={onResize} onKeyDown={onResizeKey} onDoubleClick={onResizeReset} />
            {asking && <Choice token={token} installId={installId} below={window.innerHeight - top - box.height > top} onKeep={() => { setAsking(false); xRef.current?.focus(); }} />}
        </div>
    );
};

type Standing = { at: 'looking' } | { at: 'none' } | { at: 'room'; owner: boolean; others: boolean } | { at: 'unknown' };

const LEAVE_TITLE: Record<RoomWord, () => string> = { table: () => t('Leave this table?'), party: () => t('Leave this party?'), room: () => t('Leave this room?') };
const CLOSE_TITLE: Record<RoomWord, () => string> = { table: () => t('Close this table?'), party: () => t('Close this party?'), room: () => t('Close this room?') };

/** The window's X: beside the window, never over its picture, and never a silent hide. */
const Choice: React.FC<{ token: string; installId: string; below: boolean; onKeep: () => void }> = ({ token, installId, below, onKeep }) => {
    const view = miniappsStore.get().views[installId];
    const roomId = view?.roomy && view.sessionId !== installId ? view.sessionId : null;
    const [standing, setStanding] = useState<Standing>(roomId ? { at: 'looking' } : { at: 'none' });
    const [busy, setBusy] = useState(false);
    const [failed, setFailed] = useState(false);
    const actions = useRef<HTMLDivElement>(null);
    const titleId = useId();
    useEscape(() => { if (!busy) onKeep(); }, true);
    // The safe answer has the keyboard.
    useEffect(() => { Array.from(actions.current?.querySelectorAll('button') ?? []).pop()?.focus(); }, [standing.at]);

    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        if (!roomId) return;
        miniappsApi.room(token, roomId).then((r) => {
            // Over already, or no longer in it: there is nothing to leave, only the window to close.
            if (!('me' in r) || r.me === 'none') { miniappsStore.close(installId); return; }
            setStanding({ at: 'room', owner: r.me === 'owner', others: r.members > 1 });
        }).catch((e: unknown) => {
            if (e instanceof MiniappsApiError && (e.status === 403 || e.status === 404 || e.status === 410)) { miniappsStore.close(installId); return; }
            setStanding({ at: 'unknown' });
            setFailed(true);
        });
    }, [token, roomId, installId, attempt]);
    const again = () => { setFailed(false); setStanding({ at: 'looking' }); setAttempt(n => n + 1); };

    const go = (how: 'leave' | 'end') => {
        setBusy(true);
        setFailed(false);
        quit(token, installId, how).catch(() => { setBusy(false); setFailed(true); });
    };

    const word = roomWord(view?.appId ?? '');
    const closes = standing.at === 'none' || (standing.at === 'room' && standing.owner && !standing.others);
    const heading = standing.at === 'none' ? t('Close {app}?', { app: view?.name ?? '' }) : closes ? CLOSE_TITLE[word]() : LEAVE_TITLE[word]();
    return (
        <div className={`mapp-mini-ask mapp-mini-ask--${below ? 'below' : 'above'}`} role="dialog" aria-labelledby={titleId} aria-busy={busy || standing.at === 'looking'}>
            <strong id={titleId}>{heading}</strong>
            {(busy || standing.at === 'looking') && <span className="mapp-mini-busy" role="status"><span className="mapp-spinner" aria-hidden="true" />{busy ? t('One moment…') : t('Checking…')}</span>}
            {failed && <span className="mapp-mini-failed" role="alert">{t('That did not work. Check your connection and try again.')}</span>}
            <div ref={actions} className="mapp-mini-ask-actions">
                {standing.at === 'none' && <ClButton size="sm" disabled={busy} onClick={() => go('leave')}>{t('Close')}</ClButton>}
                {standing.at === 'room' && !closes && <ClButton size="sm" disabled={busy} onClick={() => go('leave')}>{t('Leave')}</ClButton>}
                {standing.at === 'room' && standing.owner && <ClButton size="sm" variant="danger" disabled={busy} onClick={() => go('end')}>{standing.others ? t('Close for everybody') : t('Close')}</ClButton>}
                {standing.at === 'unknown' && <ClButton size="sm" onClick={again}>{t('Try again')}</ClButton>}
                <ClButton size="sm" variant="ghost" disabled={busy} onClick={onKeep}>{t('Keep')}</ClButton>
            </div>
        </div>
    );
};

/** Two apps would have to float and there is one window: which of them stays. */
const KeepOne: React.FC<{ token: string; first: StageApp; second: StageApp }> = ({ token, first, second }) => {
    const [busy, setBusy] = useState(false);
    const [failed, setFailed] = useState(false);
    const names = [first, second].map(a => nameOf(a.installId));
    const go = (leave: StageApp) => {
        setBusy(true);
        setFailed(false);
        quit(token, leave.installId, 'leave').then(() => setBusy(false)).catch(() => { setBusy(false); setFailed(true); });
    };
    const back = () => { if (!busy) openMiniapp(second.serverId, second.installId, null); };
    return (
        <ClModal open onClose={back} closeOnOverlay={false} width={420} label={t('Which one do you want to keep?')} cardClassName="dlg-card">
            <DialogHeader title={t('Which one do you want to keep?')} />
            <DialogBody>
                <DialogText>{t('There is room for one. You leave the other one.')}</DialogText>
                <div className="mapp-keep" aria-busy={busy}>
                    {([[first, second, names[0], names[1]], [second, first, names[1], names[0]]] as const).map(([keep, leave, name, other]) => (
                        <button key={keep.installId} type="button" className="mapp-keep-row" disabled={busy} onClick={() => go(leave)}
                            aria-label={t('Leave {leave} and keep {keep}', { leave: other, keep: name })}>
                            <AppTile appId={entry(keep.installId)?.appId ?? ''} name={name} size={36} />
                            <span className="mapp-keep-name">{name}</span>
                            <span className="mapp-keep-do" aria-hidden="true">{t('Keep')}</span>
                        </button>
                    ))}
                </div>
                {failed && <p className="mapp-mini-failed" role="alert">{t('That did not work. Check your connection and try again.')}</p>}
            </DialogBody>
            <DialogFooter>
                <ClButton variant="ghost" size="sm" disabled={busy} onClick={back}>{t('Go back to {game}', { game: names[1] })}</ClButton>
            </DialogFooter>
        </ClModal>
    );
};
