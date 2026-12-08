/* eslint-disable -- visual harness, not shipped */
import React from 'react';
import { InsightsActivityTab } from '../src/components/server/insights/InsightsActivityTab';
import { MemberActivityCard } from '../src/components/server/community/MemberActivityCard';
import { ServerPageShell } from '../src/components/server/menu/ServerPageShell';
import { SERVER_PAGE_TITLE } from '../src/components/server/menu/serverPages';

export const Settings: React.FC<any> = ({ server, token, myPermissions, sections, initialView }) => {
    const [view, setView] = React.useState(initialView ?? 'leaderboard');
    return <InsightsActivityTab server={server} token={token} myPermissions={myPermissions} sections={sections} view={view} onViewChange={setView} />;
};
export const Member: React.FC<any> = ({ server, token, userId }) => (
    <ServerPageShell open server={server} token={token} title={SERVER_PAGE_TITLE.activity} pageKey="activity" onClose={() => {}} testId="server-page-activity">
        <MemberActivityCard server={{ server_id: server.server_id, name: server.name }} token={token} userId={userId} />
    </ServerPageShell>
);
