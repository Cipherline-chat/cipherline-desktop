import { useEffect, useState } from 'react';
import axios from 'axios';
import { apiUrl } from '../../../utils/apiPath';
import { MOD_COPY_CHIP_TEXT } from '../../../utils/modLogCopy';
import { KitNote } from '../kit/ModKit';
import { coverageSummary, readModCopy } from '../audit/modCopySettings';
import { tx } from '../../../i18n';

/**
 * The Rules screen says it too (owner decision D4: no silent logging). When the owner has turned on "Keep a copy of messages moderators
 * remove", this note sits at the top of Rules & filters so nobody editing the rules can miss that the server keeps one, for how long, and where.
 * Quiet (renders nothing) while it is off, while loading, and when the setting cannot be read.
 */
export function ModCopyRulesNote({ serverId, token }: { serverId: string; token: string | null }) {
    const [days, setDays] = useState<number | null>(null);
    const [where, setWhere] = useState('');
    useEffect(() => {
        if (!token) return;
        let live = true;
        axios.get(apiUrl`/servers/${serverId}/automation-settings`, { headers: { Authorization: `Bearer ${token}` } })
            .then(r => {
                if (!live) return;
                const s = readModCopy((r.data as { mod_log_copy?: unknown })?.mod_log_copy);
                setDays(s.enabled ? s.retention_days : null);
                setWhere(s.enabled ? coverageSummary(s, () => 'a named channel') : '');
            })
            .catch(() => { if (live) setDays(null); });
        return () => { live = false; };
    }, [serverId, token]);
    if (days === null) return null;
    return (
        <KitNote>
            <span data-testid="rules-mod-copy-note">{tx('<strong>{MOD_COPY_CHIP_TEXT}.</strong> They are kept encrypted in your log channel for {days} days. {where} Change it under Audit log, Removed messages.', { MOD_COPY_CHIP_TEXT, days, where }, { strong: (chunks) => <strong>{chunks}</strong> })}</span>
        </KitNote>
    );
}
