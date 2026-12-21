/**
 * The "Bots" group at the top of the Direct Messages list: one row per open bot DM, with the BOT tag and an unread
 * dot. Renders nothing when bots are off for this account or host, or when no bot DM is open.
 */
import React, { useEffect } from 'react';
import { appDmsUsable, listAppDmThreads, refreshAppDms, setActiveAppDm } from '../../utils/apps/appDms';
import { AppAvatar, AppTag } from './AppIdentity';
import { useActiveAppDm, useAppDmsVersion } from './useApps';
import { t } from '../../i18n';
import './apps.css';

export const AppDmList: React.FC<{ search?: string; onOpen?: (appId: string) => void }> = ({ search, onOpen }) => {
    useAppDmsVersion();
    const active = useActiveAppDm();
    const usable = appDmsUsable();
    useEffect(() => { if (usable) void refreshAppDms(); }, [usable]);
    if (!usable) return null;
    const q = (search ?? '').trim().toLowerCase();
    const rows = listAppDmThreads().filter((th) => !q || th.name.toLowerCase().includes(q));
    if (!rows.length) return null;
    return (
        <div className="app-dm-list" role="group" aria-label={t('Bots')}>
            <div className="app-dm-list-label">{t('Bots')}</div>
            {rows.map((th) => {
                const last = th.messages[th.messages.length - 1];
                const preview = !last ? t('Say hello') : last.state === 'unreadable' ? t('Message') : last.mine ? t('You: {text}', { text: last.text ?? '' }) : (typeof last.raw?.content === 'string' && last.raw.content ? last.raw.content : t('Sent a message'));
                const open = () => { setActiveAppDm(th.appId); onOpen?.(th.appId); };
                return (
                    <div
                        key={th.appId}
                        role="button"
                        tabIndex={0}
                        aria-current={active === th.appId ? 'true' : undefined}
                        className={`app-dm-item ${active === th.appId ? 'is-active' : ''}`}
                        onClick={open}
                        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } }}
                    >
                        <AppAvatar id={th.appId} name={th.name} size={36} />
                        <div className="app-dm-item-main">
                            <div className="app-dm-item-name"><span className="app-dm-item-title">{th.name}</span><AppTag kind="app" verified={th.verified} /></div>
                            <div className="app-dm-item-preview">{preview.replace(/\s+/g, ' ').slice(0, 120)}</div>
                        </div>
                        {th.unread > 0 && <span className="app-dm-unread" aria-label={t('{n} unread', { n: th.unread })}>{th.unread > 9 ? '9+' : th.unread}</span>}
                    </div>
                );
            })}
        </div>
    );
};

export default AppDmList;
