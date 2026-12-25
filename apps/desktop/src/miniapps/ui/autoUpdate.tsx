/**
 * Automatic app updates (contract §29): the switch on Server Settings → Apps, the line in an app's row that says what
 * arrived by itself, and the app's own choice in App settings.
 */
import React, { useId, useState } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import { ClButton, ClConfirm, ClSelect, ClToggle } from '../../components/cl';
import { intlLocale, t } from '../../i18n';
import type { AppUpdateMode, AppUpdateRow } from '../api';
import { capabilityRows } from './consent';
import type { AppUpdates } from './useAppUpdates';
import { platformChangeWords } from '../platforms';

export const UpdatesSwitchCard: React.FC<{ updates: AppUpdates }> = ({ updates }) => {
    const { view, unavailable, loadFailed, saving, saveFailed, setServer, reload } = updates;
    const [confirming, setConfirming] = useState(false);
    const titleId = useId();
    const descId = useId();
    if (unavailable) return null;
    const waiting = view?.waiting_count ?? 0;
    const flip = (on: boolean) => { if (on && waiting > 0) setConfirming(true); else void setServer(on); };
    return (
        <section className="mapp-unrev-card mapp-upd-card" aria-labelledby={titleId}>
            <RefreshCw size={18} className="mapp-unrev-card-ic" aria-hidden="true" />
            <div className="mapp-unrev-card-main">
                <h3 className="mapp-unrev-card-title" id={titleId}>{t('Update apps automatically')}</h3>
                <p className="mapp-unrev-card-body" id={descId}>
                    {t('Apps made by Cipherline update as soon as a new version is out, also when it adds new abilities. Apps by others that Cipherline reviewed update only when they ask for nothing new. Apps Cipherline hasn\'t reviewed never update by themselves.')}
                </p>
                <p className="mapp-unrev-card-foot" role="status">
                    {!view ? null : view.auto_update
                        ? t('Every update is written to the audit log. You can set one app differently in its app settings.')
                        : waiting > 0
                            ? t('{count, plural, one {# update is waiting. Turning this on installs it now.} other {# updates are waiting. Turning this on installs them now.}}', { count: waiting })
                            : t('While this is off, only Cipherline app updates that ask for nothing new arrive by themselves.')}
                </p>
                {loadFailed && !view && (
                    <div className="dlg-error" role="alert" style={{ margin: '6px 0 0' }}>
                        {t('This setting could not be loaded.')} <ClButton size="sm" variant="ghost" onClick={reload}>{t('Try again')}</ClButton>
                    </div>
                )}
                {saveFailed && <div className="dlg-error" role="alert" style={{ margin: '6px 0 0' }}>{t('That did not save. Try again.')}</div>}
            </div>
            <div className="mapp-unrev-card-switch">
                {saving && <Loader2 size={14} className="app-spin mapp-upd-saving" aria-label={t('Saving…')} />}
                {!view ? (!loadFailed && <Loader2 size={16} className="app-spin" aria-label={t('Loading')} />)
                    : <ClToggle checked={view.auto_update} onChange={flip} aria-label={t('Update apps automatically')} aria-describedby={descId} />}
            </div>
            <ClConfirm
                open={confirming} onClose={() => setConfirming(false)}
                title={t('Turn on automatic updates?')}
                message={t('{count, plural, one {# update is waiting and installs now.} other {# updates are waiting and install now.}} Some may add new abilities.', { count: waiting })}
                confirmLabel={t('Turn on')} cancelLabel={t('Cancel')}
                onConfirm={() => { setConfirming(false); void setServer(true); }}
            />
        </section>
    );
};

const shortDate = (iso: string) => new Date(iso).toLocaleDateString(intlLocale(), { month: 'short', day: 'numeric' });

/** What the last automatic update brought, in words. */
function addedWords(last: NonNullable<AppUpdateRow['last']>, appName: string): string[] {
    return [
        ...capabilityRows(last.added.capabilities, appName).map(r => r.label),
        ...last.added.actions.map(a => (a.default === 'everyone' ? t('New permission: {label} (everyone)', { label: a.label })
            : a.default === 'managers' ? t('New permission: {label} (app managers)', { label: a.label })
                : t('New permission: {label} (nobody yet)', { label: a.label }))),
        ...last.added.domains.map(d => t('Reaches {site}', { site: d })),
    ];
}

/** "Updated to 2.1.0 automatically on Dec 24", with what is new and a way to the permissions. */
export const UpdatedLine: React.FC<{ last: NonNullable<AppUpdateRow['last']>; appName: string; onReview?: () => void }> = ({ last, appName, onReview }) => {
    const added = addedWords(last, appName);
    return (
        <div className="mapp-upd-line">
            <RefreshCw size={13} aria-hidden="true" />
            <div className="mapp-upd-line-text">
                <span>{t('Updated from {from} to {v} automatically on {date}.', { from: last.from, v: last.version, date: shortDate(last.at) })}</span>
                {last.added.chat && <span>{' '}{last.added.chat === 'added' ? t('It adds a chat.') : t('It removes its chat. Old messages are kept.')}</span>}
                {last.added.platforms && <span>{' '}{platformChangeWords(last.added.platforms)}</span>}
                {added.length > 0 && (
                    <>
                        <span className="mapp-upd-new">{t('New:')}</span>
                        <ul>{added.map(a => <li key={a}>{a}</li>)}</ul>
                    </>
                )}
            </div>
            {added.length > 0 && onReview && (
                <ClButton size="sm" variant="ghost" onClick={onReview} ariaLabel={t('Review permissions for {app}', { app: appName })}>{t('Permissions')}</ClButton>
            )}
        </div>
    );
};

/** App settings → Overview: this app's own choice. Saves at once. */
export const UpdateModeRow: React.FC<{ updates: AppUpdates; row: AppUpdateRow; appName: string }> = ({ updates, row, appName }) => {
    const server = updates.view?.auto_update === true;
    const never = row.origin === 'unreviewed';
    const value: AppUpdateMode = never ? 'never' : row.mode;
    const help = never ? t('Cipherline has not reviewed this app, so it never updates by itself.')
        : value === 'never' ? t('It stays on its version until somebody here approves an update.')
            : value === 'always' || server
                ? (row.origin === 'reviewed' ? t('Versions that ask for nothing new install by themselves. Others wait for your yes.')
                    : t('New versions install by themselves, also ones with new abilities.'))
                : t('Versions that ask for more wait for your yes.');
    return (
        <div className="mapp-admin-row">
            <div className="mapp-admin-row-text">
                <div className="mapp-admin-row-label">{t('Automatic updates')}</div>
                <div className="app-card-sub">{help}</div>
                {updates.saveFailed && <div className="app-card-sub text-cl-flash-text" role="alert">{t('That did not save. Try again.')}</div>}
            </div>
            <ClSelect<AppUpdateMode> ariaLabel={t('Automatic updates for {app}', { app: appName })} value={value} disabled={never || updates.saving}
                onChange={(m) => void updates.setMode(row.install_id, m)}
                options={[
                    { value: 'follow', label: server ? t('Follow server (on)') : t('Follow server (off)') },
                    { value: 'always', label: t('Always') },
                    { value: 'never', label: t('Never') },
                ]} />
        </div>
    );
};
