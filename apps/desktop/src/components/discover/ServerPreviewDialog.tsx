import React, { useEffect, useRef, useState } from 'react';
import { Compass, Hash, Volume2, ScrollText, Flag, Lock } from 'lucide-react';
import { ClButton, ClModal } from '../cl';
import { DialogBody, DialogFooter, DialogError, useInitialFocus } from '../dialog/DialogFrame';
import { useModalExit } from '../../hooks/useModalExit';
import { BusyLabel } from '../dialog/BusyLabel';
import { ListingBanner, ListingIcon, MemberCount } from './DiscoverParts';
import { categoryLabel, tintOf, errorText, getJoinCode, getPreview, type ListingPreview, type PublicListing } from './discoveryApi';
import { t } from '../../i18n';

/** How many channel names the preview lists before "and N more". */
const CHANNELS_SHOWN = 8;
const RULES_SHOWN = 6;

/**
 * A listed server, before you join: its banner, name, size, what it is about, its rules and its public channel names.
 * Opened from a Discover card, from a cipherline://discover/<name> link, or from the website's "Open in Cipherline".
 *
 * Join asks the API for the listing's invite and hands it to the app's ordinary join dialog (`onJoinCode`), which runs
 * the server's own rules screen, join checks and waiting list. Nothing about joining is decided here.
 */
export const ServerPreviewDialog: React.FC<{
    slug: string;
    /** What the card already knew, painted at once while the full preview loads. */
    seed?: PublicListing | null;
    token: string | null;
    isMember: (serverId: string) => boolean;
    onJoinCode: (code: string) => void;
    onOpenServer: (serverId: string, name: string) => void;
    onReport: (listing: PublicListing) => void;
    onClose: () => void;
}> = ({ slug, seed, token, isMember, onJoinCode, onOpenServer, onReport, onClose }) => {
    const { closing, handleClose } = useModalExit(onClose, 220);
    const [data, setData] = useState<ListingPreview | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [gone, setGone] = useState(false);
    const [joining, setJoining] = useState(false);
    const [joinError, setJoinError] = useState<string | null>(null);
    const primarySlot = useRef<HTMLDivElement>(null);
    useInitialFocus(primarySlot, !closing);

    useEffect(() => {
        let live = true;
        getPreview(token, slug)
            .then(d => { if (live) setData(d); })
            .catch(e => {
                if (!live) return;
                if ((e as { response?: { status?: number } })?.response?.status === 404) setGone(true);
                else setLoadError(errorText(e, t('Couldn’t load this server. Check your connection and try again.')));
            });
        return () => { live = false; };
    }, [slug, token]);

    const shown: PublicListing | null = data ?? seed ?? null;
    const member = !!shown && isMember(shown.server_id);

    const join = async () => {
        if (!shown || joining) return;
        if (member) { onOpenServer(shown.server_id, shown.name); handleClose(); return; }
        setJoining(true); setJoinError(null);
        try {
            const r = await getJoinCode(token, shown.slug);
            onJoinCode(r.invite_code);
            onClose();
        } catch (e) {
            if ((e as { response?: { status?: number } })?.response?.status === 404) setGone(true);
            else setJoinError(errorText(e, t('Couldn’t open the join screen. Try again.')));
        } finally {
            setJoining(false);
        }
    };

    const title = shown?.name ?? t('Server');
    return (
        <ClModal open={!closing} onClose={handleClose} width={520} label={title} cardClassName="dlg-card dsc-preview" overlayStyle={{ zIndex: 10000 }}>
            {gone ? (
                <>
                    <DialogBody>
                        <div className="dsc-gone" data-testid="dsc-preview-gone">
                            <span className="dsc-gone-ic" aria-hidden="true"><Compass size={22} /></span>
                            <div className="dsc-gone-title">{t('This server isn’t in Discover any more')}</div>
                            <div className="dsc-gone-text">{t('Its owner may have taken it out, or it was removed. Nothing about it is shown once it leaves.')}</div>
                        </div>
                    </DialogBody>
                    <DialogFooter>
                        <div className="dlg-focus-slot" ref={primarySlot}><ClButton size="sm" onClick={handleClose}>{t('Close')}</ClButton></div>
                    </DialogFooter>
                </>
            ) : (
                <>
                    <div className="dsc-preview-hero">
                        <ListingBanner image={shown?.banner ?? null} token={token} tint={tintOf(shown?.server_id ?? slug)} className="dsc-banner--hero" />
                        <div className="dsc-preview-id">
                            {shown ? <ListingIcon listing={shown} token={token} className="dsc-preview-icon" /> : <span className="dsc-preview-icon dsc-skel" />}
                            <div className="dsc-preview-titles">
                                <h2 className="dsc-preview-name">{title}</h2>
                                {shown && (
                                    <div className="dsc-card-meta">
                                        <MemberCount listing={shown} />
                                        <span className="dsc-dot" aria-hidden="true" />
                                        <span>{categoryLabel(shown.category)}</span>
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                    <DialogBody className="dsc-preview-body">
                        {shown && <div className="dsc-preview-tagline">{shown.tagline}</div>}
                        {shown && shown.tags.length > 0 && <div className="dsc-tags">{shown.tags.map(tag => <span key={tag} className="dsc-tag">#{tag}</span>)}</div>}
                        {data?.description && <div className="dsc-preview-desc">{data.description}</div>}
                        {loadError && <div className="dsc-inline-err" role="alert">{loadError}</div>}
                        {!data && !loadError && <div className="dsc-preview-loading"><span className="dsc-skel w90" /><span className="dsc-skel w70" /></div>}
                        {data && data.rules.length > 0 && (
                            <section className="dsc-preview-sec" aria-label={t('Rules')}>
                                <h3><ScrollText size={14} aria-hidden="true" />{t('Rules')}</h3>
                                <ol className="dsc-rules">
                                    {data.rules.slice(0, RULES_SHOWN).map((r, i) => <li key={i}>{r}</li>)}
                                </ol>
                                {data.rules.length > RULES_SHOWN && <div className="dsc-more">{t('{count, plural, one {and # more rule} other {and # more rules}}', { count: data.rules.length - RULES_SHOWN })}</div>}
                            </section>
                        )}
                        {data && data.channels.length > 0 && (
                            <section className="dsc-preview-sec" aria-label={t('Channels')}>
                                <h3><Hash size={14} aria-hidden="true" />{t('Channels everyone can see')}</h3>
                                <ul className="dsc-chans">
                                    {data.channels.slice(0, CHANNELS_SHOWN).map((c, i) => (
                                        <li key={i}>{c.kind === 'voice' || c.kind === 'huddle' ? <Volume2 size={13} aria-hidden="true" /> : <Hash size={13} aria-hidden="true" />}<span>{c.name}</span></li>
                                    ))}
                                </ul>
                                {data.channels.length > CHANNELS_SHOWN && <div className="dsc-more">{t('{count, plural, one {and # more} other {and # more}}', { count: data.channels.length - CHANNELS_SHOWN })}</div>}
                            </section>
                        )}
                        <div className="dsc-e2ee-note">
                            <Lock size={13} aria-hidden="true" />
                            <span>{t('Messages here are end-to-end encrypted, like everywhere in Cipherline. You read them after you join; Cipherline can’t read them at all.')}</span>
                        </div>
                    </DialogBody>
                    {joinError && <DialogError>{joinError}</DialogError>}
                    <DialogFooter hint={shown && !member ? (
                        <button type="button" className="dsc-report-link" onClick={() => onReport(shown)} data-testid="dsc-report-open">
                            <Flag size={13} aria-hidden="true" />{t('Report server')}
                        </button>
                    ) : undefined}>
                        <ClButton variant="ghost" size="sm" onClick={handleClose}>{t('Close')}</ClButton>
                        <div className="dlg-focus-slot" ref={primarySlot} data-testid="dsc-join">
                            <ClButton size="sm" className="dlg-busy" disabled={!shown || joining} onClick={() => void join()}>
                                <BusyLabel busy={joining}>{member ? t('Open server') : t('Join server')}</BusyLabel>
                            </ClButton>
                        </div>
                    </DialogFooter>
                </>
            )}
        </ClModal>
    );
};
