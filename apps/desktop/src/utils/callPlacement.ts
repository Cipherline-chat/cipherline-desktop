/**
 * Where a running call shows up around the chat (design B, owner 2026-12-24).
 *
 * A call in the server on screen is a row of that server's channel list, with everybody in it named there, so the right
 * panel is no longer needed to see it and may be closed. The panel is still forced open for what only it can show: a
 * ringing call, a direct or group call, a server call while you look at something else (its card), video, and the notice
 * of a key that never came (the only way out of such a call).
 *
 * The controls (mute, share, leave) of a server call sit in their own space under the channel list, wherever that list is
 * on screen; everywhere else, and for direct and group calls, at the bottom of the right panel as before.
 */
export interface CallPlacementInput {
    /** In a call, or joining one. */
    active: boolean;
    /** It is a server's call (Calls channel or voice channel), not a direct or group call. */
    serverCall: boolean;
    /** The server on screen is the call's. */
    viewingItsServer: boolean;
    /** The conversation / channel list column is on screen. */
    listShown: boolean;
    /** A docked large video spans the list column too, leaving the list half its height. */
    focusCoversList: boolean;
    ringing: boolean;
    /** The call's key did not arrive: the panel shows why, and the way out. */
    keyStalled: boolean;
    /** Somebody's camera or watched screen is on. */
    hasVideo: boolean;
}

export interface CallPlacement {
    /** Where the controls are. null = no call. */
    bar: 'list' | 'panel' | null;
    /** The right panel must be open. */
    needsPanel: boolean;
    /** The call is drawn as a row of the channel list on screen. */
    inList: boolean;
}

export function callPlacement(o: CallPlacementInput): CallPlacement {
    if (!o.active) return { bar: null, needsPanel: o.ringing, inList: false };
    const inList = o.serverCall && o.viewingItsServer && o.listShown;
    return {
        bar: o.serverCall && o.listShown && !o.focusCoversList ? 'list' : 'panel',
        needsPanel: o.ringing || !inList || o.focusCoversList || o.keyStalled || o.hasVideo,
        inList,
    };
}
