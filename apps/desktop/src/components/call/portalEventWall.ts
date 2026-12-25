import type React from 'react';

/**
 * A call member's menu is portaled to document.body, but React still bubbles its events up the COMPONENT tree, into
 * the participant row or tile that rendered it. So a click on Volume, Mute or Disconnect also "clicked" the row behind:
 * in the call card shown while you view another server that opened the member's profile, and on a participant card it
 * closed the menu before Disconnect could ask. Spread this on the menu's outer element so nothing leaves it.
 * Outside-click dismissal is unaffected: it listens natively in the capture phase.
 */
const stop = (e: React.SyntheticEvent) => e.stopPropagation();

export const portalEventWall = {
    onClick: stop,
    onDoubleClick: stop,
    onPointerDown: stop,
    onMouseDown: stop,
    onContextMenu: (e: React.MouseEvent) => { e.preventDefault(); e.stopPropagation(); },
};
