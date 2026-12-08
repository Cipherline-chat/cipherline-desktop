import React from 'react';
import { ClSegment } from '../../cl';
import { ActivityHeatmapTab } from './ActivityHeatmapTab';
import { LeaderboardSettingsTab } from '../community/LeaderboardSettingsTab';
import { t } from '../../../i18n';

/**
 * Server Settings → Community → "Insights & activity" (owner 2026-12-06: merge Insights with the leaderboard settings).
 * One page, two views picked at the top: "When people are active" (the aggregate heatmap) and "Leaderboard & levels"
 * (activity counting, the members' leaderboard, level roles). Each view keeps its own gate (`insightsSections`): someone who
 * can use only one half sees only that half, with no switch. UX only; the API checks every read and write.
 */
export type InsightsView = 'activity' | 'leaderboard';

export interface InsightsActivityTabProps {
    server: { server_id: string; name?: string };
    token: string | null;
    myPermissions: bigint;
    sections: { activity: boolean; leaderboard: boolean };
    view: InsightsView;
    onViewChange: (v: InsightsView) => void;
}

export const InsightsActivityTab: React.FC<InsightsActivityTabProps> = ({ server, token, myPermissions, sections, view, onViewChange }) => {
    const both = sections.activity && sections.leaderboard;
    // A view the viewer may not use falls back to the one they may.
    const shown: InsightsView = view === 'leaderboard' ? (sections.leaderboard ? 'leaderboard' : 'activity') : (sections.activity ? 'activity' : 'leaderboard');
    return (
        <div className="ins-page" data-testid="insights-page" data-view={shown}>
            {both && (
                <div className="ins-switch" role="group" aria-label={t('What to show')} data-testid="insights-switch">
                    <ClSegment<InsightsView>
                        options={[{ value: 'activity', label: t('When people are active') }, { value: 'leaderboard', label: t('Leaderboard & levels') }]}
                        value={shown}
                        onChange={onViewChange}
                    />
                </div>
            )}
            {shown === 'activity'
                ? <ActivityHeatmapTab server={server} token={token} />
                : <LeaderboardSettingsTab server={server} token={token} myPermissions={myPermissions} embedded />}
        </div>
    );
};

export default InsightsActivityTab;
