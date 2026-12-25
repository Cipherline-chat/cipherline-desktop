/**
 * The strip a call's controls sit in (owner 2026-12-24: "integrate them better into the UI", smaller, in the theme's
 * colours, "frosted glass feel"): the bottom edge of the column it is in, in that column's own colour, with what scrolls
 * there passing behind it. Over the channel list for a server's call, at the bottom of the right panel for every other
 * (utils/callPlacement.ts). Draws nothing while there is no bar in it. Look: index.css "Call strip". The column carries
 * `cl-has-calldock`, and whatever scrolls in it leaves `--cl-calldock-h` free at its end.
 */
import React from 'react';

export const CallDock: React.FC<{ place: 'list' | 'panel'; children: React.ReactNode }> = ({ place, children }) => (
    <div className="cl-calldock" data-call-bar={place} data-over-panel={place === 'panel' ? 'bar' : undefined}>{children}</div>
);
