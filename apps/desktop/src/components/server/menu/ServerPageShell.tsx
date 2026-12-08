import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { ClButton, ClModal } from '../../cl';
import { ServerIcon } from '../ServerIcon';
import type { ServerInfo } from '../../../hooks/useServers';
import '../../../styles/server-menu.css';
import { t } from '../../../i18n';

/**
 * The frame every server-menu page shares (Server guide, Roles, Leaderboard): the standard Cipherline pop-up (ClModal:
 * focus trap, Escape, focus back to the opener), headed by the server's own icon, the page title and the server's name, with one
 * scrolling body. Same header as the member's Notifications / My profile here / Storage pages, so the menu's pages read as one set.
 *
 * The pop-up opens with focus on its title (`initialFocusRef`), so no tooltip covers the page and one Escape closes it.
 *
 * `pageKey` changes when the host swaps one page for another in the same pop-up (the guide's "Choose your roles"); focus then moves to
 * the new title so a keyboard or screen-reader user lands on the page they asked for.
 */
export const ServerPageShell: React.FC<{
    open: boolean;
    server: ServerInfo;
    token: string | null;
    title: string;
    pageKey: string;
    onClose: () => void;
    children: React.ReactNode;
    testId?: string;
    /** Replaces the line under the title (default: the server's name), e.g. "Game night · only you see this". */
    subtitle?: string;
}> = ({ open, server, token, title, pageKey, onClose, children, testId, subtitle }) => {
    const titleRef = useRef<HTMLHeadingElement>(null);
    const firstKey = useRef(pageKey);
    useEffect(() => {
        if (pageKey === firstKey.current) return;
        firstKey.current = pageKey;
        titleRef.current?.focus();
    }, [pageKey]);
    return (
        <ClModal
            open={open}
            onClose={onClose}
            // The leaderboard's podium and rows need a little more room than the reading pages.
            width={pageKey === 'activity' ? 680 : 600}
            label={`${title}, ${server.name}`}
            // Open on the page title, not the Close button: focusing Close from the keyboard showed its tooltip over the page, and the
            // tooltip took the first Escape (owner, 2026-12-03, Server guide). Tab still reaches Close next.
            initialFocusRef={titleRef}
            cardStyle={{ padding: 0, maxHeight: '85vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
        >
            <div className="spg" data-testid={testId ?? 'server-page'} data-page={pageKey}>
                <div className="spg-head">
                    <ServerIcon
                        serverId={server.server_id}
                        name={server.name}
                        attachmentId={server.icon_attachment}
                        keyB64={server.icon_key_b64}
                        nonceB64={server.icon_nonce_b64}
                        token={token}
                        className="spg-icon"
                    />
                    <div className="spg-titles">
                        <h2 ref={titleRef} tabIndex={-1} className="spg-title" data-testid="server-page-title">{title}</h2>
                        <div className="spg-sub">{subtitle ?? server.name}</div>
                    </div>
                    <ClButton icon onClick={onClose} variant="ghost" size="sm" tooltip={t('Close')} ariaLabel={t('Close')}>
                        <X size={15} />
                    </ClButton>
                </div>
                <div className="spg-body custom-scrollbar">{children}</div>
            </div>
        </ClModal>
    );
};

export default ServerPageShell;
