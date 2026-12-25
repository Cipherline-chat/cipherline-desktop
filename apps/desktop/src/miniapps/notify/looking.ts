/**
 * "Am I looking at what this notice is about?" (contract §25.4). Decided here, by the receiver: what the sender's client
 * says about who is away is not relied on. A notice about what is on screen raises nothing at all.
 */
export type Verdict = 'seen' | 'tell' | 'quiet';
export interface NoticeAbout {
    /** The room or game the sender was in (sealed by their host). */
    at?: string;
    /** The place in the app it is about, as the app named it (`notify.send`'s `about`). */
    about?: string;
    /** What opening it hands the app. `r`, `g` or `session` name a room or game there. */
    open?: unknown;
}

/** What the store says about where apps are. `front` and `floating` belong to the small window (§23). */
export interface ScreenState {
    stage: { installId: string; serverId: string } | null;
    views: Record<string, { sessionId: string; hiddenSince: number | null; stopped: unknown } | undefined>;
    floating?: boolean;
    front?: string | null;
}

/**
 * The app's view, when it is on screen in the window in front; null when it is closed, hidden, only floating, or the
 * window is not focused. `focused` = `document.hasFocus()`, which is also true while the keyboard is inside the app's
 * own frame.
 */
export function appInFront(s: ScreenState, installId: string, focused: boolean): { sessionId: string } | null {
    if (!focused || s.floating || s.stage?.installId !== installId) return null;
    if (s.front !== undefined && s.front !== s.stage.serverId) return null;
    const v = s.views[installId];
    return v && !v.stopped && v.hiddenSince === null ? v : null;
}

/** installId → what its app last said is on screen (`notify.looking`), for the session it said it in. */
const places = new Map<string, { sessionId: string; about: readonly string[] }>();
export function setLooking(installId: string, sessionId: string, about: readonly string[]): void {
    places.set(installId, { sessionId, about });
}
export function forgetLooking(installId: string): void { places.delete(installId); }
export function lookingAt(installId: string, sessionId: string): readonly string[] | null {
    const p = places.get(installId);
    return p && p.sessionId === sessionId ? p.about : null;
}

/** The room or game a notice opens, if it says one. */
function openedRoom(open: unknown): string | null {
    const o = open && typeof open === 'object' ? open as Record<string, unknown> : {};
    for (const k of ['r', 'g', 'room', 'session']) if (typeof o[k] === 'string') return o[k] as string;
    return null;
}

/**
 * For an app that IS in front (`view`), what to do with a notice:
 *   seen   it is about what is on screen: no notification, no sound;
 *   tell   it is about something else (another room, another post, a list is not the reply in it): as usual;
 *   quiet  it cannot be told: shown inside Cipherline without a sound, never swallowed.
 */
export function verdict(installId: string, view: { sessionId: string } | null, n: NoticeAbout): Verdict {
    if (!view) return 'tell';
    // The app's shared session (its install id) is a whole app, not a place: being in it says nothing about a page.
    const rooms = [openedRoom(n.open), n.at].filter((r): r is string => !!r && r !== installId);
    if (rooms.includes(view.sessionId) && view.sessionId !== installId) return 'seen';
    const shown = lookingAt(installId, view.sessionId);
    if (n.about && shown) return shown.includes(n.about) ? 'seen' : 'tell';
    return rooms.length ? 'tell' : 'quiet';
}
