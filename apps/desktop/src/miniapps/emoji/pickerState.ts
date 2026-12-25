/** The one open emoji picker behind `ui.pickEmoji` (contract §21). State only; it is drawn by EmojiChooser.tsx. */
import { MiniappError } from '../contract';

/** The button that asked, in the frame's CSS pixels. The app's word: it is only ever used clamped into the frame. */
export interface AskedRect { x: number; y: number; w: number; h: number }
export interface Box { left: number; top: number; width: number; height: number }

export interface OpenEmojiPicker {
    serverId: string;
    /** An invisible host element over the app's button; the picker is placed beside it. */
    anchor: HTMLElement;
    frame: HTMLElement;
    /** Answers the app. `refocus` false = nothing is left to give the keyboard back to. */
    finish: (emoji: string | null, refocus?: boolean) => void;
}

/** The asked rectangle as window coordinates, held inside the frame whatever the app said. No rectangle = the frame's middle. */
export function anchorBox(frame: Box, at?: AskedRect): Box {
    const within = (v: number, max: number) => (Number.isFinite(v) ? Math.min(Math.max(v, 0), Math.max(0, max)) : 0);
    if (!at) return { left: frame.left + frame.width / 2, top: frame.top + frame.height / 2, width: 0, height: 0 };
    const x = within(at.x, frame.width);
    const y = within(at.y, frame.height);
    return { left: frame.left + x, top: frame.top + y, width: within(at.w, frame.width - x), height: within(at.h, frame.height - y) };
}

let current: (OpenEmojiPicker & { owner: object }) | null = null;
const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) l(); };

export const subscribeEmojiPicker = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const currentEmojiPicker = (): OpenEmojiPicker | null => current;

export interface OpenArgs {
    owner: object;
    serverId: string;
    frame: HTMLElement;
    at?: AskedRect;
    /** Puts the keyboard back into the app (the caller marks it as the host's own doing, not a click). */
    giveBack: () => void;
}

/** Opens the picker. Rejects (MINIAPP_RATE_LIMITED) while another is open, and for an app that is not on screen. */
export function openEmojiPicker(a: OpenArgs): Promise<string | null> {
    if (current) return Promise.reject(new MiniappError('MINIAPP_RATE_LIMITED', 'a chooser is already open'));
    const r = a.frame.getBoundingClientRect();
    if (!a.frame.isConnected || r.width < 2 || r.height < 2) return Promise.reject(new MiniappError('MINIAPP_NOT_ALLOWED', 'the app is not on screen'));
    const box = anchorBox(r, a.at);
    const anchor = document.createElement('div');
    anchor.setAttribute('aria-hidden', 'true');
    anchor.dataset.mappEmojiAnchor = '';
    Object.assign(anchor.style, { position: 'fixed', left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px`, pointerEvents: 'none', visibility: 'hidden' });
    document.body.append(anchor);
    return new Promise((resolve) => {
        const mine = {
            owner: a.owner, serverId: a.serverId, anchor, frame: a.frame,
            finish: (emoji: string | null, refocus = true) => {
                if (current !== mine) return;
                current = null;
                anchor.remove();
                emit();
                // A moment later: the Enter or click that chose must be over before the keyboard moves into the app.
                setTimeout(() => {
                    const at = document.activeElement;
                    // Not when the member has meanwhile gone into another app's frame.
                    if (refocus && a.frame.isConnected && !(at instanceof HTMLIFrameElement && at !== a.frame)) a.giveBack();
                    resolve(emoji);
                }, 0);
            },
        };
        current = mine;
        emit();
    });
}

/** The app is closing: its picker goes with it. */
export function closeEmojiPickerOf(owner: object): void {
    if (current?.owner === owner) current.finish(null, false);
}
export function _resetEmojiPickerForTests(): void { current?.finish(null, false); current = null; }
