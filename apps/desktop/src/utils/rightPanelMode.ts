/**
 * rightPanelMode — the server view's right-hand panel ("pane 4") has three
 * states (owner, design round 2 2026-12-12, docs/design/collapsible-panel):
 *
 *   full    today's panel (search + members), resizable by its left edge
 *   strip   a ~64px column of profile pictures (scrolls like the server rail:
 *           overlay scrollbar, faces centred); reached by dragging only
 *   hidden  gone
 *
 * The chat's top bar has the one toggle (owner 2026-12-13): full -> hidden,
 * strip / hidden -> full. The strip is only ever reached by dragging the
 * panel past its minimum width.
 *
 * Dragging the divider narrower than the panel's minimum width stops at that
 * minimum (where names still read); dragging on past it by SNAP_PX snaps the
 * panel into the strip. Dragging the strip's edge back out past SNAP_PX
 * returns it to full. Everything here is pure so it can be unit-tested; the
 * Dashboard owns the state and the DOM.
 */

export type RightPanelMode = 'full' | 'strip' | 'hidden';

/** secureLocalStore key the mode is persisted under (classified in backupRegistry). */
export const RIGHT_PANEL_MODE_KEY = 'cipherline_right_panel_mode';

/** Width of the snapped strip, in CSS px. */
export const RIGHT_PANEL_STRIP_PX = 64;

/** How far past a boundary the pointer must travel before the panel snaps. */
export const RIGHT_PANEL_SNAP_PX = 48;

/** Read a persisted value; anything unknown (or nothing) is the full panel. */
export function parseRightPanelMode(raw: string | null | undefined): RightPanelMode {
    return raw === 'strip' || raw === 'hidden' ? raw : 'full';
}

export interface PanelDragInput {
    /** Mode the panel was in when the drag started. Never 'hidden' (no divider then). */
    startMode: 'full' | 'strip';
    /** The full panel's width (px): its width when the drag started, or, from
     *  the strip, the width it had before it snapped (it comes back at that). */
    startWidth: number;
    /** pointer x now minus pointer x at drag start (positive = moved right = narrower panel). */
    delta: number;
    /** Narrowest the full panel may be. */
    minPx: number;
    /** Widest the full panel may be right now (window cap and chat-area floor). */
    maxPx: number;
    /** False while something else needs the full panel (a ringing or live call): the
     *  drag then only resizes, as before this feature. */
    canSnap: boolean;
}

export interface PanelDragResult {
    mode: 'full' | 'strip';
    /** The full panel's width; only meaningful when mode is 'full'. */
    width: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(Math.max(lo, hi), v));

/**
 * Where a divider drag puts the panel. One continuous function of the drag so
 * far, so moving back and forth across a threshold in the same drag snaps and
 * un-snaps without any stored state.
 */
export function resolvePanelDrag(input: PanelDragInput): PanelDragResult {
    const { startMode, delta, minPx, maxPx, canSnap } = input;
    const base = startMode === 'strip' ? RIGHT_PANEL_STRIP_PX : input.startWidth;
    const raw = base - delta;
    if (!canSnap) return { mode: 'full', width: clamp(raw, minPx, maxPx) };
    const snapBelow = startMode === 'strip'
        // From the strip: it opens once dragged SNAP_PX wider than itself.
        ? RIGHT_PANEL_STRIP_PX + RIGHT_PANEL_SNAP_PX
        // From the full panel: it snaps once dragged SNAP_PX past its minimum.
        : minPx - RIGHT_PANEL_SNAP_PX;
    const staysStrip = startMode === 'strip' ? raw <= snapBelow : raw < snapBelow;
    if (staysStrip) return { mode: 'strip', width: input.startWidth };
    // Out of the strip the panel comes back at its last width (startWidth),
    // and only grows past it once the pointer does.
    const width = startMode === 'strip' ? Math.max(input.startWidth, raw) : raw;
    return { mode: 'full', width: clamp(width, minPx, maxPx) };
}

/**
 * The mode the panel actually draws with. The chosen mode applies to the
 * server channel view only (DMs, groups and Friends keep today's panel), and a
 * ringing call or a live call shows the full panel for as long as it lasts:
 * the ring screen, the call video and the call's control bar (mute, share,
 * leave) live in this panel and must never be hidden away.
 */
export function effectiveRightPanelMode(opts: {
    chosen: RightPanelMode;
    serverChannelView: boolean;
    callNeedsPanel: boolean;
}): RightPanelMode {
    if (!opts.serverChannelView || opts.callNeedsPanel) return 'full';
    return opts.chosen;
}

/**
 * Where the open server's calls (huddle cards + voice rows) are drawn (owner
 * 2026-12-13): the EXPANDED right panel shows them, as it did before the
 * collapsible panel; a collapsed panel (strip / hidden), or a panel given to an
 * app, leaves them in the channel list's Calls block. Exactly one place draws
 * them. True only where pane4 draws ServerContextPanel: a server channel is
 * open and the tab is not Friends / Home / Discover (those draw their own panel).
 */
export function serverCallsInRightPanel(opts: {
    shown: RightPanelMode;
    hasActiveChannel: boolean;
    stageHoldsPanel: boolean;
    activeTab: string;
}): boolean {
    return opts.shown === 'full' && opts.hasActiveChannel && !opts.stageHoldsPanel
        && opts.activeTab !== 'friends' && opts.activeTab !== 'home' && opts.activeTab !== 'discover';
}

/**
 * Members for the strip, in an order that presence never changes (owner
 * 2026-12-13): the roles shown separately ("Display members separately") come
 * first, highest role first, exactly as the member list orders its groups;
 * each member sits under their highest such role. Everyone else follows. Names
 * sort A-Z inside each section. Going online / offline only dims a face; it
 * never moves it, so the strip doesn't reshuffle while you look at it.
 */
export interface StripRole { role_id: string; position: number; hoisted: boolean; is_everyone: boolean }
export interface StripMember { user_id: string; username?: string | null; nickname?: string | null; role_ids?: readonly string[] | null }
export function stripSections<M extends StripMember>(
    members: readonly M[],
    roles: readonly StripRole[],
): Array<{ key: string; members: M[] }> {
    const hoisted = roles.filter(r => r.hoisted && !r.is_everyone).sort((a, b) => b.position - a.position);
    const byRole = new Map<string, M[]>(hoisted.map(r => [r.role_id, []]));
    const rest: M[] = [];
    for (const m of members) {
        const ids = m.role_ids ?? [];
        const top = hoisted.find(r => ids.includes(r.role_id));
        (top ? byRole.get(top.role_id)! : rest).push(m);
    }
    const name = (m: M) => m.nickname ?? m.username ?? '';
    const byName = (a: M, b: M) => name(a).localeCompare(name(b)) || a.user_id.localeCompare(b.user_id);
    const out: Array<{ key: string; members: M[] }> = [];
    for (const r of hoisted) {
        const g = byRole.get(r.role_id)!;
        if (g.length) out.push({ key: `role:${r.role_id}`, members: g.sort(byName) });
    }
    if (rest.length) out.push({ key: 'rest', members: rest.sort(byName) });
    return out;
}
