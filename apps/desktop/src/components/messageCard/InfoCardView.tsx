import React, { useState } from 'react';
import { ExternalLink, ImageOff, UserCheck } from 'lucide-react';
import { sanitizeEmbedImage, type EmbedImage } from '@cipherline/shared';
import { openExternalLink } from '../../utils/openExternalLink';
import { useEmbedThumb } from '../embeds/useEmbedThumb';
import { ExplicitGuard } from '../explicit/ExplicitMedia';
import { CardRoleMenuDialog } from '../server/community/CardRoleMenuDialog';
import { openServerPage } from '../server/menu/serverPages';
import { accentOf, cardStyleOf, planCard } from './infoCardModel';
import { MessageCard } from './MessageCard';
import { cardModeFor, resolveCard } from '../../utils/cardStyle/cardStyleReact';
import { readMessageStylesMode } from '../../hooks/useCardStylePrefs';
import '../../styles/mod-build3b.css';
import { t } from '../../i18n';

/** Where a role-menu button's menu lives: the server the card was posted in. Without it (or a host callback) the button is disabled. */
export interface CardServerHost { serverId: string; token: string | null; roleName?: (roleId: string) => string | undefined }

/**
 * A `card` message. Safe by construction: it draws from `planCard` (a card that fails the shared validator becomes its plain fallback text),
 * shows plain text only (no markdown, no auto-links), and its link buttons go through the shared leaving-Cipherline gate.
 *
 * The picture is the sender's own encrypted attachment (key inside this E2EE message), fetched and decrypted on this device through the same
 * path as a link embed's thumbnail, never from a remote URL, and held behind the on-device explicit-image blur exactly like a chat image.
 *
 * A role-menu button opens the card's server's Roles page (every role menu in one place, the named one first; UX round 2026-12-02, screen
 * 12). Where no page host is mounted it falls back to THAT one menu in a dialog. A host may instead take the id itself (`onOpenRoleMenu`).
 * With neither a server nor a host, the button is disabled.
 */
/**
 * A picture this device holds but has not uploaded (the builder's preview): drawn through the SAME explicit-image guard as an uploaded one, so
 * what the author previews is what members get. Used only when the card has no `image` of its own.
 */
export interface LocalCardPicture { url: string; width: number; height: number; cacheKey: string }

export const InfoCardView: React.FC<{
    content: unknown; onOpenRoleMenu?: (menuId: string) => void; server?: CardServerHost; onLinkRefused?: (reason: string) => void; testId?: string; localPicture?: LocalCardPicture;
}> = ({ content, onOpenRoleMenu, server, onLinkRefused, testId, localPicture }) => {
    const [menuId, setMenuId] = useState<string | null>(null);
    const plan = planCard(content);
    if (plan.kind === 'fallback') {
        return (
            <div className="icard is-bad" data-testid={testId ?? 'icard'} data-fallback="true">
                <p className="icard-body">{plan.text}</p>
                <p className="icard-note">{t('This card could not be shown in full.')}</p>
            </div>
        );
    }
    const { card } = plan;
    const accent = accentOf(card);
    // The card's own look, if it has one: validated again here, resolved by the shared resolver to concrete values, and drawn inside the
    // app's contained card box (MessageCard: contain: paint, isolation, overflow hidden, no positioning). The reader's own "Plain" message-style
    // setting and reduced motion are honoured exactly as for a styled message.
    const resolved = (() => {
        const st = cardStyleOf(card);
        if (!st) return null;
        let reduced = false;
        try { reduced = typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches; } catch { reduced = false; }
        return resolveCard(st, cardModeFor({ user: readMessageStylesMode(), server: null, reducedMotion: reduced }, false));
    })();
    const image = sanitizeEmbedImage(card.image);
    const canOpenMenu = !!onOpenRoleMenu || !!server;
    const openMenu = (id: string) => {
        if (onOpenRoleMenu) { onOpenRoleMenu(id); return; }
        if (!server) return;
        if (!openServerPage({ serverId: server.serverId, page: 'roles', menuId: id })) setMenuId(id);
    };
    const body = (
        <div className={`icard${resolved ? ' is-styled' : ''}`} data-testid={testId ?? 'icard'} data-styled={resolved ? 'true' : undefined} style={accent ? ({ ['--icard-accent' as string]: accent } as React.CSSProperties) : undefined}>
            <h4 className="icard-title">{card.title}</h4>
            {card.body && <p className="icard-body">{card.body}</p>}
            {image ? <CardImage image={image} serverId={server?.serverId} />
                : localPicture ? <CardPictureFrame url={localPicture.url} width={localPicture.width} height={localPicture.height} cacheKey={localPicture.cacheKey} serverId={server?.serverId} /> : null}
            {(card.buttons?.length ?? 0) > 0 && (
                <div className="icard-btns">
                    {card.buttons!.map((b, i) => b.kind === 'link' ? (
                        <button key={i} type="button" className="icard-btn" data-kind="link" title={safeHost(b.url)}
                            onClick={() => { const r = openExternalLink(b.url, { label: b.label }); if (!r.ok) onLinkRefused?.(r.reason); }}>
                            <span>{b.label}</span><ExternalLink size={13} aria-hidden="true" />
                        </button>
                    ) : (
                        <button key={i} type="button" className="icard-btn" data-kind="role_menu" disabled={!canOpenMenu} onClick={() => openMenu(b.menu_id)}>
                            <UserCheck size={13} aria-hidden="true" /><span>{b.label}</span>
                        </button>
                    ))}
                </div>
            )}
            {menuId && server && (
                <CardRoleMenuDialog serverId={server.serverId} menuId={menuId} token={server.token} roleName={server.roleName} onClose={() => setMenuId(null)} />
            )}
        </div>
    );
    return resolved ? <MessageCard resolved={resolved} className="icard-shell">{body}</MessageCard> : body;
};

/**
 * The card's picture with its three honest states: a placeholder the size of the picture while it downloads and decrypts (so nothing jumps),
 * the picture itself behind the explicit-image guard (blurred until checked; the guard decides), or a quiet note when it could not be loaded
 * (a deleted attachment, a bad key, a file that is not the image it declared). A failed picture never hides the card's words or buttons.
 */
export const CardImage: React.FC<{ image: EmbedImage; serverId?: string }> = ({ image, serverId }) => {
    const { url, failed } = useEmbedThumb(image);
    const ratio = `${image.width} / ${image.height}`;
    if (failed) {
        return (
            <p className="icard-img-note" role="status" data-testid="icard-img-failed">
                <ImageOff size={14} aria-hidden="true" /> {' '}{t('The picture could not be shown.')}</p>
        );
    }
    if (!url) return <div className="icard-img icard-img--loading" style={{ aspectRatio: ratio, width: `min(100%, ${image.width}px)` }} role="status" aria-label={t('Loading the picture')} data-testid="icard-img-loading" />;
    const key = image.attachment_id ? `embed-thumb:${image.attachment_id}` : `card-inline:${(image.inline_b64 ?? '').slice(0, 48)}`;
    return <CardPictureFrame url={url} width={image.width} height={image.height} cacheKey={key} serverId={serverId} />;
};

/** The picture itself, behind the guard. One place, so an uploaded picture and the builder's local preview can never drift apart. */
const CardPictureFrame: React.FC<{ url: string; width: number; height: number; cacheKey: string; serverId?: string }> = ({ url, width, height, cacheKey, serverId }) => (
    <div className="icard-img" data-testid="icard-img">
        <ExplicitGuard label={null} cacheKey={cacheKey} surface="media" serverId={serverId ?? null} noun="picture" compact={width < 160}>
            <img className="icard-img-el" src={url} alt="" width={width} height={height} draggable={false} />
        </ExplicitGuard>
    </div>
);

const safeHost = (url: string): string => { try { return new URL(url).host; } catch { return ''; } };

export default InfoCardView;
