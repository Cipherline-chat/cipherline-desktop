import React, { useState } from 'react';
import { Lock, Users } from 'lucide-react';
import { ServerIcon } from '../server/ServerIcon';
import { useEncryptedAvatar, avatarUrlMime } from '../../hooks/useEncryptedAvatar';
import { safeImageSrc } from '../../utils/safeMediaUrl';
import { useStillGate } from '../../utils/animatedImage';
import { categoryLabel, tintOf, type EncImage, type PublicListing } from './discoveryApi';
import { t } from '../../i18n';

const BANNER_KIND = { kind: 'banner' } as const;

/**
 * A listed server's banner. Server banners and icons are public by design (the invite preview already hands any
 * signed-in person the key), so this decrypts on the device exactly like the join dialog's banner. While it loads, or
 * when there is none, a calm tinted strip holds the space so the card never jumps.
 */
export const ListingBanner: React.FC<{ image: EncImage | null; token: string | null; className?: string; tint: number }> = ({ image, token, className, tint }) => {
    const full = safeImageSrc(useEncryptedAvatar(image?.attachment_id ?? null, token, image ? { keyB64: image.key_b64, nonceB64: image.nonce_b64 } : undefined, BANNER_KIND)) ?? null;
    const url = useStillGate(full, avatarUrlMime(full), false);
    const [broken, setBroken] = useState<string | null>(null);
    return (
        <div className={['dsc-banner', className ?? ''].join(' ')} style={{ '--dsc-tint': tint } as React.CSSProperties} aria-hidden="true">
            {url && broken !== url && <img src={url} alt="" draggable={false} onError={() => setBroken(url)} />}
        </div>
    );
};

export const ListingIcon: React.FC<{ listing: PublicListing; token: string | null; className?: string }> = ({ listing, token, className }) => (
    <ServerIcon serverId={listing.server_id} name={listing.name} token={token} className={className}
        attachmentId={listing.icon?.attachment_id ?? null} keyB64={listing.icon?.key_b64 ?? null} nonceB64={listing.icon?.nonce_b64 ?? null} />
);

export const MemberCount: React.FC<{ listing: PublicListing }> = ({ listing }) => (
    <span className="dsc-members" title={t('{count, plural, one {# member} other {# members}}', { count: listing.members })}>
        <Users size={13} aria-hidden="true" />
        {t('{label} members', { label: listing.members_label })}
    </span>
);

/** The promise every listing makes, said once on each card: the server cannot read it, and the door is open. */
export const EncryptedLine: React.FC = () => (
    <span className="dsc-lock"><Lock size={12} aria-hidden="true" />{t('Encrypted. Anyone can join.')}</span>
);

/** One server in the grid. The whole card is the button: it opens the preview, where Join lives. */
export const ListingCard: React.FC<{
    listing: PublicListing;
    token: string | null;
    member: boolean;
    featured?: boolean;
    onOpen: (l: PublicListing) => void;
}> = ({ listing, token, member, featured, onOpen }) => (
    <li className={`dsc-card${featured ? ' dsc-card--featured' : ''}`} data-testid="dsc-card" data-slug={listing.slug}>
        <button type="button" className="dsc-card-btn" onClick={() => onOpen(listing)}
            aria-label={t('{name}, {members} members. Open the preview', { name: listing.name, members: listing.members_label })}>
            <ListingBanner image={listing.banner} token={token} tint={tintOf(listing.server_id)} />
            <span className="dsc-card-body">
                <span className="dsc-card-top">
                    <ListingIcon listing={listing} token={token} className="dsc-card-icon" />
                    <span className="dsc-card-titles">
                        <span className="dsc-card-name">{listing.name}</span>
                        <span className="dsc-card-meta">
                            <MemberCount listing={listing} />
                            <span className="dsc-dot" aria-hidden="true" />
                            <span>{categoryLabel(listing.category)}</span>
                        </span>
                    </span>
                </span>
                <span className="dsc-card-tagline">{listing.tagline}</span>
                {listing.tags.length > 0 && (
                    <span className="dsc-tags">{listing.tags.map(tag => <span key={tag} className="dsc-tag">#{tag}</span>)}</span>
                )}
                <span className="dsc-card-foot">
                    {member ? <span className="dsc-member-pill">{t('You’re a member')}</span> : <EncryptedLine />}
                </span>
            </span>
        </button>
    </li>
);

export const CardSkeleton: React.FC = () => (
    <li className="dsc-card dsc-card--skel" aria-hidden="true">
        <div className="dsc-banner" />
        <span className="dsc-card-body">
            <span className="dsc-card-top"><span className="dsc-skel dsc-skel-icon" /><span className="dsc-card-titles"><span className="dsc-skel w60" /><span className="dsc-skel w40" /></span></span>
            <span className="dsc-skel w90" /><span className="dsc-skel w70" />
        </span>
    </li>
);
