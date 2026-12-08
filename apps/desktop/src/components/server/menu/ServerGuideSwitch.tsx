import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { ClToggle } from '../../cl';
import { useToast } from '../../../contexts/ToastContext';
import { apiUrl } from '../../../utils/apiPath';
import { guideIsOn } from './serverGuideModel';
import type { ServerInfo } from '../../../hooks/useServers';
import { t } from '../../../i18n';

/**
 * The Server guide's on/off switch (owner 2026-12-06, "server guide should be optional"). It acts at once: PATCH /servers/:id
 * {guide_enabled}, the same call Server Settings → Overview uses; the server checks Manage Server, audits it, and sends server:updated
 * so every member's menu follows. Optimistic, rolled back with a toast when the server refuses. Off = members no longer get
 * "Server guide" in the server menu (see `guideInMenu`); nothing in the guide is deleted, so turning it back on restores it as it was.
 */
export const ServerGuideSwitch: React.FC<{ server: ServerInfo; token: string | null; onChange?: (on: boolean) => void }> = ({ server, token, onChange }) => {
    const toast = useToast();
    const fromServer = guideIsOn(server);
    const [on, setOn] = useState(fromServer);
    const [busy, setBusy] = useState(false);
    // A change from elsewhere (another manager, server:updated) wins over what this switch last showed.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- mirror the server's value when it changes
    useEffect(() => { setOn(fromServer); }, [fromServer]);

    const flip = async (next: boolean) => {
        if (busy || !token) return;
        setOn(next); setBusy(true);
        try {
            await axios.patch(apiUrl`/servers/${server.server_id}`, { guide_enabled: next }, { headers: { Authorization: `Bearer ${token}` } });
            onChange?.(next);
            toast.push({ kind: 'success', message: next ? t('Server guide is on.') : t('Server guide is off. Members no longer see it in the server menu.') });
        } catch (e) {
            setOn(!next);
            const msg = (e as { response?: { data?: { message?: unknown } } })?.response?.data?.message;
            toast.push({ kind: 'error', message: typeof msg === 'string' ? msg : t('Could not change the Server guide. Try again.') });
        } finally { setBusy(false); }
    };

    return (
        <div className="spg-switch" data-testid="guide-switch">
            <div className="spg-switch-text">
                <span className="spg-switch-title" id="spg-switch-title">{t('Show the Server guide')}</span>
                <span className="spg-mini" id="spg-switch-note">
                    {(on ? t('Members find it in the server menu.') : t('Off: members don’t see it in the server menu. Nothing is deleted.'))}
                </span>
            </div>
            <ClToggle checked={on} disabled={busy || !token} onChange={v => void flip(v)} aria-label={t('Show the Server guide')} aria-describedby="spg-switch-note" />
        </div>
    );
};

export default ServerGuideSwitch;
