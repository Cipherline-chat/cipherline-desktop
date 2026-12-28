/**
 * The renderer's in-chat apps state: which app views are open, where (layout), the right-hand panel claim, full
 * screen, and this member's first-use consents. A tiny external store (useSyncExternalStore), so the channel list,
 * the header strip, the frame layer and Settings read one source without prop drilling through Dashboard.
 *
 * Persisted per account in secureLocalStore (`cipherline_miniapps_ui_<uid>`, classified in backupRegistry): the
 * layout each app was last used in and the consents. Nothing here records when or how often an app was opened
 * (security-review M9: no usage log), and it holds no app content.
 */
import { useSyncExternalStore } from 'react';
import secureLocalStore from '../utils/secureLocalStore';
import { LIMITS, type Layout } from './contract';
import { hasRunningTransfer } from './abilities/files/transfers';
import { chatCovered, type AppShape } from './stage';
import { appStatus } from './abilities/status/store';
import { proximity } from './abilities/proximity/controller';
import { parsePlace, DEFAULT_PLACE, type MiniPlace } from './mini/geometry';
import type { MiniNeed } from './mini/rules';

export type HostLayout = Exclude<Layout, 'call_stage'>;

export interface OpenView {
    installId: string;
    channelId: string;
    serverId: string;
    appId: string;
    releaseId: string;
    sessionId: string;
    layout: HostLayout;
    /** When the view last stopped being visible (null = visible). Hidden for 60 s → the frame unloads. */
    hiddenSince: number | null;
    /** The frame was stopped (memory, CPU, navigation, kill switch) and shows a notice instead. */
    stopped: null | 'memory' | 'cpu' | 'navigated' | 'disabled' | 'withdrawn' | 'older' | 'failed' | 'unavailable' | 'keyboard' | 'declined';
    /** The host says this app is using a lot of the computer. Nothing closes; a strip offers to. */
    busy?: boolean;
    /** Payload delivered from a card button, handed to the app once as an `open` event (contract §9.5). */
    openPayload?: string | null;
    /** One of our own apps with rooms (contract §23): while the member is in one, closing or leaving shows it small. */
    roomy?: boolean;
    name?: string;
}

/** A yes and what Connections calls it: `words` is the version of Cipherline's sentences the member agreed to. */
export interface LocalYes { words: number; app: string; server: string }

interface Persisted {
    v: 1;
    layouts: Record<string, HostLayout>;
    /** `${installId}:${consent}` → true when this member agreed. */
    consents: Record<string, true>;
    /** Apps whose own chat this member left open, per installation (contract §2.1). */
    chats?: Record<string, true>;
    /** §31: what this member allowed, per app and server, for what stays on this device (abilities/grants.ts). */
    yes?: Record<string, LocalYes>;
    /** Where the member put the small window (mini/geometry.ts). */
    mini?: MiniPlace;
}

/** What an app said with `ui.mini` (contract §23), for the page that said it. In memory only. */
export interface MiniInfo {
    sessionId: string;
    on: boolean;
    need: MiniNeed | null;
    /** Goes up each time something new waits for the member: one announcement, one round of pulses. */
    seq: number;
}

/** The app open in the server view (owner 2026-12-12, see stage.ts). One at a time; opening another closes it. */
export interface StageApp {
    installId: string;
    serverId: string;
    channelId: string;
    appId: string;
    /** From the manifest once the install is loaded; null until then (drawn as `text`). */
    shape: AppShape | null;
    /** The session (lobby, room, game) its view was last in: coming back opens that one, also once the frame was
     *  unloaded. Gone when the app is closed. */
    sessionId?: string;
}

interface State {
    uid: string | null;
    stage: StageApp | null;
    /** A channel's chat is open in the right-hand panel beside a text / full app (a single click on a channel). */
    companion: boolean;
    views: Record<string, OpenView>;
    /** The install that holds the right-hand panel, or null (contract §9.1). */
    rightPanel: string | null;
    fullscreen: string | null;
    persisted: Persisted;
    /** The server whose view is in front; null = a DM, Home or another tab; undefined = nobody said. */
    front: string | null | undefined;
    /** `stage`'s app is shown in the small window now. */
    floating: boolean;
    mini: Record<string, MiniInfo>;
    /** The app in the small window that is not the open one: closed with its X, or another app was opened. */
    float: StageApp | null;
    /** A second app that would have to float too; the member is asked which one to keep. */
    contest: StageApp | null;
    /** Shown small a moment longer, so one can still see how it ended. */
    linger: Record<string, true>;
    /** Apps with a video on screen right now (the host's own player). */
    playing: Record<string, true>;
    /** The title of the room each app's page is in, as the host read it from the room's card. */
    roomTitles: Record<string, string>;
    /** The title an open app gave itself (`ui.setTitle`). */
    titles: Record<string, string>;
    /** The number an app put on its row (`ui.setBadge`). Gone when the member closes the app or it starts afresh. */
    badges: Record<string, number>;
    /** Bumped on any change; React subscribes to this number. */
    version: number;
}

const empty = (): Persisted => ({ v: 1, layouts: {}, consents: {} });
const fresh = (): State => ({ uid: null, stage: null, companion: false, views: {}, rightPanel: null, fullscreen: null, persisted: empty(), front: undefined, floating: false, mini: {}, float: null, contest: null, linger: {}, playing: {}, roomTitles: {}, titles: {}, badges: {}, version: 0 });
let state: State = fresh();
let miniSeq = 0;
const leavingRooms = new Set<string>();
const listeners = new Set<() => void>();
const queued = new Map<string, { sessionId: string | null; payload: string | null }>();

// ── the rules of the small window, as pure reads of a state (contract §23) ─────

const usable = (s: State, id: string): OpenView | null => { const v = s.views[id]; return v && !v.stopped ? v : null; };
/** In a room of one of our own apps: anything that is not its lobby. */
const inRoom = (s: State, id: string): boolean => { const v = usable(s, id); return !!v?.roomy && v.sessionId !== id; };
/** Worth keeping: in a room, or an app that said its game is on. */
const floats = (s: State, id: string): boolean => !!usable(s, id) && (inRoom(s, id) || s.mini[id]?.on === true || s.playing[id] === true);
const shows = (s: State, id: string): boolean => floats(s, id) || (!!usable(s, id) && s.linger[id] === true);
const isAway = (s: State): boolean => !!s.stage && s.front !== undefined && s.front !== s.stage.serverId;
/** The one app drawn in the small window. */
function smallId(s: State): string | null {
    for (const a of [s.float, s.contest, isAway(s) ? s.stage : null]) if (a && shows(s, a.installId)) return a.installId;
    return null;
}

/** What follows from a change, in one place: the stage remembers its session, a floating app that is over goes. */
function follow(prev: State, next: State): State {
    let { stage, mini, float, contest, linger, views, roomTitles, titles } = next;
    const view = stage ? views[stage.installId] : undefined;
    if (stage && view && stage.sessionId !== view.sessionId) stage = { ...stage, sessionId: view.sessionId };
    for (const [id, info] of Object.entries(mini)) {
        const v = views[id];
        if (v && !v.stopped && v.sessionId === info.sessionId) continue;
        mini = { ...mini };
        delete mini[id];
    }
    for (const id of Object.keys(roomTitles)) {
        if (views[id] && prev.views[id]?.sessionId === views[id].sessionId) continue;
        roomTitles = { ...roomTitles };
        delete roomTitles[id];
    }
    // A title is the page's own: it goes with the page.
    for (const id of Object.keys(titles)) {
        const v = views[id], was = prev.views[id];
        if (v && (!was || (was.sessionId === v.sessionId && was.releaseId === v.releaseId))) continue;
        titles = { ...titles };
        delete titles[id];
    }
    // It was in the small window and has nothing more to float for (its room closed, its game ended): a moment more.
    const now = { ...next, stage, mini, float, contest, linger, views, roomTitles, titles };
    const was = smallId(prev);
    if (was && floats(prev, was) && usable(now, was) && !floats(now, was)) linger = { ...linger, [was]: true };
    for (const id of Object.keys(linger)) {
        if (usable(now, id) && !floats(now, id)) continue;
        linger = { ...linger };
        delete linger[id];
    }
    const settled = { ...now, linger };
    for (const a of [float, contest]) {
        if (!a || shows(settled, a.installId) || !views[a.installId]) continue;
        views = { ...views };
        delete views[a.installId];
    }
    if (float && !views[float.installId]) float = null;
    if (contest && !views[contest.installId]) contest = null;
    if (!float && contest) { float = contest; contest = null; }
    const done = { ...next, stage, mini, float, contest, linger, views, roomTitles, titles };
    // The open app is in the small window: it covers no chat (stage.ts `chatCovered`).
    return { ...done, floating: !!stage && smallId(done) === stage.installId };
}

function emit(next: Partial<State>): void {
    state = follow(state, { ...state, ...next, version: state.version + 1 });
    if (next.views) keepRooms(state.views);
    for (const l of listeners) l();
}

const key = (uid: string) => `cipherline_miniapps_ui_${uid}`;

/**
 * The room each app was in, for a reload of the window (in memory it is gone by then, and the app would open on its
 * front page). sessionStorage: it ends with the window, so it is no record of what was used.
 */
const roomKey = (uid: string, installId: string) => `cipherline_miniapps_room_${uid}_${installId}`;
function keepRooms(views: State['views']): void {
    if (!state.uid) return;
    for (const v of Object.values(views)) {
        if (!v.roomy) continue;
        try {
            if (v.sessionId === v.installId) sessionStorage.removeItem(roomKey(state.uid, v.installId));
            else sessionStorage.setItem(roomKey(state.uid, v.installId), v.sessionId);
        } catch { /* best-effort: without it a reload opens the front page */ }
    }
}

function save(): void {
    if (!state.uid) return;
    try { secureLocalStore.setItem(`cipherline_miniapps_ui_${state.uid}`, JSON.stringify(state.persisted)); } catch { /* a UI preference; best-effort */ }
}

function parsePersisted(raw: string | null): Persisted {
    if (!raw) return empty();
    try {
        const p = JSON.parse(raw) as Partial<Persisted>;
        const out = empty();
        if (p && typeof p.layouts === 'object' && p.layouts) {
            for (const [k, v] of Object.entries(p.layouts)) if (v === 'center' || v === 'split' || v === 'right_panel') out.layouts[k] = v;
        }
        if (p && typeof p.consents === 'object' && p.consents) {
            for (const [k, v] of Object.entries(p.consents)) if (v === true && k.length < 320) out.consents[k] = true;
        }
        if (p && typeof p.yes === 'object' && p.yes) {
            for (const [k, v] of Object.entries(p.yes)) {
                if (k.length >= 400 || !v || typeof v.words !== 'number' || typeof v.app !== 'string' || typeof v.server !== 'string') continue;
                (out.yes ??= {})[k] = { words: v.words, app: v.app.slice(0, 100), server: v.server.slice(0, 100) };
            }
        }
        if (p && typeof p.chats === 'object' && p.chats) {
            for (const [k, v] of Object.entries(p.chats)) if (v === true && k.length < 200) (out.chats ??= {})[k] = true;
        }
        const mini = parsePlace(p?.mini);
        if (mini) out.mini = mini;
        return out;
    } catch { return empty(); }
}

export const miniappsStore = {
    subscribe(l: () => void): () => void { listeners.add(l); return () => { listeners.delete(l); }; },
    get(): State { return state; },

    /** Called once the account is known (Dashboard mount). Switching accounts drops every open view. */
    setAccount(uid: string | null): void {
        if (uid === state.uid) return;
        let persisted = empty();
        if (uid) { try { persisted = parsePersisted(secureLocalStore.getItem(key(uid))); } catch { /* fresh */ } }
        emit({ uid, stage: null, companion: false, views: {}, rightPanel: null, fullscreen: null, persisted, mini: {}, float: null, contest: null, linger: {}, playing: {}, roomTitles: {}, titles: {}, badges: {} });
    },

    // ── the open app (stage.ts) ────────────────────────────────────────────

    /**
     * Open an app (a click on its row, a card's button). One app is open at a time: the one before closes, except that
     * a room (or a game shown small right now) goes on in the small window.
     */
    openStage(a: Omit<StageApp, 'shape'> & { shape?: AppShape | null }): void {
        const cur = state.stage;
        if (cur?.installId === a.installId) {
            if (cur.serverId !== a.serverId || cur.channelId !== a.channelId) emit({ stage: { ...cur, serverId: a.serverId, channelId: a.channelId } });
            return;
        }
        const views = { ...state.views };
        let { rightPanel, fullscreen, float, contest } = state;
        const back = float?.installId === a.installId ? float : contest?.installId === a.installId ? contest : null;
        if (back && float === back) float = null;
        if (back && contest === back) contest = null;
        if (cur) {
            if (floats(state, cur.installId) || smallId(state) === cur.installId) {
                if (float) contest = cur; else float = cur;
            } else delete views[cur.installId];
            if (rightPanel === cur.installId) rightPanel = null;
            if (fullscreen === cur.installId) fullscreen = null;
        }
        const stage = back ? { ...back, ...a, shape: back.shape } : { ...a, shape: a.shape ?? null };
        emit({ stage, companion: false, views, rightPanel, fullscreen, float, contest });
    },

    /** The member closes the open app (its X, its row). In a room it goes to the small window instead (§23). */
    dismissStage(): void {
        const cur = state.stage;
        if (!cur) return;
        if (!inRoom(state, cur.installId)) { this.closeStage(); return; }
        emit({
            stage: null, companion: false, ...(state.float ? { contest: cur } : { float: cur }),
            rightPanel: state.rightPanel === cur.installId ? null : state.rightPanel,
            fullscreen: state.fullscreen === cur.installId ? null : state.fullscreen,
        });
    },

    /** Close the open app for good (it failed, its channel is gone). */
    closeStage(): void {
        if (state.stage) this.close(state.stage.installId);
    },

    /** A click on an app's row: open it, or close it when it is the one open. */
    toggleStage(a: Omit<StageApp, 'shape'>): void {
        if (state.stage?.installId === a.installId) this.dismissStage();
        else this.openStage(a);
    },

    // ── the small window (mini/, contract §23) ─────────────────────────────

    /** Dashboard says which server is in front (null: none, or settings cover it). */
    setFrontServer(serverId: string | null): void {
        if (state.front !== serverId) emit({ front: serverId });
    },

    /** The host is taking the member out of this app's room: what the server pushes about it now is not news. */
    setLeavingRoom(installId: string, leaving: boolean): void {
        if (leaving) leavingRooms.add(installId); else leavingRooms.delete(installId);
    },
    leavingRoom(installId: string): boolean {
        return leavingRooms.has(installId);
    },

    /** The app drawn in the small window now. It counts as not in front for everything the member did not see. */
    smallApp(): string | null {
        return smallId(state);
    },

    isSmall(installId: string): boolean {
        return smallId(state) === installId;
    },

    /** The app's frame goes on behind the member's back: no 60 s unload. */
    keptRunning(installId: string): boolean {
        // §38, §39: a status or proximity is only there while the app runs.
        if (appStatus.holds(installId) || proximity.holds(installId)) return true;
        const waits = state.float?.installId === installId || state.contest?.installId === installId || (state.stage?.installId === installId && isAway(state));
        return waits && shows(state, installId);
    },

    /** Two apps would have to float: which of them stays is the member's to say. */
    conflict(): { first: StageApp; second: StageApp } | null {
        const first = state.float;
        const second = state.contest ?? (isAway(state) ? state.stage : null);
        return first && second && floats(state, first.installId) && floats(state, second.installId) ? { first, second } : null;
    },

    /** `ui.mini` from the page that shows `sessionId`. The caller has checked that the app may float (mini/rules). */
    setMini(installId: string, sessionId: string, m: { on: boolean; need?: MiniNeed }): void {
        const view = state.views[installId];
        if (!view || view.sessionId !== sessionId) return;
        const prev = state.mini[installId];
        const need = m.on ? m.need ?? null : null;
        if (!prev && !m.on) return;
        const news = need !== null && need !== prev?.need;
        emit({ mini: { ...state.mini, [installId]: { sessionId, on: m.on, need, seq: news ? ++miniSeq : prev?.seq ?? 0 } } });
    },

    /** The host's player for this app has a video on screen (or no longer). Floats like a game that is on. */
    setPlaying(installId: string, on: boolean): void {
        if (!!state.playing[installId] === on) return;
        const playing = { ...state.playing };
        if (on) playing[installId] = true; else delete playing[installId];
        emit({ playing });
    },

    /** The moment after it ended is over. */
    endMini(installId: string): void {
        if (!state.linger[installId]) return;
        const linger = { ...state.linger };
        delete linger[installId];
        emit({ linger });
    },

    miniPlace(): MiniPlace {
        return state.persisted.mini ?? DEFAULT_PLACE;
    },

    setMiniPlace(place: MiniPlace): void {
        state.persisted = { ...state.persisted, mini: place };
        save();
        emit({});
    },

    setViewTitle(installId: string, title: string | null): void {
        if ((state.titles[installId] ?? null) === title) return;
        const titles = { ...state.titles };
        if (title) titles[installId] = title; else delete titles[installId];
        emit({ titles });
    },

    setViewBadge(installId: string, count: number | null): void {
        if ((state.badges[installId] ?? null) === count) return;
        const badges = { ...state.badges };
        if (count) badges[installId] = count; else delete badges[installId];
        emit({ badges });
    },

    setRoomTitle(installId: string, sessionId: string, title: string | null): void {
        if (!title || state.views[installId]?.sessionId !== sessionId || state.roomTitles[installId] === title) return;
        emit({ roomTitles: { ...state.roomTitles, [installId]: title } });
    },

    /** The member was removed from a server (or it was deleted): its apps close at once. */
    closeServer(serverId: string): void {
        appStatus.clearServer(serverId);
        proximity.releaseServer(serverId);
        for (const a of [state.stage, state.float, state.contest]) if (a?.serverId === serverId) this.close(a.installId);
    },

    setStageShape(installId: string, shape: AppShape): void {
        const cur = state.stage;
        if (!cur || cur.installId !== installId || cur.shape === shape) return;
        emit({ stage: { ...cur, shape } });
    },

    /** A channel was opened in `serverId`: with a text or full app open there, its chat goes beside the app. */
    showCompanion(serverId: string): void {
        const cur = state.stage;
        if (!cur || cur.serverId !== serverId || cur.shape === 'panel' || state.companion) return;
        emit({ companion: true });
    },

    chatLeftOpen(installId: string): boolean { return state.persisted.chats?.[installId] === true; },
    setChatLeftOpen(installId: string, open: boolean): void {
        if (this.chatLeftOpen(installId) === open) return;
        const chats = { ...state.persisted.chats };
        if (open) chats[installId] = true; else delete chats[installId];
        emit({ persisted: { ...state.persisted, chats } });
        save();
    },

    /** An app hides the chat of this server's open channel (stage.ts). */
    coversChat(serverId: string): boolean { return chatCovered(state, serverId); },

    /** The companion chat's close button: the panel goes back to what the app's shape gives it. */
    hideCompanion(): void {
        if (state.companion) emit({ companion: false });
    },

    /** What the member last chose for this app, if anything. */
    savedLayout(installId: string): HostLayout | undefined {
        return state.persisted.layouts[installId];
    },

    preferredLayout(installId: string, manifestLayouts: readonly Layout[]): HostLayout {
        const saved = state.persisted.layouts[installId];
        if (saved && (manifestLayouts.includes(saved) || saved === 'center')) return saved;
        const first = manifestLayouts.find((l): l is HostLayout => l === 'center' || l === 'split' || l === 'right_panel');
        return first ?? 'center';
    },

    /**
     * Open (or bring back) an app view. Refuses past the 4-frame limit (contract §4.4) and says so; the caller shows
     * "Close an app to open another".
     */
    open(v: Omit<OpenView, 'hiddenSince' | 'stopped'> & { stopped?: OpenView['stopped'] }): 'ok' | 'too_many' {
        const existing = state.views[v.installId];
        const live = Object.values(state.views).filter(x => !x.stopped && x.installId !== v.installId).length;
        if (!existing && live >= LIMITS.concurrentFrames) return 'too_many';
        const view: OpenView = { ...existing, ...v, hiddenSince: null, stopped: v.stopped ?? (existing?.stopped === 'unavailable' ? null : existing?.stopped ?? null) };
        const rightPanel = view.layout === 'right_panel' ? v.installId : state.rightPanel === v.installId ? null : state.rightPanel;
        const { [v.installId]: stale, ...badges } = state.badges;
        emit({ views: { ...state.views, [v.installId]: view }, rightPanel, ...(!existing && stale ? { badges } : {}) });
        return 'ok';
    },

    setLayout(installId: string, layout: HostLayout): void {
        const view = state.views[installId];
        if (!view) return;
        state.persisted = { ...state.persisted, layouts: { ...state.persisted.layouts, [installId]: layout } };
        save();
        // Only one app holds the right-hand panel; a second one takes it over (the first goes back to its channel).
        const views = { ...state.views, [installId]: { ...view, layout } };
        let rightPanel = state.rightPanel;
        if (layout === 'right_panel') {
            if (rightPanel && rightPanel !== installId && views[rightPanel]) views[rightPanel] = { ...views[rightPanel], layout: 'center' };
            rightPanel = installId;
        } else if (rightPanel === installId) rightPanel = null;
        emit({ views, rightPanel });
    },

    /** The room this app was in before the window was reloaded. */
    roomBeforeReload(installId: string): string | undefined {
        if (!state.uid) return undefined;
        try { return sessionStorage.getItem(roomKey(state.uid, installId)) ?? undefined; } catch { return undefined; }
    },

    setSession(installId: string, sessionId: string): void {
        const view = state.views[installId];
        if (!view || view.sessionId === sessionId) return;
        emit({ views: { ...state.views, [installId]: { ...view, sessionId, stopped: view.stopped === 'disabled' ? 'disabled' : null } } });
    },

    setVisible(installId: string, visible: boolean, now = Date.now()): void {
        const view = state.views[installId];
        if (!view) return;
        const hiddenSince = visible ? null : view.hiddenSince ?? now;
        if (hiddenSince === view.hiddenSince) return;
        emit({ views: { ...state.views, [installId]: { ...view, hiddenSince } } });
    },

    setBusy(installId: string, busy: boolean): void {
        const view = state.views[installId];
        if (!view || !!view.busy === busy) return;
        emit({ views: { ...state.views, [installId]: { ...view, busy } } });
    },

    stop(installId: string, reason: NonNullable<OpenView['stopped']>): void {
        const view = state.views[installId];
        if (!view) return;
        emit({ views: { ...state.views, [installId]: { ...view, stopped: reason } }, fullscreen: state.fullscreen === installId ? null : state.fullscreen });
    },

    /**
     * Kill switch (contract §11.5, M11): close every frame of an app, or of one revoked build of it, at once. Says whether
     * the small window was showing it: that window just goes, so somebody has to say why.
     */
    disableApp(appId: string, releaseId: string | null = null): { inSmallWindow: boolean } {
        const small = smallId(state);
        let inSmallWindow = false;
        const views = { ...state.views };
        for (const [k, v] of Object.entries(views)) {
            if (v.appId !== appId || (releaseId !== null && v.releaseId !== releaseId)) continue;
            views[k] = { ...v, stopped: releaseId ? 'withdrawn' : 'disabled' };
            if (k === small) inSmallWindow = true;
        }
        emit({ views, fullscreen: state.fullscreen && views[state.fullscreen]?.stopped ? null : state.fullscreen });
        return { inSmallWindow };
    },

    close(installId: string): void {
        const closesStage = state.stage?.installId === installId;
        const floating = state.float?.installId === installId ? { float: null } : state.contest?.installId === installId ? { contest: null } : null;
        if (!state.views[installId] && !closesStage && !floating) return;
        try { sessionStorage.removeItem(roomKey(state.uid ?? '', installId)); } catch { /* best-effort */ }
        const views = { ...state.views };
        delete views[installId];
        const { [installId]: _badge, ...badges } = state.badges;
        void _badge;
        emit({
            views,
            badges,
            ...floating,
            ...(closesStage ? { stage: null, companion: false } : {}),
            rightPanel: state.rightPanel === installId ? null : state.rightPanel,
            fullscreen: state.fullscreen === installId ? null : state.fullscreen,
        });
    },

    /** Drop an app's frame but keep it open (a stopped app's "Open again": the stage opens a fresh view). */
    /** An open app moves to another release (an admin approved an update): its frame is prepared afresh, the place it was in stays. */
    moveToRelease(installId: string, releaseId: string): void {
        const v = state.views[installId];
        if (!v || v.releaseId === releaseId) return;
        emit({ views: { ...state.views, [installId]: { ...v, releaseId, stopped: v.stopped === 'disabled' ? 'disabled' : null } } });
    },

    dropView(installId: string): void {
        if (!state.views[installId]) return;
        const views = { ...state.views };
        delete views[installId];
        emit({ views, fullscreen: state.fullscreen === installId ? null : state.fullscreen });
    },

    /** Unload frames hidden for 60 s (contract §4.4); they come back from the log when shown again. */
    sweepHidden(now = Date.now()): void {
        const stale = Object.values(state.views).filter(v => v.hiddenSince !== null && now - v.hiddenSince >= LIMITS.hiddenUnloadMs && !this.keptRunning(v.installId) && !hasRunningTransfer(v.installId));
        if (!stale.length) return;
        const views = { ...state.views };
        for (const v of stale) delete views[v.installId];
        emit({ views, rightPanel: state.rightPanel && views[state.rightPanel] ? state.rightPanel : null });
    },

    setFullscreen(installId: string | null): void {
        if (state.fullscreen === installId) return;
        emit({ fullscreen: installId });
    },

    /**
     * A card's button (contract §9.5): open the app at a session and hand it the card's payload. If the app is open
     * the view switches session (the frame reloads) and gets the payload; otherwise it waits here until the app
     * channel opens the view (`takeQueuedOpen`).
     */
    requestOpen(installId: string, sessionId: string | null, payload: string | null): void {
        const view = state.views[installId];
        if (view) {
            emit({ views: { ...state.views, [installId]: { ...view, sessionId: sessionId ?? view.sessionId, openPayload: payload, stopped: view.stopped === 'disabled' ? 'disabled' : null } } });
            return;
        }
        queued.set(installId, { sessionId, payload });
    },

    takeQueuedOpen(installId: string): { sessionId: string | null; payload: string | null } | null {
        const q = queued.get(installId) ?? null;
        queued.delete(installId);
        return q;
    },

    takeOpenPayload(installId: string): string | null {
        const view = state.views[installId];
        if (!view?.openPayload) return null;
        // Emitted, not just stored: a view still holding the old payload would not see the SAME payload come again
        // (clicking the same card a second time did nothing: the app never got its open event).
        emit({ views: { ...state.views, [installId]: { ...view, openPayload: null } } });
        return view.openPayload;
    },

    hasConsent(installId: string, consent: string): boolean {
        return state.persisted.consents[`${installId}:${consent}`] === true;
    },
    giveConsent(installId: string, consent: string): void {
        state.persisted = { ...state.persisted, consents: { ...state.persisted.consents, [`${installId}:${consent}`]: true } };
        save();
        emit({});
    },
    /** Settings → Privacy can take a consent back; the app asks again next time. */
    revokeConsent(installId: string, consent: string): void {
        const consents = { ...state.persisted.consents };
        delete consents[`${installId}:${consent}`];
        state.persisted = { ...state.persisted, consents };
        save();
        emit({});
    },

    /** §31 yeses of this device, keyed `${installId}:${what}`. `null` takes one back. */
    localYes(): Readonly<Record<string, LocalYes>> { return state.persisted.yes ?? {}; },
    setLocalYes(key: string, yes: LocalYes | null): void {
        const next = { ...(state.persisted.yes ?? {}) };
        if (yes) next[key] = yes; else delete next[key];
        state.persisted = { ...state.persisted, yes: next };
        save();
        emit({});
    },

    /** Tests only. */
    reset(): void { queued.clear(); leavingRooms.clear(); state = fresh(); for (const l of listeners) l(); },
};

/** Re-render on any store change; read with `miniappsStore.get()`. */
export function useMiniapps(): State {
    useSyncExternalStore(miniappsStore.subscribe, () => state.version, () => state.version);
    return state;
}
