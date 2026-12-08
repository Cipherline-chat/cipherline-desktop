/**
 * The member pages behind the server menu (UX round 2026-12-02): "Server guide", "Roles" and "Leaderboard" (was "Leaderboard & my activity" until the 2026-12-06 redo).
 *
 * Anything may ask for one of them: the server menu under the server name, the "Read the rules" line in the message box's place, a
 * welcome card's role-menu button, the server icon's right-click "My activity". They all go through `openServerPage`, and ONE host
 * (ServerPagesHost, mounted once by Dashboard) draws the page. That keeps each caller free of Dashboard props, and lets a caller with
 * no host (a preview, a test) know it, because the host claims the request (`preventDefault`) and `openServerPage` returns false
 * when nobody did.
 *
 * UX only: nothing here grants anything. Every read and write on those pages is the server's member route.
 */

import { t } from '../../../i18n';
export type ServerPage = 'guide' | 'roles' | 'activity';

export interface ServerPageRequest {
    serverId: string;
    page: ServerPage;
    /** Guide: scroll to (and focus) the rules, for the "Read the rules" line. */
    focus?: 'rules';
    /** Roles: the menu a welcome card's button named, brought into view first. */
    menuId?: string;
}

export const SERVER_PAGE_EVENT = 'cipherline:server-page';

/** Ask the host to open a page. Returns true when a host took it (false: nothing is mounted to draw it). */
export function openServerPage(req: ServerPageRequest): boolean {
    if (typeof window === 'undefined') return false;
    const ev = new CustomEvent<ServerPageRequest>(SERVER_PAGE_EVENT, { detail: req, cancelable: true });
    return !window.dispatchEvent(ev);
}

/** Host side: listen for requests. The listener's `true` claims the request. Returns the unsubscribe. */
export function listenServerPages(onRequest: (req: ServerPageRequest) => boolean): () => void {
    const h = (e: Event) => {
        const d = (e as CustomEvent<ServerPageRequest>).detail;
        if (!d || typeof d.serverId !== 'string' || !d.serverId || !isPage(d.page)) return;
        if (onRequest(d)) e.preventDefault();
    };
    window.addEventListener(SERVER_PAGE_EVENT, h);
    return () => window.removeEventListener(SERVER_PAGE_EVENT, h);
}

const isPage = (p: unknown): p is ServerPage => p === 'guide' || p === 'roles' || p === 'activity';

/** The page names, said the same way in the menu, the page title and anywhere that points at them. */
export const SERVER_PAGE_TITLE: Record<ServerPage, string> = {
    get guide() { return t('Server guide'); },
    get roles() { return t('Roles'); },
    get activity() { return t('Leaderboard'); },
};
