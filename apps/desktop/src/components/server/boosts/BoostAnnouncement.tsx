/**
 * "{name} boosted the server!" in chat: a card with a little launch, and how far along the server is now. The row holds
 * only who (metadata); the progress is the server's current count.
 */
import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { Rocket } from 'lucide-react';
import { boostLevel, type ServerBoosts } from '@cipherline/shared';
import { boostTier } from './BoostBadge';
import { boostProgress } from './BoostBar';
import { SERVER_BOOSTS_WINDOW_EVENT } from '../../../hooks/useServerBoosts';
import { apiUrl } from '../../../utils/apiPath';
import { openServerBoost } from './openServerBoost';
import { t } from '../../../i18n';
import './boost-badge.css';

/** One fetch per server for a screenful of these cards. */
const cache = new Map<string, { at: number; read: Promise<ServerBoosts | null> }>();
const TTL = 30_000;
function readBoosts(serverId: string, token: string): Promise<ServerBoosts | null> {
    const hit = cache.get(serverId);
    if (hit && Date.now() - hit.at < TTL) return hit.read;
    const read = axios.get<ServerBoosts>(apiUrl`/servers/${serverId}/boosts`, { headers: { Authorization: `Bearer ${token}` } })
        .then(r => r.data).catch(() => { cache.delete(serverId); return null; });
    cache.set(serverId, { at: Date.now(), read });
    return read;
}

export const BoostAnnouncement: React.FC<{ serverId: string; token: string; name: string; timeLabel?: string | null }> = ({ serverId, token, name, timeLabel }) => {
    const [data, setData] = useState<ServerBoosts | null>(null);
    useEffect(() => {
        let gone = false;
        const load = () => { void readBoosts(serverId, token).then(d => { if (!gone && d) setData(d); }); };
        const changed = (e: Event) => {
            const id = (e as CustomEvent).detail?.server_id;
            if (id && id !== serverId) return;
            cache.delete(serverId);
            load();
        };
        load();
        window.addEventListener(SERVER_BOOSTS_WINDOW_EVENT, changed);
        return () => { gone = true; window.removeEventListener(SERVER_BOOSTS_WINDOW_EVENT, changed); };
    }, [serverId, token]);

    const count = data?.boost_count ?? 0;
    const { next, filled, toward } = boostProgress(count);
    return (
        <div className="boost-news" data-tier={boostTier(boostLevel(count))} data-testid="boost-announcement">
            <span className="boost-news-art" aria-hidden="true">
                <i /><i /><i /><i /><i />
                <span className="boost-news-ship"><Rocket size={26} strokeWidth={2} /></span>
            </span>
            <span className="boost-news-body">
                <span className="boost-news-title">{t('{name} boosted the server!', { name })}</span>
                {timeLabel && <span className="boost-news-time">{timeLabel}</span>}
                {data?.enabled && (
                    <button type="button" className="boost-news-progress" data-tier={boostTier(toward)} onClick={openServerBoost}>
                        <span className="boost-bar-track"><span className="boost-bar-fill boost-news-fill" style={{ width: `${Math.round(filled * 100)}%` }} /></span>
                        <span className="boost-news-count">
                            {next === null
                                ? t('{count, plural, one {# boost} other {# boosts}}. Top level!', { count })
                                : t('{count} of {next} boosts to the next level', { count, next })}
                        </span>
                    </button>
                )}
            </span>
        </div>
    );
};
