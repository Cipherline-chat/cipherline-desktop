import React, { useCallback, useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { apiUrl } from '../../../utils/apiPath';
import { KitNote, PageHeader } from '../kit/ModKit';
import { HelpButton, Skeleton } from '../safety/parts';
import { useRolesAndChannels, type ServerRef } from './communityParts';
import { canManageAutomationsClient } from './automationsModel';
import { ActivityPanel } from './ActivityPanel';
import { DEFAULT_VIEW, mapSettingsError, normaliseView, type SettingsView } from './welcomeModel';
import '../../../styles/mod-kit.css';
import '../../../styles/mod-community.css';
import '../../../styles/leaderboard.css';
import { t } from '../../../i18n';

/**
 * The "Leaderboard & levels" view of Server Settings → Insights & activity (owner 2026-12-06: the leaderboard did not belong under
 * Welcome & roles, and sits with Insights). Also usable as a page of its own (`embedded` false draws its own header).
 * Three cards, in the order they depend on each other: Count activity, Leaderboard (shown to members or not, with a preview of the
 * top three), Level roles. The page reads `GET automation-settings` for the activity section; ActivityPanel owns every save.
 * UX only: the API checks Manage Server (automation settings) on every write, and the member routes check membership.
 */
export interface LeaderboardSettingsTabProps {
    server: ServerRef;
    token: string | null;
    myPermissions: bigint;
    /** Inside Insights & activity: the settings dock draws the title and help, so no page header here. */
    embedded?: boolean;
}

type Phase = 'loading' | 'ready' | 'error' | 'pending' | 'limited';

const LEADERBOARD_HELP = {
    get title() { return t('How the leaderboard and levels work'); },
    lines: [
        'Counting is off until you turn it on. Members get a one-time notice, and each member can opt out from their own Leaderboard page.',
        'Only totals are kept per member: messages, hours in voice and days active. Never message text, times or channels.',
        'The leaderboard is hidden until you show it. Members open it from the server name menu, and can rank it by messages, voice or active days.',
        'Level roles hand out a role when someone reaches a number. Roles with powerful permissions are never offered.',
    ],
};

export const LeaderboardSettingsTab: React.FC<LeaderboardSettingsTabProps> = ({ server, token, myPermissions, embedded = false }) => {
    const serverId = server.server_id;
    const canEdit = canManageAutomationsClient(myPermissions);
    const headers = useMemo(() => ({ Authorization: `Bearer ${token}` }), [token]);
    const { roles, channels, error: lookupError, reload: reloadLookup } = useRolesAndChannels(serverId, token, true);
    const [phase, setPhase] = useState<Phase>(canEdit ? 'loading' : 'limited');
    const [view, setView] = useState<SettingsView>(DEFAULT_VIEW);

    const load = useCallback(async () => {
        if (!token || !canEdit) return;
        setPhase(p => (p === 'ready' ? p : 'loading'));
        try {
            const r = await axios.get<Partial<SettingsView>>(apiUrl`/servers/${serverId}/automation-settings`, { headers });
            if (r.data?.pending_migration) { setPhase('pending'); return; }
            setView(normaliseView(r.data));
            setPhase('ready');
        } catch (e) {
            const k = mapSettingsError(e).kind;
            setPhase(k === 'forbidden' ? 'limited' : k === 'pending' ? 'pending' : 'error');
        }
    }, [token, canEdit, serverId, headers]);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read on mount / server change
    useEffect(() => { void load(); }, [load]);

    return (
        <div className="mcm" data-testid="lbs-page">
            {!embedded && <PageHeader title={t('Leaderboard & levels')} subtitle={t('Count activity, show members a leaderboard, and give roles as people reach milestones.')} actions={<HelpButton title={LEADERBOARD_HELP.title} lines={LEADERBOARD_HELP.lines} />} />}
            {phase === 'loading' && <Skeleton rows={4} label={t('Loading leaderboard settings')} />}
            {phase === 'error' && <KitNote tone="blocked" action={<button type="button" className="mk-link is-strong" onClick={() => void load()}>{t('Retry')}</button>}><span role="alert" data-testid="lbs-error">{t('Leaderboard settings did not load.')}</span></KitNote>}
            {phase === 'pending' && <KitNote tone="info"><span data-testid="lbs-pending">{t('Activity counting isn\'t switched on for this server yet. Nothing here can be saved until the server is updated.')}</span></KitNote>}
            {phase === 'limited' && <KitNote tone="info"><span data-testid="lbs-limited">{t('The leaderboard and level roles are set by the people who manage this server.')}</span></KitNote>}
            {phase === 'ready' && lookupError && <KitNote tone="caution" action={<button type="button" className="mk-link is-strong" onClick={() => void reloadLookup()}>{t('Retry')}</button>}>{t('Roles and channels did not load, so names may show as "a deleted role".')}</KitNote>}
            {phase === 'ready' && (
                <ActivityPanel server={server} token={token} roles={roles ?? []} channels={channels ?? []} view={view.activity} canEdit={canEdit} onChanged={() => void load()} />
            )}
        </div>
    );
};

export default LeaderboardSettingsTab;
