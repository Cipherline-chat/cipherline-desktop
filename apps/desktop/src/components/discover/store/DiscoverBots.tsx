/**
 * Discover → Bots (docs/plans/apps-store.md 2.2): the bot store, no longer a dialog. Same browser, data and API as
 * Server Settings → Bots → Cipherline Store (BotStoreBrowser), drawn inside the Discover page. The header's search box
 * drives it, and the detail page's button becomes "Add to a server" (or "Add to <server>" when Discover was opened
 * from that server's settings). Picking a server opens the same install review the settings page uses.
 */
import React, { useMemo, useState } from 'react';
import { Bots } from '@cipherline/shared';
import { useToast } from '../../../contexts/ToastContext';
import { useAuth } from '../../../contexts/AuthContext';
import { appsAccess, invalidatePalette } from '../../../utils/apps/appsClient';
import { AddAppDialog } from '../../apps/ServerAppsTab';
import { BotStoreBrowser } from '../../apps/BotDirectory';
import { AddToServerMenu } from './AddToServerMenu';
import { presetFor, type ServerAccess } from './storeAccess';
import { serversWith, useInstalledByServer } from './useInstalled';
import { appsApi } from '../../../utils/apps/appsApi';
import { t } from '../../../i18n';

type Detail = Bots.BotDirectoryDetail;

export const DiscoverBots: React.FC<{
    token: string;
    query: string;
    onClearQuery: () => void;
    access: ServerAccess;
    presetServerId: string | null;
    onOpenServer: (serverId: string, name: string) => void;
}> = ({ token, query, onClearQuery, access, presetServerId, onOpenServer }) => {
    const toast = useToast();
    const ageStatus = (useAuth() as { user?: { age_status?: string } | null }).user?.age_status ?? null;
    const canInstall = !!appsAccess()?.install;
    // Browsing is open to everyone here; adding is adults-only (GET /v1/apps/me `install`), and the server refuses it anyway.
    const blocked = canInstall ? null : ageStatus === 'unknown' ? t('Confirm your age in Settings to add bots.') : t('Only adults can add bots.');
    const [adding, setAdding] = useState<{ bot: Detail; serverId: string } | null>(null);
    const [reopen, setReopen] = useState<{ botId: string; nonce: number } | null>(null);

    /** Which of your servers already have which bots, for the "Added" marks. */
    const fetchInstalled = useMemo(() => async (sid: string) => (await appsApi.serverApps(token, sid) as Array<{ application_id: string }>).map((a) => a.application_id), [token]);
    const { byServer, learn, mark } = useInstalledByServer(fetchInstalled, presetServerId);
    const addedHere = presetServerId ? byServer[presetServerId] : undefined;

    const pick = (bot: Detail, serverId: string) => setAdding({ bot, serverId });

    return (
        <div className="dst-bots" data-testid="discover-bots">
                <BotStoreBrowser
                    token={token}
                    query={query}
                    onClearQuery={onClearQuery}
                    addBlockedReason={blocked}
                    openBot={reopen}
                    addedIds={addedHere}
                    onAdd={(bot) => { if (presetServerId) pick(bot, presetServerId); }}
                    renderAdd={(bot) => (
                        <AddToServerMenu access={access} token={token} presetServerId={presetServerId} blockedReason={blocked}
                            onPick={(sid) => pick(bot, sid)}
                            added={serversWith(byServer, bot.application_id)} onOpen={(ids) => void learn(ids)} />
                    )}
                />
            {adding && (
                <AddAppDialog
                    serverId={adding.serverId}
                    token={token}
                    preset={presetFor(adding.bot)}
                    bot={adding.bot}
                    onBack={() => { const id = adding.bot.application_id; setAdding(null); setReopen({ botId: id, nonce: Date.now() }); }}
                    onClose={() => setAdding(null)}
                    onAdded={() => {
                        const { serverId, bot } = adding;
                        setAdding(null);
                        invalidatePalette(serverId);
                        mark(serverId, bot.application_id);
                        const name = access.servers.find((s) => s.server_id === serverId)?.name ?? t('your server');
                        toast.push({ kind: 'success', message: t('{bot} is in {server}.', { bot: bot.name, server: name }), action: { label: t('Open server'), onClick: () => onOpenServer(serverId, name) } });
                    }}
                />
            )}
        </div>
    );
};
