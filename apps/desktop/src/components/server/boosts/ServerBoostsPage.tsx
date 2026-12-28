/** Server Settings -> Boosts: where the server stands now, and the timeline of what more boosts give. */
import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { apiErrorMessage, formatBytes } from '@cipherline/shared';
import { ClButton, ClSelect } from '../../cl';
import { apiUrl } from '../../../utils/apiPath';
import { useServerBoosts } from '../../../hooks/useServerBoosts';
import { BoostBadge } from './BoostBadge';
import { BoostTimeline } from './BoostTimeline';
import { MyBoostsHere } from './MyBoostsHere';
import { ServerBoostDialog } from './ServerBoostDialog';
import { t } from '../../../i18n';

export const ServerBoostsPage: React.FC<{ serverId: string; serverName: string; token: string }> = ({ serverId, serverName, token }) => {
    const { data, failed, reload } = useServerBoosts(serverId, token);
    const [open, setOpen] = useState(false);
    const [channels, setChannels] = useState<Array<{ channel_id: string; name: string }>>([]);
    const [error, setError] = useState<string | null>(null);
    const headers = { Authorization: `Bearer ${token}` };
    useEffect(() => {
        let gone = false;
        axios.get<Array<{ channel_id: string; name: string; kind: string }>>(apiUrl`/servers/${serverId}/channels`, { headers: { Authorization: `Bearer ${token}` } })
            .then(r => { if (!gone) setChannels((r.data ?? []).filter(c => c.kind === 'text')); })
            .catch(() => { /* the picker just stays on the welcome channel */ });
        return () => { gone = true; };
    }, [serverId, token]);
    const pick = async (id: string) => {
        setError(null);
        try {
            await axios.put(apiUrl`/servers/${serverId}/boosts/channel`, { channel_id: id || null }, { headers });
            reload();
        } catch (e) {
            setError(apiErrorMessage(e, t('That did not work. Try again.')));
        }
    };

    if (!data && failed) {
        return (
            <div className="flex flex-wrap items-center gap-3" role="alert">
                <p className="text-[13px] text-cl-muted m-0">{t('Could not load. Check your connection and try again.')}</p>
                <ClButton size="sm" onClick={reload}>{t('Try again')}</ClButton>
            </div>
        );
    }
    if (!data) return <p className="text-[13px] text-cl-muted">{t('Loading…')}</p>;
    const count = data.boost_count;
    const next = data.next_level_at;
    return (
        <div className="space-y-4">
            <div className="dock-card rounded-[14px] border border-cl-border/40 bg-cl-surface/40 p-5 flex flex-wrap items-center gap-4">
                <div className="flex-1 min-w-[220px]">
                    <div className="flex items-center gap-2 text-[18px] font-semibold text-cl-text">
                        {t('{count, plural, one {# boost} other {# boosts}}', { count })}
                        <BoostBadge count={count} />
                    </div>
                    <p className="text-[13px] text-cl-muted mt-1">
                        {next === null
                            ? t('This server has reached the top level.')
                            : t('{count, plural, one {# more boost reaches the next level.} other {# more boosts reach the next level.}}', { count: next - count })}
                    </p>
                    <p className="text-[13px] text-cl-text mt-2">
                        {data.app_limit === null
                            ? t('{used} apps, no limit', { used: data.apps_used })
                            : t('Apps: {used} of {limit}', { used: data.apps_used, limit: data.app_limit })}
                        {' · '}{t('Storage limit: {size}', { size: formatBytes(data.storage_limit_bytes) })}
                    </p>
                </div>
                <ClButton size="sm" onClick={() => setOpen(true)}>{t('Boost server')}</ClButton>
                {data.my_count > 0 && <div className="w-full"><MyBoostsHere serverId={serverId} token={token} data={data} onChanged={reload} /></div>}
            </div>
            <div className="dock-card rounded-[14px] border border-cl-border/40 bg-cl-surface/40 p-5">
                <BoostTimeline count={count} />
            </div>
            <div className="dock-card rounded-[14px] border border-cl-border/40 bg-cl-surface/40 p-5" data-testid="boost-channel">
                <p className="text-[13px] font-semibold text-cl-text">{t('Boost messages')}</p>
                <p className="text-[12px] text-cl-muted mb-3">{t('Where "boosted the server" is posted when someone adds a boost.')}</p>
                <ClSelect
                    options={[{ value: '', label: t('Same as welcome messages') }, ...channels.map(c => ({ value: c.channel_id, label: `#${c.name}` }))]}
                    value={data.announce_channel_id ?? ''}
                    onChange={v => void pick(v)}
                    style={{ width: '100%' }}
                />
                {error && <div className="dlg-error" role="alert">{error}</div>}
            </div>
            {open && <ServerBoostDialog serverId={serverId} serverName={serverName} token={token} onClose={() => { setOpen(false); reload(); }} />}
        </div>
    );
};
