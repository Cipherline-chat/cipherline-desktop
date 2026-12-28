/**
 * The top of a Server settings page when something there is stopped: what happened, in one line, and the button that
 * allows it again. Also the "!" mark used on the server name, its menu and the settings rail.
 */
import React, { useState } from 'react';
import axios from 'axios';
import { AlertCircle } from 'lucide-react';
import { ClButton } from '../cl';
import { apiUrl } from '../../utils/apiPath';
import { refreshBlocked, type BlockedItem, type BlockedTab } from '../../utils/serverBlocked';
import { t } from '../../i18n';
import '../../styles/server-blocked.css';

export const BlockedMark: React.FC<{ label?: string }> = ({ label }) => (
    <span className="blocked-mark" data-testid="blocked-mark" {...(label ? { role: 'img', 'aria-label': label, title: label } : { 'aria-hidden': true })}>!</span>
);

function line(i: BlockedItem): string {
    switch (i.kind) {
        case 'bot_paused': return i.by_staff
            ? t('{name} was stopped by Cipherline staff. Only staff can allow it again.', { name: i.name })
            : t('{name} went over a safety limit and is stopped.', { name: i.name });
        case 'bot_timed_out': return t('{name} is timed out and can’t post.', { name: i.name });
        case 'bot_removed': return i.banned
            ? t('The trap channel banned {name}. Unban it, then add it again in Bots.', { name: i.name })
            : t('The trap channel removed {name}. Add it again to use it.', { name: i.name });
        case 'mod_frozen': return t('{name} went over a moderator limit and is stopped.', { name: i.name || t('A moderator') });
        case 'automation_paused': return t('The automation “{name}” stopped itself.', { name: i.name });
    }
}

function fix(i: BlockedItem, serverId: string): { label: string; url: string; body: object } | null {
    switch (i.kind) {
        case 'bot_paused': return i.by_staff ? null : { label: t('Allow it again'), url: apiUrl`/servers/${serverId}/apps/${i.id}/release`, body: {} };
        case 'bot_timed_out': return { label: t('End timeout'), url: apiUrl`/servers/${serverId}/members/${i.user_id ?? ''}/mute`, body: { duration_seconds: 0 } };
        case 'bot_removed': return i.banned ? { label: t('Unban'), url: apiUrl`/servers/${serverId}/members/${i.user_id ?? ''}/unban`, body: {} } : null;
        case 'mod_frozen': return { label: t('Unfreeze'), url: apiUrl`/servers/${serverId}/safety/antinuke-events/${i.id}/restore`, body: {} };
        case 'automation_paused': return { label: t('Turn back on'), url: apiUrl`/servers/${serverId}/automations/${i.id}/resume`, body: {} };
    }
}

export const BlockedNotes: React.FC<{ serverId: string; token: string | null; tab: BlockedTab | string; items: readonly BlockedItem[] }> = ({ serverId, token, tab, items }) => {
    const [busy, setBusy] = useState<string | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    const here = items.filter((i) => i.tab === tab);
    if (!here.length) return null;
    const run = async (key: string, url: string, body: object) => {
        if (!token || busy) return;
        setBusy(key); setFailed(null);
        try {
            await axios.post(url, body, { headers: { Authorization: `Bearer ${token}` } });
            await refreshBlocked(serverId, token);
        } catch { setFailed(key); } finally { setBusy(null); }
    };
    return (
        <ul className="blocked-notes custom-scrollbar" data-testid="blocked-notes">
            {here.map((i) => {
                const key = `${i.kind}:${i.id}`;
                const action = fix(i, serverId);
                return (
                    <li key={key} className="blocked-note">
                        <AlertCircle size={16} aria-hidden="true" className="blocked-note-icon" />
                        <span className="blocked-note-text">
                            {line(i)}
                            {failed === key && <span className="blocked-note-err" role="alert"> {t('That did not work. Try again.')}</span>}
                        </span>
                        {action && <ClButton size="sm" variant="ghost" disabled={!!busy || !token} onClick={() => void run(key, action.url, action.body)}>{action.label}</ClButton>}
                    </li>
                );
            })}
        </ul>
    );
};
