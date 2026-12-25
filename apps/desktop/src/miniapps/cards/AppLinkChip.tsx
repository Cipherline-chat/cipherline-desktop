/**
 * An app link pasted into any channel or DM (contract §9.5): `https://cipherline.chat/app/<install>#o=…&t=…`, drawn
 * as a chip from its own fragment on this device. Nothing is fetched to draw it, and nothing opens until the member
 * clicks Open; then it behaves exactly like a card's button (the app gets the payload as an `open` event).
 *
 * Whether the member may open it is the API's answer to `/installs/:id/me` (Use, the channel visible): any refusal,
 * or an app in a server this member has not got, says "You can't open this app".
 */
import React, { useState } from 'react';
import { ArrowRight, Loader2 } from 'lucide-react';
import { Miniapps } from '@cipherline/shared';
import { mentionsLinks } from '../mentions/host';
import { AppTile, MiniAppTag } from '../ui/AppIdentity';
import { miniappDisplayName } from './MiniappCardView';
import { openAppLink } from './openAppLink';
import { RoomInviteCard } from './RoomInviteCard';
import { useTooSoon } from './cardPress';
import { roomInviteOf } from './roomStore';
import { useToast } from '../../contexts/ToastContext';
import { appLinkInText, shortLinkAnchorProps, shortenLinkText } from '../../utils/formatting/linkDisplay';
import { t } from '../../i18n';
import { installRunsHere } from '../platforms';
import { useAppsClosed } from '../usable';
import '../ui/miniapps.css';

export const AppLinkChip: React.FC<{ url: string; token: string | null; currentServerId: string | null }> = ({ url, token, currentServerId }) => {
    const link = Miniapps.parseAppLink(url);
    const [state, setState] = useState<'idle' | 'checking' | 'no'>('idle');
    const tooSoon = useTooSoon();
    const closed = useAppsClosed(token);
    if (!link) return null;
    if (closed) return <div className="mapp-card mapp-card--bad" data-testid="mapp-applink-closed">{t('Apps are not available.')}</div>;
    const where = mentionsLinks()?.findApp?.(link.installId) ?? null;
    const app = where ? miniappDisplayName(where.appId, where.name) : t('App');
    const appName = where && app === t('App') ? where.name : app;
    const invite = roomInviteOf(link.payload);
    if (invite && where) {
        return <RoomInviteCard installId={link.installId} appId={where.appId} appName={appName} invite={invite} serverId={where.serverId} serverName={where.serverId === currentServerId ? null : where.serverName} title={link.title} />;
    }
    const open = async () => {
        if (state === 'checking' || tooSoon()) return;
        if (!where || !token) { setState('no'); return; }
        setState('checking');
        setState(await openAppLink(link, token) ? 'idle' : 'no');
    };
    return (
        <div className="mapp-applink" data-testid="mapp-applink">
            <AppTile appId={where?.appId ?? 'cl.unknown'} name={appName} size={32} />
            <div className="mapp-applink-text">
                <div className="mapp-applink-title" title={link.title}>{link.title}</div>
                <div className="mapp-applink-via">
                    <span>{t('via {app}', { app: appName })}</span><MiniAppTag compact />
                    {where && where.serverId !== currentServerId && where.serverName && <span>· {where.serverName}</span>}
                </div>
                {!installRunsHere(link.installId) && <div className="mapp-applink-note" role="note">{t('Only for phones')}</div>}
                {state === 'no' && <div className="mapp-applink-note" role="status">{t('You can\'t open this app')}</div>}
            </div>
            {installRunsHere(link.installId) && (
                <button type="button" className="mapp-card-btn mapp-applink-btn" onClick={() => void open()} disabled={state === 'checking'}>
                    {state === 'checking' ? <Loader2 size={14} className="app-spin" aria-hidden="true" /> : null}
                    {t('Open')} <ArrowRight size={14} aria-hidden="true" />
                </button>
            )}
        </div>
    );
};

/**
 * An app link inside a message's words (2026-12-15): it reads `cipherline.chat/app/…` (linkDisplay.ts) and stays a
 * link. A click opens the app exactly like the chip's Open, never the browser (the website has no page for these
 * links yet); a member who can't open it gets "You can't open this app". Nothing opens by itself. Ctrl+C over it
 * copies the whole link (handleMessageCopy reads `data-full-url`).
 */
export const AppLinkText: React.FC<{ url: string; token: string | null }> = ({ url, token }) => {
    const toast = useToast();
    const [busy, setBusy] = useState(false);
    const tooSoon = useTooSoon();
    const display = shortenLinkText(url);
    const app = appLinkInText(url);
    const open = async (e: React.MouseEvent | React.KeyboardEvent) => {
        e.stopPropagation();
        if (busy || !app || tooSoon()) return;
        setBusy(true);
        const ok = await openAppLink(app.link, token, why => toast.push({ kind: 'info', message: why, key: 'mapp-applink-no' }));
        setBusy(false);
        if (!ok) toast.push({ kind: 'info', message: t('You can\'t open this app'), key: 'mapp-applink-no' });
    };
    return (
        <span
            {...shortLinkAnchorProps(url, display)}
            role="link"
            tabIndex={0}
            aria-busy={busy || undefined}
            data-testid="mapp-applink-text"
            onClick={(e) => void open(e)}
            onKeyDown={(e) => { if (e.key === 'Enter') void open(e); }}
            // 21 characters: it moves to the next line whole instead of breaking mid-word like a long bare link.
            className="text-cl-lume-text hover:underline underline-offset-2 whitespace-nowrap cursor-pointer"
        >
            {display.text}
        </span>
    );
};
