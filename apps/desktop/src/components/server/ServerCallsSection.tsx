/**
 * ServerCallsSection — the server's "Calls" block at the bottom of the channel
 * list (collapsible right panel, owner 2026-12-12). Every Calls channel and
 * voice channel of the server with its running calls, exactly the rows the
 * right-hand panel used to draw: HuddleButton + HuddleCallCard, voice rows,
 * Calls dividers, drag-to-reorder, drag a participant to another call,
 * rename / end, moderation menus, the join / start / limit / permission
 * gates and the encryption indicator. Like the phone apps
 * (cipherline-native ServersView.swift: the tree, then ONE Calls block closing
 * the list; folding it still shows the channel you are in).
 *
 * The rows, their state and their dialogs stay in ServerContextPanel and are
 * drawn here through its `section="calls"`: the participant rows share the
 * member menu, the moderation actions and the dialogs with the member list,
 * so one implementation serves both places (see `section` there).
 */
import React from 'react';
import { ServerContextPanel, type ServerContextPanelProps } from './ServerContextPanel';

/** The panel's props (the Dashboard builds one set for both places); the
 *  panel-only ones (section, Hide, pinned messages) are overridden here. */
export type ServerCallsSectionProps = ServerContextPanelProps;

export const ServerCallsSection: React.FC<ServerCallsSectionProps> = (props) => (
    <ServerContextPanel {...props} section="calls" showPinnedPanel={false} />
);

export default ServerCallsSection;
