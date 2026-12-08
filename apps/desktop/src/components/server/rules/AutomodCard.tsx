import { useState } from 'react';
import axios from 'axios';
import { ClSelect, ClToggle } from '../../cl';
import { apiUrl } from '../../../utils/apiPath';
import { setAutomodOnThisDevice } from '../../../utils/rules/automodVerifierHost';
import type { AutomodBypassAction } from '../../../utils/rules/automodVerdict';
import { SettingRow } from '../kit/ModKit';
import { automodPut, bypassOptions, saveError, statusLine, timeoutOptions, type AutomodSettingsView } from './automodCardModel';
import { useAutomodStatus } from './useAutomodStatus';
import { t } from '../../../i18n';

/**
 * Automod (moderation 5.3): a moderator's device that is open fetches each flagged message, checks its signature, decrypts it THERE and
 * re-runs the signed rules; a confirmed hit is acted on through the ordinary moderation routes. The server only routes ids. This file is the
 * Filters page's card and the Mod inbox's line; the choices and wording are in automodCardModel.ts.
 */

/** "Run automod on this device while it's open". Shared by the Filters card and the Mod inbox bar. */
export function AutomodDeviceRow({ serverId, on, onDone }: { serverId: string; on: boolean; onDone: () => void }) {
    const [busy, setBusy] = useState(false);
    const [note, setNote] = useState<string | null>(null);
    const flip = async (next: boolean) => {
        if (busy) return;
        setBusy(true); setNote(null);
        try { await setAutomodOnThisDevice(serverId, next); onDone(); }
        catch (e) { setNote(saveError(e)); }
        finally { setBusy(false); }
    };
    return (
        <>
            <SettingRow
                label={t('Run automod on this device while it’s open')}
                hint={t('This device fetches flagged messages, decrypts them here and checks them against your signed rules. Cipherline’s servers never see the text.')}
            >
                <ClToggle checked={on} disabled={busy} onChange={(v) => void flip(v)} aria-label={t('Run automod on this device')} />
            </SettingRow>
            {note && <p className="mr-status is-warn" role="alert">{note}</p>}
        </>
    );
}

export function AutomodCard({ serverId, token, isOwner }: { serverId: string; token: string | null; isOwner: boolean }) {
    const { status, reload } = useAutomodStatus(serverId, token);
    const [busy, setBusy] = useState(false);
    const [note, setNote] = useState<{ text: string; warn: boolean } | null>(null);
    if (!status) return null;
    const s = status.settings;

    const save = async (patch: Partial<AutomodSettingsView>, done: string) => {
        if (!token || busy) return;
        setBusy(true); setNote(null);
        try {
            await axios.put(apiUrl`/servers/${serverId}/safety`, automodPut(patch), { headers: { Authorization: `Bearer ${token}` } });
            setNote({ text: done, warn: false });
            await reload();
        } catch (e) { setNote({ text: saveError(e), warn: true }); }
        finally { setBusy(false); }
    };

    const bypass = bypassOptions(s.allow_kick_ban);
    return (
        <section className="ms-card" aria-labelledby="automod-card-h" data-testid="automod-card">
            <header className="ms-card-head">
                <h3 className="ms-card-h" id="automod-card-h">{t('Automod')}</h3>
            </header>
            <p className="mr-muted">
                {t('When a member’s app flags a message, an open moderator device checks it against these rules and carries out what they say. Messages that break a Block rule but were sent anyway, which an unmodified app refuses to do, get the stronger action below.')}</p>
            <p className="mr-muted" role="status" data-testid="automod-status">{statusLine(status)}</p>
            <div className="mr-rows">
                <AutomodDeviceRow serverId={serverId} on={status.enabled_here} onDone={() => void reload()} />
                <SettingRow label={t('Sent from a modified app')} hint={t('A Block rule stopped it, so an unmodified app would not have sent it.')}>
                    <ClSelect<AutomodBypassAction>
                        value={s.bypass_action} options={bypass} ariaLabel={t('What automod does to a message sent from a modified app')} disabled={busy}
                        onChange={(v) => void save({ bypass_action: v }, 'Saved.')}
                    />
                </SettingRow>
                {(s.bypass_action === 'delete_timeout' || (!s.allow_kick_ban && s.bypass_action !== 'delete')) && (
                    <SettingRow label={t('Time them out for')}>
                        <ClSelect<string>
                            value={String(s.bypass_timeout_s)} options={timeoutOptions(s.bypass_timeout_s)} ariaLabel={t('Timeout length')} disabled={busy}
                            onChange={(v) => void save({ bypass_timeout_s: Number(v) }, 'Saved.')}
                        />
                    </SettingRow>
                )}
                {isOwner ? (
                    <SettingRow label={t('Let automod kick or ban')} hint={t('Only when a rule says kick or ban, or for the choice above. Off by default. Only you can change this.')}>
                        <ClToggle checked={s.allow_kick_ban} disabled={busy} aria-label={t('Let automod kick or ban')}
                            onChange={(v) => void save({ allow_kick_ban: v }, v ? 'Automod may now kick or ban.' : 'Automod will no longer kick or ban.')} />
                    </SettingRow>
                ) : (
                    <p className="ms-row-note" data-testid="automod-kickban-readonly">
                        {(s.allow_kick_ban ? t('Automod may kick or ban. Only the server owner can change that.') : t('Automod may not kick or ban. Only the server owner can change that.'))}</p>
                )}
            </div>
            {note && <p className={`mr-status${note.warn ? ' is-warn' : ''}`} role={note.warn ? 'alert' : 'status'}>{note.text}</p>}
        </section>
    );
}

/**
 * The Mod inbox's automod line: moderators who can delete messages may run automod but cannot open Rules & filters (managers only), so the
 * switch for this device lives here too. Hidden wherever automod is not available to this person.
 */
export function AutomodInboxBar({ serverId, token }: { serverId: string; token: string | null }) {
    const { status, reload } = useAutomodStatus(serverId, token);
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState<string | null>(null);
    if (!status) return null;
    const flip = async (next: boolean) => {
        if (busy) return;
        setBusy(true); setErr(null);
        try { await setAutomodOnThisDevice(serverId, next); await reload(); }
        catch (e) { setErr(saveError(e)); }
        finally { setBusy(false); }
    };
    return (
        <div className="mi-automod" data-testid="automod-inbox-bar">
            <span className="mi-automod-text" role="status">{err ?? statusLine(status)}</span>
            <label className="mi-automod-ctl">
                <span>{t('Run automod here')}</span>
                <ClToggle checked={status.enabled_here} disabled={busy} onChange={(v) => void flip(v)} aria-label={t('Run automod on this device while it’s open')} />
            </label>
        </div>
    );
}
