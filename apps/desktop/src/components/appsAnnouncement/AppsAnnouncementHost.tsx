/**
 * Decides when the "Apps and bots are here" dialog opens. It waits for: someone
 * who updated (utils/appsAnnouncement.ts), apps AND the bot store open to this
 * account (testers-only until launch), a calm moment, and no other dialog. Then
 * it opens once and is marked done the moment it does.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { AppsAnnouncementDialog } from './AppsAnnouncementDialog';
import { noteAppsAnnounceEligibility, writeAppsAnnounce } from '../../utils/appsAnnouncement';
import { readSeenVersion } from '../../utils/whatsNew';
import secureLocalStore from '../../utils/secureLocalStore';
import { claimSpotlight, otherDialogOpen, releaseSpotlight } from '../../utils/spotlight';
import { requestOpenDiscover } from '../../utils/openDiscover';
import { useStoreTabs } from '../discover/store/useStoreTabs';

export const APPS_ANNOUNCE_DELAY_MS = 2500;
export const APPS_ANNOUNCE_RETRY_MS = 4000;
const SPOTLIGHT_ID = 'apps-announcement';

interface Props {
    token: string | null;
    /** True when it is a good moment: loaded, not locked, not in or answering a call, nothing else up. */
    enabled: boolean;
}

export const AppsAnnouncementHost: React.FC<Props> = ({ token, enabled }) => {
    const [pending, setPending] = useState(false);
    const [open, setOpen] = useState(false);
    const tabs = useStoreTabs(token, false);
    const available = tabs.apps && tabs.bots;

    useEffect(() => {
        let live = true;
        void secureLocalStore.whenAccountReady().catch(() => { /* read anyway */ }).then(() => {
            if (live) setPending(noteAppsAnnounceEligibility(readSeenVersion()) === 'pending');
        });
        return () => { live = false; };
    }, []);

    useEffect(() => {
        if (!pending || !available || !enabled || open) return;
        let timer: number;
        const attempt = () => {
            // What's new or any other dialog first; try again later.
            if (otherDialogOpen() || !claimSpotlight(SPOTLIGHT_ID)) {
                timer = window.setTimeout(attempt, APPS_ANNOUNCE_RETRY_MS);
                return;
            }
            writeAppsAnnounce('done');
            setOpen(true);
            setPending(false);
        };
        timer = window.setTimeout(attempt, APPS_ANNOUNCE_DELAY_MS);
        return () => window.clearTimeout(timer);
    }, [pending, available, enabled, open]);

    useEffect(() => () => releaseSpotlight(SPOTLIGHT_ID), []);

    const close = useCallback(() => { setOpen(false); releaseSpotlight(SPOTLIGHT_ID); }, []);
    const browse = useCallback((tab: 'apps' | 'bots') => { close(); requestOpenDiscover({ tab }); }, [close]);

    if (!open) return null;
    return <AppsAnnouncementDialog onClose={close} onBrowse={browse} />;
};
