/**
 * What `ui.openLink` asks the member (contract §33), worked out from the address alone. Web pages go through the same
 * reading as links in chat (utils/externalLinks: the shown name, look-alike letters); game links through the shared table.
 */
import { Miniapps } from '@cipherline/shared';
import { t } from '../../../i18n';
import { describeExternalLink, type HttpsLinkModel } from '../../../utils/externalLinks/describeLink';
import { isIpLiteral } from '../../../utils/externalLinks/registrableDomain';

export type LinkWarning = 'lookalike' | 'ip' | 'port' | 'local';

export type LinkQuestion =
    | { kind: 'web'; href: string; host: string; model: HttpsLinkModel; warnings: LinkWarning[] }
    | { kind: 'game'; href: string; link: Miniapps.GameLink };

/** null: not something Cipherline opens. */
export function readLink(url: string): LinkQuestion | null {
    if (Miniapps.isGameLinkLike(url)) {
        const link = Miniapps.parseGameLink(url);
        return link ? { kind: 'game', href: link.url, link } : null;
    }
    let u: URL;
    try { u = new URL(url); } catch { return null; }
    // A user name or password in an address has no honest use here (and the main process refuses them too).
    if (u.protocol !== 'https:' || u.username || u.password || u.href.length > Miniapps.LinksLimits.LINK_URL_MAX) return null;
    const model = describeExternalLink(u);
    if (model.kind !== 'https') return null;
    const host = u.hostname.toLowerCase();
    const warnings: LinkWarning[] = [];
    if (model.spoofed) warnings.push('lookalike');
    if (isIpLiteral(host)) warnings.push('ip');
    if (u.port) warnings.push('port');
    if (!isIpLiteral(host) && Miniapps.gameHostKind(host.replace(/\.$/, '')) !== 'public') warnings.push('local');
    return { kind: 'web', href: u.href, host, model, warnings };
}

/** A server name as an app gave it: one line, nothing invisible or turned around. */
export function cleanName(v: unknown): string {
    if (typeof v !== 'string') return '';
    return v.normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff“”"]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** The question itself: the game and the server. */
export function linkTitle(q: LinkQuestion, name: string): string {
    if (q.kind === 'web') return t('Open this website?');
    const { kind, game, programName } = q.link;
    if (kind === 'start') return game ? t('Open a game in {game}?', { game }) : t('Start a game on {program}?', { program: programName });
    if (name) return game ? t('Join “{name}” in {game}?', { name, game }) : t('Join “{name}” on {program}?', { name, program: programName });
    return game ? t('Join a server in {game}?', { game }) : t('Join a game on {program}?', { program: programName });
}
