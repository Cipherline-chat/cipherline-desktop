/**
 * The main-process end of `ui.openLink` (contract §33). The page is not trusted: the address is checked again here, a game
 * link is taken apart and built again (gamelinks.ts, the same file the page uses), and only the result reaches the
 * system. Cipherline starts nothing: the system opens whatever program registered the link.
 */
import { externalUrlToOpen } from '../deep-link';
import { isGameLinkLike, parseGameLink } from './gamelinks';

export type AppLinkResult = { ok: true } | { ok: false; code: 'refused' | 'no_program' | 'busy' | 'failed' };

export interface AppLinkDeps {
    openExternal: (url: string) => Promise<unknown>;
    /** `app.getApplicationNameForProtocol`: the program that takes this kind of link, '' when there is none. */
    handlerName: (url: string) => string;
    now?: () => number;
}

/** More than a person presses; the page's own limits are tighter. */
const PER_MINUTE = 12;

export function createAppLinkOpener(d: AppLinkDeps): (raw: unknown) => Promise<AppLinkResult> {
    const now = d.now ?? (() => Date.now());
    let recent: number[] = [];
    return async (raw) => {
        if (typeof raw !== 'string') return { ok: false, code: 'refused' };
        const game = isGameLinkLike(raw) ? parseGameLink(raw) : null;
        const url = isGameLinkLike(raw) ? game?.url : /^https:\/\//i.test(raw) ? externalUrlToOpen(raw) : null;
        if (!url) return { ok: false, code: 'refused' };
        const t = now();
        recent = recent.filter((x) => t - x < 60_000);
        if (recent.length >= PER_MINUTE) return { ok: false, code: 'busy' };
        recent.push(t);
        if (game) {
            // Asked first, so that there is a plain sentence instead of the system's own "no program" box. An asker that
            // fails is not a "no": the link is handed over.
            let name: string | null = null;
            try { name = d.handlerName(url); } catch { /* unknown */ }
            if (name === '') return { ok: false, code: 'no_program' };
        }
        try { await d.openExternal(url); } catch { return { ok: false, code: game ? 'no_program' : 'failed' }; }
        return { ok: true };
    };
}
