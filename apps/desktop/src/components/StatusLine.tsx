import React from 'react';
import { useAppStatusDetail } from '../miniapps/abilities/status/view';
import { AppTile } from '../miniapps/ui/AppIdentity';
import { customStatusLabel, parseStatusEmoji, statusLineModel } from '../utils/customStatus';
import type { FriendStatusEntry } from '../utils/userStatusModel';
import { personalStatusEmoji } from './personalStatusEmoji';
import { ActivitySourceIcon } from './integrations/PlatformLogo';
import { activityLine, activityTip, useListening } from '../utils/integrations/listening';
import { t } from '../i18n';

/**
 * The status emoji slot. A unicode emoji renders as text. A personal custom
 * emoji (`cl:p_<id>`) renders through `renderCustom` (see `personalStatusEmoji`
 * below); without it, or for any other `cl:` value, nothing - never the raw token.
 */
export const StatusEmoji: React.FC<{
    value: string | null | undefined;
    className?: string;
    renderCustom?: (ref: string) => React.ReactNode;
}> = ({ value, className, renderCustom }) => {
    const parsed = parseStatusEmoji(value);
    if (!parsed) return null;
    if (parsed.kind === 'custom') return renderCustom ? <>{renderCustom(parsed.ref)}</> : null;
    return <span className={className} aria-hidden="true">{parsed.value}</span>;
};

type EntryLike = Pick<FriendStatusEntry, 'status' | 'custom_status_text' | 'custom_status_emoji' | 'custom_status_expires_at' | 'current_game' | 'on_mobile'> & Partial<Pick<FriendStatusEntry, 'current_game_detail'>>;

interface StatusLineProps {
    entry: EntryLike | null | undefined;
    className?: string;
    style?: React.CSSProperties;
    /** Whose status this is: lets a personal-emoji status be fetched under their audience gate. */
    userId?: string | null;
    /** Play an animated personal emoji (the profile card); lists show its first frame unless hovered. */
    animate?: boolean;
    /** Controller size beside a custom status. */
    iconSize?: number;
    /** Game-only rendering (no custom status): defaults to "Playing <game>". */
    renderGame?: (game: string) => React.ReactNode;
    /** Nothing to say (no custom status, no game): e.g. the plain status label. */
    fallback?: React.ReactNode;
}

/**
 * The line under a name. Custom status wins over the game. When there is also
 * a game, NO controller is drawn after the status (owner, 2026-11-18: the avatar
 * already carries the controller badge, two looked bad); "Playing <game>" is on
 * the line's tooltip instead. The
 * decision itself is `statusLineModel` (utils/customStatus.ts); this only draws
 * it, truncated, with the full text as the tooltip.
 */
export const StatusLine: React.FC<StatusLineProps> = ({ entry, className, style, userId, animate = false, iconSize = 12, renderGame, fallback = null }) => {
    // An app's status: its lines open here for members who can use the app.
    const detail = useAppStatusDetail(userId, entry?.current_game_detail);
    const m = statusLineModel(entry && detail !== entry.current_game_detail ? { ...entry, current_game_detail: detail } : entry);
    // "Listening to ..." (friends only, utils/integrations/listening.ts) ranks like a
    // game but below one: a game wins the line; with a custom status, a small note
    // sits beside it as the controller does. Surfaces that keep the game OFF this
    // line (renderGame returns null) keep the listening text off it too.
    const heard = useListening(entry && entry.status !== 'offline' ? userId : null);
    // A song's line and its tooltip name the artist only; the song title is for the profile
    // (activityLine). A video keeps the full "Watching <title> — <channel>" tooltip.
    const listeningTip = heard ? (heard.kind === 'listening' ? activityLine(heard) : activityTip(heard)) : null;
    // The platform's logo (Spotify, YouTube, ...; else the note / the TV), never the cover:
    // album art is for profile views only (ProfileActivityRow), and a list of status
    // lines must not fetch a cover per row (utils/integrations/listeningArt.ts).
    const activityText = !renderGame || renderGame('') !== null;
    if (m.kind === 'none') {
        if (heard && activityText) {
            return (
                // A block-level flex row (not inline-flex): an inline-flex box sizes to its text,
                // so inside a truncating parent a long video title was clipped mid-letter with no
                // ellipsis; as a block it takes the parent's width and the title ellipsizes.
                <span className={['flex items-center gap-1 min-w-0 max-w-full overflow-hidden', className ?? ''].filter(Boolean).join(' ')} style={style} title={listeningTip ?? undefined} data-testid="status-line-listening">
                    <ActivitySourceIcon kind={heard.kind} source={heard.source} size={iconSize} className="shrink-0 text-cl-ok-text" />
                    <span className="truncate min-w-0">{activityLine(heard)}</span>
                </span>
            );
        }
        return <>{fallback}</>;
    }
    if (m.kind === 'game') {
        // An app's status (apps contract §38): its icon and "In <app>", wherever a game would show.
        const appId = entry?.current_game_detail?.app;
        if (appId && (!renderGame || renderGame('') !== null)) {
            return (
                <span className={['flex items-center gap-1 min-w-0 max-w-full', className ?? ''].filter(Boolean).join(' ')} style={style} title={m.gameTooltip ?? undefined}>
                    <AppTile appId={appId} name={m.game!} size={iconSize} className="shrink-0" />
                    <span className="truncate min-w-0">{t('In {app}', { app: m.game })}</span>
                </span>
            );
        }
        // The tooltip carries the Rich Presence lines (round, score) when shared.
        // One line, ellipsis when it does not fit (owner, 2026-11-20: a long title wrapped in the
        // member list). `block` because overflow/text-overflow do nothing on an inline box;
        // `min-w-0 max-w-full` so a flex/grid parent lets it shrink instead of growing the row.
        // The full title stays on the tooltip.
        return <span className={['block truncate min-w-0 max-w-full', className ?? ''].filter(Boolean).join(' ')} style={style} title={m.gameTooltip ?? undefined}>{renderGame ? renderGame(m.game!) : t('Playing {game}', { game: m.game })}</span>;
    }
    const label = customStatusLabel(m);
    // custom+game: the game rides on the tooltip, under the status text.
    const tip = [label, m.kind === 'custom+game' ? m.gameTooltip : null].filter(Boolean).join('\n');
    return (
        <span
            className={['flex items-center gap-1 min-w-0', className ?? ''].filter(Boolean).join(' ')}
            style={style}
            title={tip || undefined}
            data-testid="status-line"
        >
            <StatusEmoji value={m.emoji} className="shrink-0" renderCustom={personalStatusEmoji(userId, animate)} />
            {m.text && <span className="truncate min-w-0">{m.text}</span>}
            {m.kind === 'custom' && heard && (
                <span className="shrink-0 inline-flex items-center text-cl-ok-text" title={listeningTip ?? undefined} data-testid="status-line-listening">
                    <ActivitySourceIcon kind={heard.kind} source={heard.source} size={iconSize} />
                </span>
            )}
        </span>
    );
};
