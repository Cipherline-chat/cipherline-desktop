/**
 * Asking and opening, for `ui.openLink` and for anything else that offers an app's link to the member (a status "Join",
 * §38): the same question, the same checks, the same limits. Call it from the member's own press.
 */
import { Miniapps } from '@cipherline/shared';
import { t } from '../../../i18n';
import { MiniappError } from '../../contract';
import { grants } from '../grants';
import { isAbilityOff } from '../off';
import { askLink, type OpenOutcome } from './linkState';
import { cleanName, readLink, type LinkQuestion } from './question';

type Bridge = (url: string) => Promise<{ ok: true } | { ok: false; code: string }>;
export const linkBridge = (): Bridge | undefined =>
    (typeof window === 'undefined' ? undefined : (window as unknown as { electronAPI?: { miniapps?: { openLink?: Bridge } } }).electronAPI?.miniapps?.openLink);

interface Asked { times: number[]; refusals: number; quietUntil: number }
const asked = new Map<string, Asked>();
export function _resetLinkLimitsForTests(): void { asked.clear(); }

/** A few a minute, and after two "no" in a row the app is not listened to for a while. */
function take(installId: string, now: number): Asked {
    const a = asked.get(installId) ?? { times: [], refusals: 0, quietUntil: 0 };
    asked.set(installId, a);
    if (now < a.quietUntil) throw new MiniappError('MINIAPP_RATE_LIMITED', 'asked too often: wait a while');
    a.times = a.times.filter((x) => now - x < 60_000);
    if (a.times.length >= Miniapps.LinksLimits.LINK_ASKS_PER_MINUTE) throw new MiniappError('MINIAPP_RATE_LIMITED', 'too many links');
    a.times.push(now);
    return a;
}

async function hand(q: LinkQuestion): Promise<OpenOutcome> {
    const bridge = linkBridge();
    if (!bridge) return 'failed';
    try {
        const r = await bridge(q.href);
        return r.ok ? 'opened' : r.code === 'no_program' ? 'no_program' : 'failed';
    } catch { return 'failed'; }
}

export interface LinkRequest {
    url: string;
    name?: unknown;
    owner: object;
    installId: string;
    appId: string;
    app: string;
    serverName: string;
    toast: (text: string) => void;
}

/** Resolves true once it was handed to the system. */
export async function openAppLinkForMember(r: LinkRequest): Promise<boolean> {
    // The status list's Join comes here without the bridge, so the switch is asked here too.
    if (isAbilityOff('links')) throw new MiniappError('MINIAPP_UNSUPPORTED', 'links are switched off', 'switched_off');
    const q = readLink(r.url);
    if (!q) throw new MiniappError('MINIAPP_LINK_REFUSED', 'this kind of link is not opened');
    if (!linkBridge()) throw new MiniappError('MINIAPP_UNSUPPORTED', 'links cannot be opened here', 'not_here');
    const state = take(r.installId, Date.now());
    const said = (o: OpenOutcome): boolean => {
        if (o === 'opened' && q.kind === 'game') r.toast(t('Opening {program}. Nothing happening? Check that it is installed.', { program: q.link.programName }));
        return o === 'opened';
    };
    // "Don't ask again" is only for plain web addresses: never for one with a warning, never for a game.
    const site = q.kind === 'web' && !q.warnings.length ? (`links:${q.host}` as const) : null;
    if (site && grants.has(r.installId, site)) {
        const o = await hand(q);
        if (o === 'failed') r.toast(t('That did not work. Try again.'));
        return said(o);
    }
    return new Promise<boolean>((resolve, reject) => {
        const shown = askLink({
            owner: r.owner, question: q, app: r.app, appId: r.appId, name: cleanName(r.name), open: () => hand(q),
            done: ({ answer, outcome, remember }) => {
                if (answer === 'no') {
                    if (++state.refusals >= Miniapps.LinksLimits.LINK_REFUSALS_BEFORE_QUIET) {
                        state.refusals = 0;
                        state.quietUntil = Date.now() + Miniapps.LinksLimits.LINK_QUIET_MS;
                    }
                } else if (answer === 'yes') state.refusals = 0;
                if (answer !== 'yes' || !outcome) { resolve(false); return; }
                if (remember && site && outcome === 'opened') grants.give(r.installId, site, { app: r.app, server: r.serverName });
                resolve(said(outcome));
            },
        });
        if (!shown) reject(new MiniappError('MINIAPP_RATE_LIMITED', 'a question is already open'));
    });
}
