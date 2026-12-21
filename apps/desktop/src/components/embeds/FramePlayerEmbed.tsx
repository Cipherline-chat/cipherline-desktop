/**
 * A Twitch or TikTok link with the SENDER's preview (phase 4), or an
 * Instagram post / reel (the sender's picture card, its player built from the link): the clip card
 * (ClipCard.tsx, same as YouTube) with the sender's title, author, tag and
 * thumbnail, and the provider's own player mounted in place ON CLICK.
 *
 * Nothing reaches Twitch or TikTok before play: the card is drawn from the
 * encrypted message. On play the frame URL is built HERE from the embed's
 * `{ provider, id }`, which must match what the visible link itself names
 * (utils/linkEmbeds/players.ts trustedPlayer), on that provider's exact player
 * origin (PLAYER_FRAME_ORIGINS, the same list as the CSP frame-src).
 *
 * Twitch needs `parent=` = this page's host (127.0.0.1 in the packaged app,
 * the Vite host in dev). TikTok is a vertical 9:16 player.
 */
import React from 'react';
import type { LinkEmbed } from '@cipherline/shared';
import { useExclusivePlayback } from './embedPlayback';
import { useEmbedThumb } from './useEmbedThumb';
import { ClipCard } from './ClipCard';
import { useEmbedLayout } from '../../utils/embedPrefs';
import { embeddingHost, instagramAspect, instagramCrop, instagramLayout, playerAspect, playerFrameSrc, splitInstagramTitle, verticalAspect, type FramePlayerProvider } from '../../utils/linkEmbeds/players';
import { TIKTOK_MIN_WIDTH, aspectOf, pickAspect } from './mediaSize';
import { t } from '../../i18n';

const SITE: Record<FramePlayerProvider, { site: string; host: string; noun: string }> = {
    twitch: { site: 'Twitch', host: 'twitch.tv', get noun() { return t('Twitch video'); } },
    tiktok: { site: 'TikTok', host: 'tiktok.com', get noun() { return t('TikTok video'); } },
    instagram: { site: 'Instagram', host: 'instagram.com', get noun() { return t('Instagram post'); } },
};

/**
 * Instagram's embed page, cropped to the post's media (players.ts instagramCrop): the frame is drawn
 * larger than the box and offset, so Instagram's header, the black bars beside a reel, "View more",
 * the likes row and the comment box all fall outside the box. Its width is the box's real width
 * (the chat column may cap it), so it is measured.
 */
const InstagramFrame: React.FC<{ src: string; kind: 'p' | 'reel'; aspect: number; title: string }> = ({ src, kind, aspect, title }) => {
    const ref = React.useRef<HTMLDivElement>(null);
    const [width, setWidth] = React.useState(0);
    React.useLayoutEffect(() => {
        const el = ref.current;
        if (!el) return;
        const read = () => setWidth(Math.round(el.getBoundingClientRect().width));
        read();
        if (typeof ResizeObserver === 'undefined') return;
        const ro = new ResizeObserver(read);
        ro.observe(el);
        return () => ro.disconnect();
    }, []);
    const crop = width > 0 ? instagramCrop(kind, width, aspect) : null;
    return (
        <div ref={ref} className="cl-ve-igcrop" data-ig-kind={kind}>
            {crop && (
                <iframe
                    src={src}
                    style={{ width: crop.frameW, height: crop.frameH, left: crop.left, top: crop.top }}
                    // Scheme + host only, as for YouTube (the page itself is 'no-referrer').
                    referrerPolicy="strict-origin-when-cross-origin"
                    allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
                    allowFullScreen
                    scrolling="no"
                    // The frame may run its own scripts in its own origin; it may not navigate us or open popups unasked.
                    sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-presentation"
                    title={title}
                />
            )}
        </div>
    );
};

export const FramePlayerEmbed: React.FC<{ embed: LinkEmbed; player: { provider: FramePlayerProvider; id: string } }> = ({ embed, player }) => {
    const [playing, claim, release] = useExclusivePlayback();
    const layout = useEmbedLayout();
    const thumb = useEmbedThumb(embed.thumb);
    // A Twitch channel has no frame of its own: its picture is the channel's (sent as the author's icon).
    const icon = useEmbedThumb(embed.thumb ? undefined : embed.author_icon);
    const meta = SITE[player.provider];
    const isChannel = player.provider === 'twitch' && player.id.startsWith('channel:');
    const twitchKind = player.provider === 'twitch' ? player.id.slice(0, player.id.indexOf(':')) : '';
    const insta = player.provider === 'instagram' ? splitInstagramTitle(embed.title) : null;
    const noun = twitchKind === 'clip' ? t('Twitch clip') : isChannel ? t('Twitch channel') : player.provider === 'instagram' && player.id.startsWith('reel:') ? t('Instagram reel') : meta.noun;
    const title = (insta ? insta.title : embed.title) || noun;
    const author = embed.author ?? insta?.author;
    const src = playing ? playerFrameSrc(player, embeddingHost()) : null;
    const tags = embed.tag ? [embed.tag] : undefined;
    const byline = [author ?? '', embed.author_handle && embed.author_handle !== `@${author}` ? embed.author_handle : ''];
    // The box's shape (§11): a TikTok or a Twitch clip has the video's own shape (the sender's
    // media size, else its thumbnail's; TikTok is usually 9:16). A Twitch video / channel is
    // Twitch's 16:9 player whatever the picture (a channel's picture is its avatar).
    // Instagram is cropped to the post's own media (InstagramFrame): a reel is its cover's shape (9:16
    // when unknown), a post its photo's, inside Instagram's 4:5 to 1.91:1.
    // A `/p/` link whose picture is taller than any Instagram photo is a reel (shared from the feed): it is drawn and
    // cropped as one; its frame still loads the link's own `/p/` embed page (same page layout for a video).
    const known = aspectOf(embed.media?.width, embed.media?.height) ?? (embed.thumb && !embed.thumb.designed ? aspectOf(embed.thumb.width, embed.thumb.height) : null);
    const igKind = player.provider === 'instagram' ? instagramLayout(player.id.startsWith('reel:') ? 'reel' : 'p', known) : null;
    const igAspect = igKind ? instagramAspect(igKind, known) : 0;
    // TikTok is a vertical player: a portrait shape from the files is kept, a square / wide cover is not its shape.
    const shape = player.provider === 'instagram' ? pickAspect({ provider: igAspect })
        : player.provider === 'tiktok' ? pickAspect({ provider: verticalAspect(known) })
        : twitchKind === 'clip'
        ? pickAspect({ media: embed.media, thumb: embed.thumb, providerDefault: playerAspect(player.provider) })
        : pickAspect({ provider: playerAspect(player.provider) });
    return (
        <ClipCard
            kind={player.provider}
            url={embed.url}
            layout={layout}
            host={meta.host}
            site={meta.site}
            title={title}
            tags={tags}
            byline={byline}
            thumbUrl={thumb.url ?? icon.url}
            thumbLoading={(!!embed.thumb && !thumb.url && !thumb.failed) || (!embed.thumb && !!embed.author_icon && !icon.url && !icon.failed)}
            color={embed.color}
            playLabel={isChannel ? `Watch ${embed.author ?? 'this channel'} on Twitch` : `Play ${noun}: ${title}`}
            onPlay={claim}
            playing={playing && !!src}
            aspect={shape.aspect}
            aspectKnown={shape.known}
            // TikTok's own player needs 252 px for its control bar (mediaSize.ts).
            minWidth={player.provider === 'tiktok' ? TIKTOK_MIN_WIDTH : undefined}
            onCollapse={release}
            error={playing && !src ? t('This {site} player can\'t open here.', { site: meta.site }) : null}
            player={src && igKind ? (
                <InstagramFrame src={src} kind={igKind} aspect={igAspect} title={`${meta.site}: ${title}`} />
            ) : src ? (
                <iframe
                    src={src}
                    // Scheme + host only, as for YouTube (the page itself is 'no-referrer').
                    referrerPolicy="strict-origin-when-cross-origin"
                    allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
                    allowFullScreen
                    // The frame may run its own scripts in its own origin; it may not navigate us or open popups unasked.
                    sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-presentation"
                    title={`${meta.site}: ${title}`}
                />
            ) : null}
        />
    );
};
