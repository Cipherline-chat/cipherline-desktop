/**
 * The strip a call's controls sit in (owner 2026-12-24: "integrate them better into the UI", smaller, in the theme's
 * colours, "frosted glass feel"): the bottom edge of the column it is in, in that column's own colour, with what scrolls
 * there passing behind it. It goes along the bottom of whatever shows the call: today that is always the right panel
 * (utils/callPlacement.ts). Draws nothing while there is no bar in it. Look: index.css "Call strip".
 */
import React from 'react';

export const CallDock: React.FC<{ children: React.ReactNode }> = ({ children }) => (
    <div className="cl-calldock" data-call-bar="panel" data-over-panel="bar">{children}</div>
);
