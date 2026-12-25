/**
 * Desktop, phone or both is the maker's choice (docs/plans/apps/app-platforms.md). The words for it, and whether an app
 * runs on this computer. Where it does not, its row stays and opening it shows `OtherDeviceScreen`; nothing of the app
 * is loaded.
 */
import React from 'react';
import { MessageCircle } from 'lucide-react';
import { ClButton } from '../components/cl';
import { t } from '../i18n';
import { appRunsOnDesktop } from './platformWords';
import { mentionsLinks } from './mentions/host';
import { AppTile } from './ui/AppIdentity';
import './ui/miniapps.css';

export * from './platformWords';

/** By install, from the channel list; an app this device knows nothing of counts as running here (the server decides). */
export function installRunsHere(installId: string): boolean {
    return appRunsOnDesktop(mentionsLinks()?.findApp?.(installId)?.platforms);
}

/** Where a button would open an app that does not run on this computer. */
export const OnlyForPhones: React.FC = () => <div className="inv-status" role="note">{t('Only for phones')}</div>;

/** The calm screen in place of the app: not an error, and the app's chat is one click away where it has one. */
export const OtherDeviceScreen: React.FC<{ appId: string; name: string; chat: { open: boolean; toggle: () => void } | null }> = ({ appId, name, chat }) => (
    <div className="mapp-elsewhere" data-testid="mapp-elsewhere">
        <AppTile appId={appId} name={name} size={64} />
        <h2 className="mapp-elsewhere-title">{t('{app} is only for phones', { app: name })}</h2>
        <p className="mapp-elsewhere-body">{t('Open it in the Cipherline app on your phone.')}</p>
        {chat && !chat.open && (
            <ClButton size="sm" onClick={chat.toggle}><MessageCircle size={14} aria-hidden="true" /> {t('Open chat')}</ClButton>
        )}
    </div>
);
