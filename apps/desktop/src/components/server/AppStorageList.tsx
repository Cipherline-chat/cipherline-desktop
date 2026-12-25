/**
 * AppStorageList — Server Settings → Storage, "By app": what each installed app holds, biggest first.
 * The total comes from the quota (`apps_bytes`); this only names it. Installs the caller cannot see are
 * not listed, and nothing is shown if the apps API does not answer.
 */
import React, { useEffect, useState } from 'react';
import { Blocks } from 'lucide-react';
import { formatBytes } from '@cipherline/shared';
import { loadAppStorage, type AppStorageRow } from './appStorage';
import { t } from '../../i18n';

export const AppStorageRows: React.FC<{ rows: AppStorageRow[] }> = ({ rows }) => {
    if (rows.length === 0) return null;
    return (
        <div className="space-y-1">
            <p className="text-[10px] font-mono font-semibold uppercase tracking-widest text-cl-faint pb-1">
                {t('By app')}</p>
            <ul className="space-y-1">
                {rows.map(r => (
                    <li key={r.id} className="flex items-center gap-2 rounded-lg bg-white/[0.03] border border-cl-border/30 px-3 py-2">
                        <Blocks size={13} className="text-cl-faint shrink-0" aria-hidden="true" />
                        <span className="flex-1 min-w-0 truncate text-[13px] text-white/80 font-medium">{r.name}</span>
                        <span className="shrink-0 text-[11px] text-cl-muted font-mono tabular-nums">{formatBytes(r.bytes)}</span>
                    </li>
                ))}
            </ul>
            <p className="text-[10px] text-cl-faint leading-snug">
                {t('To free space, open Apps in these settings and clear an app\'s data or remove the app.')}</p>
        </div>
    );
};

export const AppStorageList: React.FC<{ serverId: string; token: string; refreshKey?: number }> = ({ serverId, token, refreshKey = 0 }) => {
    const [loaded, setLoaded] = useState<{ serverId: string; rows: AppStorageRow[] } | null>(null);
    useEffect(() => {
        let live = true;
        loadAppStorage(token, serverId).then(
            rows => { if (live) setLoaded({ serverId, rows }); },
            () => { /* the total still shows above */ },
        );
        return () => { live = false; };
    }, [token, serverId, refreshKey]);
    return <AppStorageRows rows={loaded?.serverId === serverId ? loaded.rows : []} />;
};
