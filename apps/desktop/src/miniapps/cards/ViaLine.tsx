/** "via Table Flip [APP] · Night Owls": which app and which server a card is from. */
import React from 'react';
import { t } from '../../i18n';
import { MiniAppTag } from '../ui/AppIdentity';

export const ViaLine: React.FC<{ app: string; serverName?: string | null; children?: React.ReactNode }> = ({ app, serverName, children }) => (
    <div className="inv-via">
        <span className="inv-via-app"><span>{t('via {app}', { app })}</span><MiniAppTag compact /></span>
        {serverName ? <span className="inv-via-server" dir="auto">{serverName}</span> : null}
        {children}
    </div>
);
