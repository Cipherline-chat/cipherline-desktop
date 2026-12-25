/**
 * Settings → Privacy → Connections (contract §31.5): the apps this member allowed something, per app and server, with the
 * way to take it back. Account-wide yeses come from the server; the rest are this device's.
 */
import { useAppsClosed } from '../usable';
import React, { useCallback, useEffect, useState } from 'react';
import { ClButton, ClToggle } from '../../components/cl';
import { useAuth } from '../../contexts/AuthContext';
import { t } from '../../i18n';
import { connectionGroups, type Group, type Line } from '../abilities/connections';
import { grants } from '../abilities/grants';
import { yesWords } from '../abilities/words';
import { miniappsApi, type ServerYes } from '../api';
import { useMiniapps } from '../store';
import './connections.css';

export const ConnectionsCard: React.FC = () => {
    const { token } = useAuth();
    const closed = useAppsClosed(token);
    useMiniapps(); // re-render when a yes on this device changes
    const [server, setServer] = useState<ServerYes[] | null>(null);
    const [failed, setFailed] = useState(false);
    // No such list for this account: apps are not open to it, or the server is older than the app.
    const [none, setNone] = useState(false);
    const [busy, setBusy] = useState<string | null>(null);
    const [said, setSaid] = useState('');

    const load = useCallback(() => {
        if (!token) return;
        miniappsApi.memberYes(token)
            .then(r => { setServer(Array.isArray(r?.grants) ? r.grants : []); setFailed(false); })
            // 404 is "nothing", not an error.
            .catch(e => { setServer([]); if ((e as { status?: number })?.status === 404) setNone(true); else setFailed(true); });
    }, [token]);
    useEffect(load, [load]);

    const takeBack = async (g: Group, line: Line) => {
        const id = `${g.installId}:${line.what}`;
        setBusy(id); setSaid('');
        try {
            // Proximity is kept here and on the server: taken back in both, this device first.
            if (line.what === 'call.proximity') {
                grants.take(g.installId, line.what);
                if (token && !line.yes) await miniappsApi.withdrawMemberYes(token, g.installId, line.what).catch(() => undefined);
            }
            if (line.yes) {
                if (!token) return;
                await miniappsApi.withdrawMemberYes(token, g.installId, line.what);
                setServer(s => (s ?? []).filter(y => !(y.install_id === g.installId && y.what === line.what)));
            } else grants.take(g.installId, line.what);
            setSaid(t('Taken back from {app}.', { app: g.app }));
        } catch { setSaid(t('That did not work. Try again.')); }
        finally { setBusy(null); }
    };

    const hide = async (yes: ServerYes, hidden: boolean) => {
        if (!token) return;
        const set = (v: boolean) => setServer(s => (s ?? []).map(y => (y.install_id === yes.install_id && y.what === yes.what ? { ...y, hidden: v } : y)));
        set(hidden); setSaid('');
        // Only the switch: saying yes again would need to restate what is given.
        try { await miniappsApi.hideMemberYes(token, yes.install_id, yes.what, hidden); }
        catch { set(!hidden); setSaid(t('That did not work. Try again.')); }
    };

    if (closed) return null;
    const groups = connectionGroups(server ?? [], grants.list());
    // Then say nothing about apps at all, unless this device itself holds something to take back.
    if (none && groups.length === 0) return null;
    return (
        <div className="sd-card" data-setting="connections">
            <h3>{t('Connections')}</h3>
            <p className="sd-sub">{t('What you allowed apps in your servers. Take anything back here; the app asks again if it needs it.')}</p>
            {failed && (
                <p className="mapp-conn-note" role="alert">
                    {t('Could not load what follows your account.')}{' '}
                    <ClButton size="sm" variant="ghost" onClick={load}>{t('Try again')}</ClButton>
                </p>
            )}
            {server === null ? <p className="mapp-conn-note" role="status">{t('Loading')}</p>
                : groups.length === 0 ? !failed && <p className="mapp-conn-note">{t('You have not allowed any app anything yet.')}</p>
                : (
                    <ul className="mapp-conn-list">
                        {groups.map(g => (
                            <li key={g.installId} className="mapp-conn-app">
                                <div className="mapp-conn-name">{g.server ? t('{app}, in {server}', { app: g.app, server: g.server }) : g.app}</div>
                                <ul className="mapp-conn-lines">
                                    {g.lines.map(line => (
                                        <li key={line.what} className="mapp-conn-line">
                                            <span className="mapp-conn-what">{yesWords(line.what)}</span>
                                            {line.yes && line.what.startsWith('account.') && (
                                                <label className="mapp-conn-hide">
                                                    <span>{t('Don\'t show me')}</span>
                                                    <ClToggle checked={line.yes.hidden} onChange={v => void hide(line.yes!, v)}
                                                        aria-label={t('Don\'t show me in {app}', { app: g.app })} />
                                                </label>
                                            )}
                                            <ClButton size="sm" variant="ghost" disabled={busy === `${g.installId}:${line.what}`} onClick={() => void takeBack(g, line)}
                                                ariaLabel={t('Take back from {app}: {what}', { app: g.app, what: yesWords(line.what) })}>
                                                {t('Take back')}
                                            </ClButton>
                                        </li>
                                    ))}
                                </ul>
                            </li>
                        ))}
                    </ul>
                )}
            <p className="mapp-conn-said" role="status" aria-live="polite">{said}</p>
        </div>
    );
};
