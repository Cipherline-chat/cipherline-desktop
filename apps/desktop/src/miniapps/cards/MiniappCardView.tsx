/* eslint-disable react-refresh/only-export-components -- small helpers live beside the components they serve; hot reload of this file is not needed */
/**
 * An app card in chat (contract §9.5): a member's own encrypted message, drawn with the app's tile, the APP tag and
 * "via <App>" so nobody mistakes it for something the member typed or for a person. The button opens the app's
 * channel at the card's session and hands the app the payload; it never opens a link. Plain text only.
 *
 * Opening needs the app channel, which Dashboard knows: it registers `registerMiniappNavigator` through MiniappsRoot.
 */
import React from 'react';
import { ArrowRight } from 'lucide-react';
import { AppTile, MiniAppTag } from '../ui/AppIdentity';
import { parseMiniappCard } from './cardModel';
import { miniappsStore } from '../store';
import { t } from '../../i18n';
import '../ui/miniapps.css';

/** Display names of Cipherline's own apps (the card carries only the id). */
const NAMES: Record<string, string> = {
    get 'cl.watchparty'() { return t('Watch Party'); },
    get 'cl.calendar'() { return t('Event Calendar'); },
    get 'cl.boardnight'() { return t('Board Night'); },
    get 'cl.soundboard'() { return t('Soundboard'); },
    get 'cl.kiosk'() { return t('Kiosk'); },
    get 'cl.forum'() { return t('Forum'); },
    get 'cl.forms'() { return t('Forms'); },
    get 'cl.verification'() { return t('Verification'); },
    get 'cl.wordnight'() { return t('Word Night'); },
    get 'cl.partynight'() { return t('Party Night'); },
};
export const miniappDisplayName = (appId: string): string => NAMES[appId] ?? t('App');

type Navigator = (serverId: string, installId: string) => boolean;
let navigator: Navigator | null = null;
export function registerMiniappNavigator(n: Navigator | null): void { navigator = n; }
/** Opens an app like a card button does: the payload waits for the app, the app's server and channel are shown. */
export function openMiniapp(serverId: string, installId: string, payload: string | null, sessionId: string | null = null): boolean {
    miniappsStore.requestOpen(installId, sessionId, payload);
    if (navigator?.(serverId, installId)) return true;
    miniappsStore.takeQueuedOpen(installId);
    return false;
}

export const MiniappCardView: React.FC<{ content: unknown; serverId: string | null }> = ({ content, serverId }) => {
    const card = parseMiniappCard(content);
    if (!card) return <div className="mapp-card mapp-card--bad">{t('This app card could not be shown.')}</div>;
    const app = miniappDisplayName(card.app_id);
    const open = () => {
        if (!serverId) return;
        openMiniapp(serverId, card.install_id, card.button.payload, card.session_id ?? null);
    };
    return (
        <div className="mapp-card" data-app={card.app_id}>
            <div className="mapp-card-head">
                <AppTile appId={card.app_id} name={app} size={32} />
                <div className="mapp-card-head-text">
                    <div className="mapp-card-title"><span className="mapp-card-name">{card.title}</span></div>
                    <div className="mapp-card-via">{t('via {app}', { app })} <MiniAppTag compact /></div>
                </div>
            </div>
            {card.body && <div className="mapp-card-body">{card.body}</div>}
            <div className="mapp-card-actions">
                <button type="button" className="mapp-card-btn" onClick={open} disabled={!serverId}>
                    {card.button.label} <ArrowRight size={14} aria-hidden="true" />
                </button>
            </div>
        </div>
    );
};
