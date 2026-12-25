/**
 * ServerCallsSection — goes around a server's channel list and gives the call rows in it (calls/CallChannelRow.tsx) their
 * data, actions, menus and dialogs. Until 2026-12-24 this drew a separate "Calls" block at the end of the list; now calls
 * are rows like any other and sit wherever the server's managers put them.
 *
 * The work is done by ServerContextPanel with `section="calls"`: a person in a call shares the member menu, the moderation
 * actions and the dialogs with the member list, so one implementation serves both.
 */
import React from 'react';
import { ServerContextPanel, type ServerContextPanelProps } from './ServerContextPanel';

/** The panel's props (the Dashboard builds one set for both places); the panel-only ones are overridden here. */
export type ServerCallsSectionProps = ServerContextPanelProps;

export const ServerCallsSection: React.FC<ServerCallsSectionProps> = (props) => (
    <ServerContextPanel {...props} section="calls" showPinnedPanel={false} />
);

export default ServerCallsSection;
