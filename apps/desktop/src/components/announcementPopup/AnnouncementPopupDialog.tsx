/**
 * The announcement pop-up itself: an admin-authored message from the
 * Cipherline team (title, text, a picture OR a YouTube video, up to three
 * link buttons). When it opens is AnnouncementPopupHost's business.
 *
 * House frame (DialogFrame): header (accent icon tile, title, close X),
 * body (media + text), footer ("From the Cipherline team" + the buttons).
 *
 * Video, privacy first:
 *   - the poster is one JPEG from i.ytimg.com, fetched through the main
 *     process (no cookies, no referrer) and only now that the pop-up is on
 *     screen; with "Load images from links" set to Never it fetches nothing
 *     and draws a plain poster instead;
 *   - the player (youtube-nocookie.com, YouTube's privacy-enhanced mode) is
 *     mounted only when the member presses Play, built from the 11-character
 *     id alone, never from a URL the server sent.
 * While the video plays, a click outside the card does not close it (an
 * accidental click would end the video); Escape and the X still do.
 *
 * Text is plain text (React text nodes), never HTML.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ExternalLink, Megaphone, Play, ShieldCheck, X } from 'lucide-react';
import { ClButton, ClModal } from '../cl';
import { DialogBody, DialogFooter, DialogHeader, useInitialFocus, type DialogTone } from '../dialog/DialogFrame';
import { useModalExit } from '../../hooks/useModalExit';
import { usePrivacySettings } from '../../hooks/usePrivacySettings';
import { useRemoteThumb } from '../embeds/useRemoteThumb';
import { youTubeThumbUrls } from '../../utils/youtubeLink';
import { resolveAnnouncementIcon } from '../../utils/announcements';
import { popupParagraphs, popupVideoSrc, type PopupButton, type PopupView } from '../../utils/announcementPopups';
import { openExternalLink } from '../../utils/openExternalLink';
import '../../styles/announcement-popup.css';
import * as i18n from '../../i18n';

const TONE: Record<string, DialogTone> = { info: 'default', neutral: 'default', warn: 'warn', danger: 'danger' };

const PopupVideoFrame: React.FC<{ popup: PopupView; playing: boolean; onPlay: () => void }> = ({ popup, playing, onPlay }) => {
    const v = popup.video!;
    const { settings } = usePrivacySettings();
    const thumbUrls = useMemo(() => youTubeThumbUrls(v.id), [v.id]);
    const thumb = useRemoteThumb(thumbUrls, settings.imageAutoLoad !== 'never');
    return (
        <div className={`apop-media apop-video${v.short ? ' is-short' : ''}${playing ? ' is-playing' : ''}`}>
            {playing ? (
                <iframe
                    // Built from the id + offset only. origin= and the referrer policy are what
                    // YouTube's embed needs under our page-level no-referrer (see YouTubeEmbed.tsx).
                    src={popupVideoSrc(v, window.location.origin)}
                    referrerPolicy="strict-origin-when-cross-origin"
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                    allowFullScreen
                    title={i18n.t('YouTube: {title}', { title: popup.title })}
                />
            ) : (
                <button type="button" className="apop-poster" onClick={onPlay} aria-label={i18n.t('Play the video: {title}', { title: popup.title })}>
                    {thumb ? <img src={thumb} alt="" draggable={false} /> : <span className="apop-poster-blank" aria-hidden="true" />}
                    <span className="apop-poster-shade" aria-hidden="true" />
                    <span className="apop-play" aria-hidden="true"><Play size={26} fill="currentColor" strokeWidth={0} /></span>
                    <span className="apop-site" aria-hidden="true">{i18n.t('YouTube · privacy mode')}</span>
                </button>
            )}
        </div>
    );
};

const PopupImage: React.FC<{ src: string; alt: string }> = ({ src, alt }) => (
    <div className="apop-media apop-image"><img src={src} alt={alt} draggable={false} /></div>
);

export interface AnnouncementPopupDialogProps {
    popup: PopupView;
    /** blob: URL of the picture, when the pop-up has one and it loaded. */
    imageUrl: string | null;
    /** Closed by the member (X, Escape, Got it / Close, or a link button). */
    onClose: () => void;
}

export const AnnouncementPopupDialog: React.FC<AnnouncementPopupDialogProps> = ({ popup, imageUrl, onClose }) => {
    const { closing, handleClose } = useModalExit(onClose, 200);
    const [playing, setPlaying] = useState(false);
    const primarySlot = useRef<HTMLDivElement>(null);
    useInitialFocus(primarySlot, !closing);
    const Icon = resolveAnnouncementIcon(popup.icon) ?? Megaphone;
    const tone = TONE[popup.color] ?? 'default';
    const paras = popupParagraphs(popup.body);
    const titleId = `apop-title-${popup.id}`;

    // A cross-origin player keeps playing in a detached frame on some engines; unmount it first.
    useEffect(() => { if (closing) setPlaying(false); }, [closing]);

    const primary = popup.buttons.filter((b) => b.style === 'primary');
    const secondary = popup.buttons.filter((b) => b.style !== 'primary');
    const openLink = (b: PopupButton) => {
        void openExternalLink(b.url);
        handleClose();
    };
    const hasMedia = !!popup.video || !!imageUrl;

    return (
        <ClModal
            open={!closing}
            onClose={handleClose}
            width={hasMedia || popup.buttons.length >= 3 ? 600 : 480}
            label={popup.title}
            closeOnOverlay={!playing}
            cardClassName={`dlg-card apop-card apop--${popup.color}${hasMedia ? ' apop-card--media' : ''}`}
            overlayStyle={{ zIndex: 10001 }}
        >
            <DialogHeader
                icon={<Icon size={18} strokeWidth={2.2} />}
                tone={tone}
                title={popup.title}
                titleId={titleId}
                trailing={(
                    <button type="button" className="apop-close" aria-label={i18n.t('Close')} onClick={handleClose}>
                        <X size={16} aria-hidden="true" />
                    </button>
                )}
            />
            <DialogBody className="apop-body">
                {popup.video
                    ? <PopupVideoFrame popup={popup} playing={playing} onPlay={() => setPlaying(true)} />
                    : imageUrl ? <PopupImage src={imageUrl} alt={popup.image_alt ?? ''} /> : null}
                {paras.length > 0 && (
                    <div className="apop-text">
                        {paras.map((p, i) => <div key={i} className="apop-para">{p}</div>)}
                    </div>
                )}
            </DialogBody>
            <DialogFooter
                hint={<><ShieldCheck size={14} aria-hidden="true" /><span>{i18n.t('From the Cipherline team')}</span></>}
            >
                {secondary.map((b, i) => (
                    <ClButton key={`s${i}`} variant="ghost" size="sm" onClick={() => openLink(b)}>
                        {b.label}<ExternalLink size={13} aria-hidden="true" className="apop-ext" />
                    </ClButton>
                ))}
                {primary.length > 0 && (
                    <ClButton variant="ghost" size="sm" onClick={handleClose}>{i18n.t('Close')}</ClButton>
                )}
                <div className="dlg-focus-slot apop-primary" ref={primarySlot}>
                    {primary.length > 0
                        ? primary.map((b, i) => (
                            <ClButton key={`p${i}`} size="sm" onClick={() => openLink(b)}>
                                {b.label}<ExternalLink size={13} aria-hidden="true" className="apop-ext" />
                            </ClButton>
                        ))
                        : <ClButton size="sm" onClick={handleClose}>{i18n.t('Got it')}</ClButton>}
                </div>
            </DialogFooter>
        </ClModal>
    );
};

export default AnnouncementPopupDialog;
