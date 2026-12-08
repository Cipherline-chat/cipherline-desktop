/**
 * The link previews being built for the message in the composer
 * (hooks/useComposerEmbeds.ts), shown just above it: a small thumbnail, the
 * title and site, and an × to drop that preview from this message. A preview
 * still building shows a spinner, and so does one whose better picture (a
 * frame of its video, a page snapshot) is being made while it only has the
 * designed one (useComposerEmbeds); one that found nothing shows nothing.
 * One that a passing failure spoiled (2026-11-28: a timeout, a reset, a 5xx,
 * a challenge page; nothing came, or a card without its picture) says so and
 * offers Retry, which builds it again at once.
 */
import React from 'react';
import { X, Link as LinkIcon, RotateCw } from 'lucide-react';
import type { ComposerEmbeds } from '../../hooks/useComposerEmbeds';
import '../../styles/sender-embeds.css';
import { t } from '../../i18n';

const hostOf = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };

export const ComposerEmbedPreviews: React.FC<{ embeds: ComposerEmbeds }> = ({ embeds }) => {
    if (embeds.items.length === 0) return null;
    return (
        <div className="cl-cep" role="list" aria-label={t('Link previews for this message')}>
            {embeds.items.map((it) => {
                const e = it.prepared?.embed;
                // A tweet has no title: its author and words stand in.
                const title = e?.title || (e?.author ? (e.description ? `${e.author}: ${e.description}` : e.author) : hostOf(it.url));
                const site = e?.site || hostOf(it.url);
                // A card whose only picture is its site's icon (a favicon): shown whole, not cropped.
                const p = it.prepared;
                const iconOnly = !!p?.icon && !p.thumb && !p.images?.length && e?.kind === 'card';
                // No picture of its own (none, or only the designed one) while a frame / snapshot is being made: the picture is coming.
                const snapping = !!it.snapshotting && (!p?.thumb || !!p.thumb.designed);
                const failed = it.status === 'failed';
                const canRetry = failed || (it.status === 'ready' && !!p?.transient && !snapping);
                return (
                    <div key={it.url} className="cl-cep-item" role="listitem" data-status={it.status} data-snapshot={snapping ? 'taking' : p?.snapshotResult} data-transient={p?.transient ? 'true' : undefined} title={it.url}>
                        <span className={`cl-cep-pic${iconOnly && !snapping ? ' cl-cep-pic--icon' : ''}`} aria-hidden="true">
                            {it.status === 'loading' || snapping ? <span className="cl-cep-spin" />
                                : it.previewUrl ? <img src={it.previewUrl} alt="" draggable={false} />
                                : <LinkIcon size={14} style={{ color: 'var(--cl-faint)' }} />}
                        </span>
                        <span className="cl-cep-text">
                            <span className="cl-cep-title">{it.status === 'loading' ? t('Building preview…') : failed ? t('Preview didn\'t load') : title}</span>
                            <span className="cl-cep-site">{canRetry && !failed ? t('{site} · didn\'t fully load', { site }) : site}</span>
                        </span>
                        {canRetry && (
                            <button type="button" className="cl-cep-x cl-cep-retry" aria-label={t('Try the preview of {url} again', { url: hostOf(it.url) })}
                                title={t('Try again')} onClick={() => embeds.retry(it.url)}>
                                <RotateCw />
                            </button>
                        )}
                        <button type="button" className="cl-cep-x" aria-label={t('Don\'t include a preview of {url}', { url: hostOf(it.url) })}
                            title={t('Remove preview')} onClick={() => embeds.dismiss(it.url)}>
                            <X />
                        </button>
                    </div>
                );
            })}
        </div>
    );
};
