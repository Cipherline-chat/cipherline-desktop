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
import type { AppShape } from './stage';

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
    stopped: null | 'memory' | 'cpu' | 'navigated' | 'disabled' | 'older' | 'failed' | 'unavailable' | 'keyboard';
    /** Payload delivered from a card button, handed to the app once as an `open` event (contract §9.5). */
    openPayload?: string | null;
}

interface Persisted {
    v: 1;
    layouts: Record<string, HostLayout>;
    /** `${installId}:${consent}` → true when this member agreed. */
    consents: Record<string, true>;
}

/** The app open in the server view (owner 2026-12-12, see stage.ts). One at a time; opening another closes it. */
export interface StageApp {
    installId: string;
    serverId: string;
    channelId: string;
    appId: string;
    /** From the manifest once the install is loaded; null until then (drawn as `text`). */
    shape: AppShape | null;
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
    /** Bumped on any change; React subscribes to this number. */
    version: number;
}

const empty = (): Persisted => ({ v: 1, layouts: {}, consents: {} });
let state: State = { uid: null, stage: null, companion: false, views: {}, rightPanel: null, fullscreen: null, persisted: empty(), version: 0 };
const listeners = new Set<() => void>();
const queued = new Map<string, { sessionId: string | null; payload: string | null }>();

function emit(next: Partial<State>): void {
    state = { ...state, ...next, version: state.version + 1 };
    for (const l of listeners) l();
}

const key = (uid: string) => `cipherline_miniapps_ui_${uid}`;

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
            for (const [k, v] of Object.entries(p.consents)) if (v === true && k.length < 200) out.consents[k] = true;
        }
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
        emit({ uid, stage: null, companion: false, views: {}, rightPanel: null, fullscreen: null, persisted });
    },

    // ── the open app (stage.ts) ────────────────────────────────────────────

    /** Open an app (a click on its row, a card's button). Another open app closes: one app at a time. */
    openStage(a: Omit<StageApp, 'shape'> & { shape?: AppShape | null }): void {
        const cur = state.stage;
        if (cur?.installId === a.installId) {
            if (cur.serverId !== a.serverId || cur.channelId !== a.channelId) emit({ stage: { ...cur, serverId: a.serverId, channelId: a.channelId } });
            return;
        }
        const views = { ...state.views };
        let { rightPanel, fullscreen } = state;
        if (cur) {
            delete views[cur.installId];
            if (rightPanel === cur.installId) rightPanel = null;
            if (fullscreen === cur.installId) fullscreen = null;
        }
        emit({ stage: { ...a, shape: a.shape ?? null }, companion: false, views, rightPanel, fullscreen });
    },

    /** Close the open app: its X, or a click on its row while it is open. */
    closeStage(): void {
        const cur = state.stage;
        if (!cur) return;
        const views = { ...state.views };
        delete views[cur.installId];
        emit({
            stage: null, companion: false, views,
            rightPanel: state.rightPanel === cur.installId ? null : state.rightPanel,
            fullscreen: state.fullscreen === cur.installId ? null : state.fullscreen,
        });
    },

    /** A click on an app's row: open it, or close it when it is the one open. */
    toggleStage(a: Omit<StageApp, 'shape'>): void {
        if (state.stage?.installId === a.installId) this.closeStage();
        else this.openStage(a);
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

    /** The companion chat's close button: the panel goes back to what the app's shape gives it. */
    hideCompanion(): void {
        if (state.companion) emit({ companion: false });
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
        emit({ views: { ...state.views, [v.installId]: view }, rightPanel });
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

    stop(installId: string, reason: NonNullable<OpenView['stopped']>): void {
        const view = state.views[installId];
        if (!view) return;
        emit({ views: { ...state.views, [installId]: { ...view, stopped: reason } }, fullscreen: state.fullscreen === installId ? null : state.fullscreen });
    },

    /** Kill switch (contract §11.5, M11): close every frame of an app at once. */
    disableApp(appId: string): void {
        const views = { ...state.views };
        for (const [k, v] of Object.entries(views)) if (v.appId === appId) views[k] = { ...v, stopped: 'disabled' };
        emit({ views, fullscreen: state.fullscreen && views[state.fullscreen]?.stopped ? null : state.fullscreen });
    },

    close(installId: string): void {
        if (!state.views[installId]) { if (state.stage?.installId === installId) this.closeStage(); return; }
        const views = { ...state.views };
        delete views[installId];
        const closesStage = state.stage?.installId === installId;
        emit({
            views,
            ...(closesStage ? { stage: null, companion: false } : {}),
            rightPanel: state.rightPanel === installId ? null : state.rightPanel,
            fullscreen: state.fullscreen === installId ? null : state.fullscreen,
        });
    },

    /** Drop an app's frame but keep it open (a stopped app's "Open again": the stage opens a fresh view). */
    dropView(installId: string): void {
        if (!state.views[installId]) return;
        const views = { ...state.views };
        delete views[installId];
        emit({ views, fullscreen: state.fullscreen === installId ? null : state.fullscreen });
    },

    /** Unload frames hidden for 60 s (contract §4.4); they come back from the log when shown again. */
    sweepHidden(now = Date.now()): void {
        const stale = Object.values(state.views).filter(v => v.hiddenSince !== null && now - v.hiddenSince >= LIMITS.hiddenUnloadMs);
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

    /** Tests only. */
    reset(): void { queued.clear(); state = { uid: null, stage: null, companion: false, views: {}, rightPanel: null, fullscreen: null, persisted: empty(), version: 0 }; for (const l of listeners) l(); },
};

/** Re-render on any store change; read with `miniappsStore.get()`. */
export function useMiniapps(): State {
    useSyncExternalStore(miniappsStore.subscribe, () => state.version, () => state.version);
    return state;
}
