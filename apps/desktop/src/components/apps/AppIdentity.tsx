/**
 * Bot platform T8: how an app or webhook is shown next to its posts: an avatar (the bot's encrypted picture when it has
 * one, contract 9.5.e, else a lettered tile) and the BOT / WEBHOOK tag (owner 2026-12-11: "bots", never "apps") (with
 * the verified tick for a verified bot). The tag is drawn by the app, beside the name, outside any card_style box, so a
 * bot cannot pass itself off as a person.
 *
 * Pictures: `image` is the wire ref (`raw.app.icon`, palette / list `icon`, profile `banner`) and `source` says which
 * read route serves it. The letter tile shows while it loads and whenever it fails (unset, refused, sha mismatch,
 * offline): the picture only replaces it once it decrypted. Webhook avatars are NOT drawn here: they use
 * components/server/webhooks/WebhookAvatar.tsx (role-icon design, the server emoji pipeline).
 */
import React, { useLayoutEffect, useRef, useState } from 'react';
import { BadgeCheck, Server } from 'lucide-react';
import type { Bots } from '@cipherline/shared';
import { botStatusText } from '../../utils/apps/botStatus';

export { botStatusText };
import { useClTooltip } from '../cl';
import { t } from '../../i18n';
import { knownAppIcon, noteAppIcon, type AppImage, type AppImageSource } from '../../utils/apps/appImages';
import { appIconSource, useAppImage } from './useAppImage';
import { hueOf } from '../../utils/apps/botHue';
import './apps.css';


export interface AppAvatarProps {
    id: string;
    name: string;
    size?: number;
    className?: string;
    /** The encrypted picture (null / absent = letter tile). */
    image?: AppImage | null;
    /** Where `image` is read from; required for the picture to load. */
    source?: AppImageSource | null;
}

export const AppAvatar: React.FC<AppAvatarProps> = ({ id, name, size = 40, className, image, source }) => {
    if (image && source?.kind === 'app' && source.which === 'icon') noteAppIcon(source.appId, image);
    const url = useAppImage(image, source);
    const letter = Array.from(name.trim())[0]?.toUpperCase() ?? '?';
    return (
        <div
            className={['app-avatar', url ? 'app-avatar--pic' : '', className ?? ''].filter(Boolean).join(' ')}
            style={{ width: size, height: size, fontSize: Math.round(size * 0.42), ['--app-hue' as string]: String(hueOf(id)) }}
            aria-hidden="true"
            data-app-avatar={url ? 'picture' : 'letter'}
        >
            {url ? <img src={url} alt="" draggable={false} className="app-avatar-img" /> : letter}
        </div>
    );
};

/** A bot's avatar when only its id is known (pending / private rows): the last icon seen for it, else the letter. */
export const KnownAppAvatar: React.FC<{ appId: string; name: string; size?: number; className?: string }> = ({ appId, ...rest }) => {
    const icon = knownAppIcon(appId);
    return <AppAvatar id={appId} {...rest} image={icon} source={icon ? appIconSource(appId) : null} />;
};

/**
 * The banner strip at the top of a bot's profile card. Without a picture (or until it decrypted) it is a flat neutral
 * surface, never a gradient.
 */
export const AppBanner: React.FC<{ appId: string; image?: AppImage | null; height?: number; className?: string }> = ({ appId, image, height = 96, className }) => {
    const url = useAppImage(image, image ? { kind: 'app', appId, which: 'banner' } : null);
    return (
        <div className={['app-banner', className ?? ''].filter(Boolean).join(' ')} style={{ height }} aria-hidden="true" data-app-banner={url ? 'picture' : 'plain'}>
            {url && <img src={url} alt="" draggable={false} className="app-banner-img" />}
        </div>
    );
};

export const AppTag: React.FC<{ kind: 'app' | 'webhook'; verified?: boolean }> = ({ kind, verified }) => {
    const tip = useClTooltip(
        kind === 'webhook'
            ? t('Posted by a webhook, not a person.')
            : verified ? t('A verified bot. Cipherline checked who runs it.') : t('A bot, not a person.'),
    );
    return (
        <>
            <span {...tip.anchorProps} aria-describedby={tip.describedBy} className={`app-tag app-tag--${kind}`}>
                {verified && kind === 'app' && <BadgeCheck size={11} strokeWidth={2.6} aria-hidden="true" />}
                {kind === 'webhook' ? t('WEBHOOK') : t('BOT')}
            </span>
            {tip.tooltip}
        </>
    );
};

// ── Bot status line + bio (contract 9.5.f, branch claude/bot-parity-status) ──

/**
 * A bot's status line: developer-set plain text under its name (not presence; bots have no online/offline). One line,
 * ellipsis, the full text in the native tooltip. Renders nothing without a status.
 */
export const BotStatusLine: React.FC<{ status: Bots.BotStatus | null | undefined; className?: string }> = ({ status, className }) => {
    if (!status) return null;
    const text = botStatusText(status);
    return (
        <div className={['app-bot-status', className ?? ''].filter(Boolean).join(' ')} title={text} data-bot-status={status.type}>
            {text}
        </div>
    );
};

/**
 * A bot's bio (the app description): plain text, newlines kept, wraps any long word, clamped to `lines` with a
 * "Show more" toggle that only appears when the text is actually cut. Keyboard: the toggle is a real button.
 */
export const AppBio: React.FC<{ text: string | null | undefined; lines?: number; className?: string }> = ({ text, lines = 4, className }) => {
    const ref = useRef<HTMLDivElement>(null);
    const [open, setOpen] = useState(false);
    const [cut, setCut] = useState(false);
    const shown = (text ?? '').slice(0, 400);
    useLayoutEffect(() => {
        const el = ref.current;
        if (!el || open) return;
        const measure = () => setCut(el.scrollHeight - el.clientHeight > 1);
        measure();
        const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
        ro?.observe(el);
        return () => ro?.disconnect();
    }, [shown, open, lines]);
    if (!shown) return null;
    return (
        <div className={['app-bio', className ?? ''].filter(Boolean).join(' ')}>
            <div ref={ref} className={`app-bio-text${open ? '' : ' app-bio-text--clamped'}`} style={open ? undefined : { WebkitLineClamp: lines }} data-app-bio>
                {shown}
            </div>
            {(cut || open) && (
                <button type="button" className="app-bio-more" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
                    {open ? t('Show less') : t('Show more')}
                </button>
            )}
        </div>
    );
};

/**
 * A bot's profile card: banner, picture overlapping it, name + BOT tag, its status line, a short line under it and
 * its bio. Used by the install review and the popover from a bot's post or the member list.
 */
/** Shown on an installed bot that Cipherline runs; a self-hosted bot can be moved there after it was added. */
export const HostedNote: React.FC = () => (
    <div className="app-hosted-note">
        <Server size={13} aria-hidden="true" />
        <span>{t('Runs on Cipherline: what you send it can be read there.')}</span>
    </div>
);

export const AppProfileCard: React.FC<{
    appId: string;
    name: string;
    verified?: boolean;
    icon?: AppImage | null;
    banner?: AppImage | null;
    sub?: React.ReactNode;
    description?: string | null;
    status?: Bots.BotStatus | null;
    /** The bot's program is not connected: says so in place of its status line. */
    offline?: boolean;
    children?: React.ReactNode;
}> = ({ appId, name, verified, icon, banner, sub, description, status, offline, children }) => (
    <div className="app-profile">
        <AppBanner appId={appId} image={banner} />
        <div className="app-profile-body">
            <div className="app-profile-avatar-ring">
                <AppAvatar id={appId} name={name} size={64} image={icon} source={icon ? appIconSource(appId) : null} />
            </div>
            <div className="app-card-title"><span className="app-card-name">{name}</span><AppTag kind="app" verified={verified} /></div>
            {offline ? (
                <div className="app-profile-status flex items-center gap-1.5 text-[12px] text-cl-faint">
                    <span aria-hidden className="w-2 h-2 rounded-full border-2 border-current" />{t('Offline')}
                </div>
            ) : <BotStatusLine status={status} className="app-profile-status" />}
            {sub && <div className="app-card-sub">{sub}</div>}
            {description && (
                <>
                    <div className="app-section-label app-profile-about">{t('About')}</div>
                    <AppBio text={description} />
                </>
            )}
            {children}
        </div>
    </div>
);

/**
 * The top of a bot DM (or any one-bot view): picture, name + BOT tag, status line. The desktop has no bot DM
 * conversation view yet (T8 follow-up); this is the header it uses when it lands.
 */
export const BotIdentityHeader: React.FC<{
    appId: string;
    name: string;
    verified?: boolean;
    icon?: AppImage | null;
    status?: Bots.BotStatus | null;
    onOpenProfile?: (anchor: HTMLElement) => void;
}> = ({ appId, name, verified, icon, status, onOpenProfile }) => {
    const inner = (
        <>
            <AppAvatar id={appId} name={name} size={28} image={icon} source={icon ? appIconSource(appId) : null} />
            <span className="app-bot-header-text">
                <span className="app-card-title"><span className="app-card-name">{name}</span><AppTag kind="app" verified={verified} /></span>
                <BotStatusLine status={status} />
            </span>
        </>
    );
    return onOpenProfile
        ? <button type="button" className="app-bot-header" onClick={(e) => onOpenProfile(e.currentTarget)} aria-label={t('{app} profile', { app: name })}>{inner}</button>
        : <div className="app-bot-header">{inner}</div>;
};
