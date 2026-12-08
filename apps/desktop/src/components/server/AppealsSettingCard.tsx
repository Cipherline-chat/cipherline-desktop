import { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import { LifeBuoy } from 'lucide-react';
import { Permissions, hasPermission } from '@cipherline/shared';
import { ClToggle } from '../cl';
import { apiUrl } from '../../utils/apiPath';
import { SAFETY_CHANGED_EVENT } from '../../utils/safety';
import { ensureDropBoxReady } from '../../utils/modAppeals/modInboxKeys';
import { realKeyIo } from '../../utils/modAppeals/realKeyIo';
import { resetModSettingsCache } from './moderate/useModSettings';
import { SettingRow } from './kit/ModKit';
import { t } from '../../i18n';

/**
 * Server Settings -> Moderation -> "Appeals": the per-server switch (docs/plans/mod-ux-build3c-api.md). Off by default. Turning it on also gets
 * THIS device's drop box ready (the hidden moderators-only key channel, and its public key published), so the first appeal can be sealed. The
 * switch rides `PUT servers/:sid/safety { mod: { mod_settings: { appeals } } }` (MANAGE_SERVER, the `safetyConfig` bucket). Shown only to people who
 * may change it; everyone else's Moderation tab is exactly as before.
 */
export function AppealsSettingCard({ serverId, token, myPermissions, isOwner, embedded = false }: {
    serverId: string; token: string | null; myPermissions: bigint; isOwner: boolean;
    /** Drawn as one row of a settings group (Safety -> Logs & appeals) instead of a card of its own. */
    embedded?: boolean;
}) {
    const canEdit = isOwner || hasPermission(myPermissions, Permissions.ADMINISTRATOR) || hasPermission(myPermissions, Permissions.MANAGE_SERVER);
    const [on, setOn] = useState<boolean | null>(null);
    const [busy, setBusy] = useState(false);
    const [note, setNote] = useState<string | null>(null);

    const load = useCallback(async () => {
        if (!token) return;
        try {
            const r = await axios.get(apiUrl`/servers/${serverId}/mod-settings`, { headers: { Authorization: `Bearer ${token}` } });
            setOn(r.data?.appeals === true);
        } catch { setOn(null); }
    }, [serverId, token]);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read the current value once per server
    useEffect(() => { void load(); }, [load]);

    if (!canEdit || on === null) return null;

    const flip = async (next: boolean) => {
        if (!token || busy) return;
        setBusy(true); setNote(null);
        try {
            await axios.put(apiUrl`/servers/${serverId}/safety`, { mod: { mod_settings: { appeals: next } } }, { headers: { Authorization: `Bearer ${token}` } });
            setOn(next);
            resetModSettingsCache(serverId);
            window.dispatchEvent(new CustomEvent(SAFETY_CHANGED_EVENT, { detail: { server_id: serverId } }));
            if (next) {
                const r = await ensureDropBoxReady(realKeyIo(serverId, token));
                setNote(r.ok ? t('Appeals are on. This device is ready to receive them.') : r.reason === 'syncing'
                    ? t('Appeals are on. This device is still receiving the moderators’ key; open the Moderation inbox in a moment and it finishes.')
                    : t('Appeals are on, but the private inbox isn’t ready yet. Open the Moderation inbox to finish setting it up.'));
            }
        } catch {
            setNote(t('Couldn’t save that. Nothing changed.'));
        } finally { setBusy(false); }
    };

    if (embedded) {
        return (
            <div data-testid="mod-appeals-setting">
                <SettingRow label={t('Members can appeal bans and timeouts')} hint={t('One appeal per case, at most every 30 days. Sealed on their device so only your moderators can read it, not Cipherline. You answer from the Moderation inbox.')}>
                    <ClToggle checked={on} onChange={(v) => void flip(v)} disabled={busy} aria-label={t('Let members appeal bans and timeouts')} />
                </SettingRow>
                {note && <p className="ms-row-note" role="status">{note}</p>}
            </div>
        );
    }
    return (
        <section className="dock-card rounded-[14px] border border-cl-border/40 bg-cl-surface/40 p-4 space-y-3" aria-labelledby="mod-appeals-h" data-testid="mod-appeals-setting">
            <div className="flex items-center gap-2">
                <LifeBuoy size={16} aria-hidden="true" />
                <h3 id="mod-appeals-h" className="text-sm font-semibold text-cl-text flex-1">{t('Appeals')}</h3>
                <ClToggle checked={on} onChange={(v) => void flip(v)} disabled={busy} aria-label={t('Let members appeal bans and timeouts')} />
            </div>
            <p className="text-xs text-cl-faint">
                {t('Members who were banned or timed out can send one appeal per case, once every 30 days. It is sealed on their device to your moderators: only people who can moderate can read it, and Cipherline can’t. You answer from the Moderation inbox.')}</p>
            {note && <p className="text-xs text-cl-muted" role="status">{note}</p>}
        </section>
    );
}
