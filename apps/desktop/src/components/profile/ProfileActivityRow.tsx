import React, { useEffect, useState } from 'react';
import { AppTile } from '../../miniapps/ui/AppIdentity';
import { StatusJoinButton } from '../../miniapps/abilities/status/JoinButton';
import { ExternalLink, Flag, Radio } from 'lucide-react';
import { GameControllerIcon } from '../GameControllerIcon';
import { ProfileLinkIcon } from '../ProfileLinkIcon';
import { isIconPlatform } from '../../utils/profileLinks';
import { safeImageSrc } from '../../utils/safeMediaUrl';
import { openExternalLink } from '../../utils/openExternalLink';
import { ActivitySourceIcon } from '../integrations/PlatformLogo';
import { useContextMenu } from '../../hooks/useContextMenu';
import { MenuHost } from '../primitives/MenuHost';
import type { ProfileActivity } from './integrationTypes';
import { needsTick, type GameDetail } from '../../utils/richPresence';
import { detailSummary, partyLine, timeLine } from '../../utils/richPresenceText';
import * as i18n from '../../i18n';

/**
 * "Playing / Listening to / Watching / Streaming" - what someone is doing now.
 * Data: hooks/useProfileActivity.ts (INTEGRATION_SLOTS.md). Every activity gets
 * its own row: on the preview popover (`compact`: one line of detail) and on the
 * full profile (`full`: with art, detail and a live progress bar).
 */

const KIND_LABEL: Record<ProfileActivity['kind'], string> = {
    get playing() { return i18n.t('Playing'); }, get listening() { return i18n.t('Listening to'); }, get watching() { return i18n.t('Watching'); }, get streaming() { return i18n.t('Streaming'); },
};

/**
 * A plain cube: the stand-in for a block game (Minecraft) when no picture is
 * available. Original geometry in the row's own colour, not any publisher's art.
 */
const BlockGlyph: React.FC<{ size: number }> = ({ size }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
        <path d="M12 2.5 20.5 7 12 11.5 3.5 7z" opacity=".95" />
        <path d="M3.5 8.2 11.2 12.3v9L3.5 17z" opacity=".6" />
        <path d="M20.5 8.2 12.8 12.3v9l7.7-4.3z" opacity=".35" />
    </svg>
);

/** "Playing", or "In" for an app's status (apps contract §38). */
const kindLabel = (a: ProfileActivity): string => (a.rich?.app ? i18n.t('In') : KIND_LABEL[a.kind]);

const SourceIcon: React.FC<{ a: ProfileActivity; size: number }> = ({ a, size }) => {
    if (a.rich?.app) return <AppTile appId={a.rich.app} name={a.title} size={size + 8} />;
    if (a.source === 'game' && a.glyph === 'block') return <BlockGlyph size={size} />;
    if (a.source === 'game') return <GameControllerIcon size={size} />;
    // The platform's logo (Spotify, YouTube, Netflix, ...), else the music note / the TV.
    if (a.kind === 'listening' || a.kind === 'watching') return <ActivitySourceIcon kind={a.kind} source={a.source} size={size} />;
    if (isIconPlatform(a.source)) return <ProfileLinkIcon platform={a.source} size={size} />;
    if (a.kind === 'streaming') return <Radio size={size} aria-hidden="true" />;
    return <GameControllerIcon size={size} />;
};

const fmt = (ms: number) => {
    const s = Math.max(0, Math.floor(ms / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** A live position, ticking once a second only while it is on screen. */
const Progress: React.FC<{ p: NonNullable<ProfileActivity['progress']> }> = ({ p }) => {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const t = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(t);
    }, []);
    const at = Math.min(p.durationMs, Math.max(0, now - p.startedAt));
    const f = p.durationMs > 0 ? at / p.durationMs : 0;
    return (
        <span className="pfa-prog" aria-label={i18n.t('{at} of {durationMs}', { at: fmt(at), durationMs: fmt(p.durationMs) })}>
            <span className="pfa-bar"><i style={{ transform: `scaleX(${f})` }} /></span>
            <span className="pfa-time" aria-hidden="true"><span>{fmt(at)}</span><span>{fmt(p.durationMs)}</span></span>
        </span>
    );
};

/** Re-render once a second while mounted (only used where a clock is shown). */
function useNow(active: boolean): number {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        if (!active) return;
        const t = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(t);
    }, [active]);
    return now;
}

/**
 * A game's Rich Presence lines under its title (full profile): "Ranked • Round 3",
 * "Score 2 – 1", "Party 2 of 5 · 12:34 elapsed". Plain text from the player's
 * game (validated in main, at the bridge and by the API); the clock ticks live.
 */
export const RichLines: React.FC<{ d: GameDetail }> = ({ d }) => {
    const now = useNow(needsTick(d));
    const party = partyLine(d);
    const time = timeLine(d, now);
    const meta = [party, time].filter(Boolean).join(' \u00b7 ');
    return (
        <span className="pfa-rich" data-testid="profile-activity-rich">
            {d.details && <span className="pfa-detail">{d.details}</span>}
            {d.state && <span className="pfa-detail">{d.state}</span>}
            {meta && <span className="pfa-meta">{meta}</span>}
        </span>
    );
};

/** Compact rows: "Party 2 of 5 · 12:34 elapsed" under the one-liner, ticking; nothing when neither exists. */
const CompactMeta: React.FC<{ d: GameDetail }> = ({ d }) => {
    const now = useNow(needsTick(d));
    const meta = [partyLine(d), timeLine(d, now)].filter(Boolean).join(' \u00b7 ');
    return meta ? <span className="pfa-meta" data-testid="profile-activity-rich-meta">{meta}</span> : null;
};
const hasMeta = (d: GameDetail | null | undefined): d is GameDetail => !!d && (d.partyMax !== null || d.start !== null || d.end !== null);

/** Wraps the one-liner and its meta line in a column only when there IS a meta line (no layout change otherwise). */
const StackIf: React.FC<{ on: boolean; children: React.ReactNode }> = ({ on, children }) =>
    on ? <span className="pfa-stack">{children}</span> : <>{children}</>;

/** The compact one-liner's detail: the Rich Presence summary when there is one. */
const lineDetail = (a: ProfileActivity): string | null => (a.rich ? detailSummary(a.rich) : null) ?? a.detail ?? null;

/**
 * A friend's end-to-end encrypted cover can be reported (the server cannot see
 * it, so the reporter's device attaches it). Reporting lives on the row's
 * right-click menu rather than a visible button, like the rest of the app's
 * per-item actions. The keyboard menu key / Shift+F10 opens it too: that
 * contextmenu event carries no pointer position, so the menu anchors to the row.
 */
const Row: React.FC<{ a: ProfileActivity; full: boolean; open?: OpenProfile }> = ({ a, full, open }) => {
    const ctx = useContextMenu();
    const row = open && !full ? <OpenableRow a={a} open={open} /> : <RowBody a={a} full={full} />;
    if (!a.report) return row;
    const report = a.report;
    const onContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
        const r = e.currentTarget.getBoundingClientRect();
        const keyboard = e.clientX === 0 && e.clientY === 0;
        e.preventDefault();
        e.stopPropagation();
        ctx.open(keyboard ? { clientX: r.left + 12, clientY: r.bottom } : e, [
            { icon: <Flag size={14} aria-hidden="true" />, label: i18n.t('Report this cover'), danger: true, onSelect: report },
        ]);
    };
    return (
        <div className="pfa-item" data-testid="profile-activity-reportable" onContextMenu={onContextMenu}>
            {row}
            <MenuHost>{ctx.menu}</MenuHost>
        </div>
    );
};

/** On the preview card, clicking a row opens the full profile; `label` names whose. */
export interface OpenProfile { onOpen: () => void; label: string }

/**
 * A row on the preview card: the row opens the full profile, and only the title is
 * a link to the song or video. The link icon shows only while the link is hovered,
 * and sits over the text rather than taking room from it, so the name and artist
 * get the whole line the rest of the time.
 *
 * The title is an inline span rather than a button: a button is one unbreakable box,
 * so a long title would vanish whole instead of ending in an ellipsis. The row's
 * click target is a separate button stretched behind the text, since a button cannot
 * hold another control.
 */
const OpenableRow: React.FC<{ a: ProfileActivity; open: OpenProfile }> = ({ a, open }) => {
    const art = safeImageSrc(a.art ?? null);
    const detail = lineDetail(a);
    const text = `${kindLabel(a)} ${a.title}${detail ? ` \u00b7 ${detail}` : ''}`;
    const url = a.url;
    const linkLabel = a.linkLabel ?? i18n.t('Open {aTitle} in your browser', { aTitle: a.title });
    const follow = (e: React.SyntheticEvent) => {
        e.stopPropagation();
        if (url) openExternalLink(url);
    };
    return (
        <div className="pfa-row" data-variant="compact" data-opens-profile="" data-link={url ? (a.linkLabel ? 'item' : 'url') : undefined}>
            <button type="button" className="pfa-open" aria-label={`${open.label}. ${text}`} title={text}
                onClick={(e) => { e.stopPropagation(); open.onOpen(); }} />
            <span className="pfa-art" data-kind={a.kind} data-source={a.source} data-shape={art ? a.artShape ?? undefined : undefined}>
                {art ? <img key={art} src={art} alt="" draggable={false} /> : <SourceIcon a={a} size={14} />}
            </span>
            <StackIf on={hasMeta(a.rich)}>
                <span className="pfa-line">
                    {kindLabel(a)}{' '}
                    {url ? (
                        <span className="pfa-link" role="link" tabIndex={0} aria-label={linkLabel} title={linkLabel} onClick={follow}
                            onKeyDown={(e) => { if (e.key === 'Enter') follow(e); }}>
                            <b>{a.title}</b>
                        </span>
                    ) : <b>{a.title}</b>}
                    {detail && <span className="pfa-detail"> · {detail}</span>}
                </span>
                {hasMeta(a.rich) && <CompactMeta d={a.rich} />}
            </StackIf>
            {url && <ExternalLink className="pfa-ext" size={12} aria-hidden="true" data-testid="profile-activity-ext" />}
        </div>
    );
};

const RowBody: React.FC<{ a: ProfileActivity; full: boolean }> = ({ a, full }) => {
    const art = safeImageSrc(a.art ?? null);
    const oneLine = lineDetail(a);
    // The whole text, for when it is cut short with an ellipsis (long video titles).
    const text = `${kindLabel(a)} ${a.title}${oneLine ? ` \u00b7 ${oneLine}` : ''}`;
    const body = (
        <>
            <span className="pfa-art" data-kind={a.kind} data-source={a.source} data-shape={art ? a.artShape ?? undefined : undefined}>
                {/* Keyed by the picture: a better one replaces it in the same box and fades in (no layout change). */}
                {art ? <img key={art} src={art} alt="" draggable={false} /> : <SourceIcon a={a} size={full ? 20 : 14} />}
            </span>
            {full ? (
                <span className="pfa-txt">
                    <span className="pfa-kind">{kindLabel(a)}</span>
                    <b className="pfa-title">{a.title}</b>
                    {a.rich ? <RichLines d={a.rich} /> : a.detail && <span className="pfa-detail">{a.detail}</span>}
                    {a.progress && <Progress p={a.progress} />}
                </span>
            ) : (
                // One line: "Listening to <b>Song</b> · Artist".
                <StackIf on={hasMeta(a.rich)}>
                    <span className="pfa-line">
                        {kindLabel(a)} <b>{a.title}</b>{oneLine && <span className="pfa-detail"> · {oneLine}</span>}
                    </span>
                    {hasMeta(a.rich) && <CompactMeta d={a.rich} />}
                </StackIf>
            )}
        </>
    );
    if (a.url) {
        const url = a.url;
        const label = a.linkLabel ?? (a.detail ? i18n.t('{KIND_LABEL} {aTitle}, {detail}. Opens in your browser.', { KIND_LABEL: kindLabel(a), aTitle: a.title, detail: a.detail }) : i18n.t('{KIND_LABEL} {aTitle}. Opens in your browser.', { KIND_LABEL: kindLabel(a), aTitle: a.title }));
        // A media link names where it goes first ("Open Midnight City on Spotify"), then what is playing.
        return (
            <button type="button" className="pfa-row" data-variant={full ? 'full' : 'compact'} data-link={a.linkLabel ? 'item' : 'url'}
                onClick={(e) => { e.stopPropagation(); openExternalLink(url); }}
                aria-label={a.linkLabel ? `${label}. ${text}` : label}
                title={a.linkLabel ? `${label}\n${text}` : text}>
                {body}
                <ExternalLink className="pfa-ext" size={full ? 14 : 12} aria-hidden="true" data-testid="profile-activity-ext" />
            </button>
        );
    }
    return <div className="pfa-row" data-variant={full ? 'full' : 'compact'} title={text}>{body}</div>;
};

export const ProfileActivityRow: React.FC<{
    activities: readonly ProfileActivity[];
    variant: 'compact' | 'full';
    className?: string;
    /** Preview card only: what clicking a row does. */
    open?: OpenProfile;
}> = ({ activities, variant, className, open }) => {
    if (activities.length === 0) return null;
    const full = variant === 'full';
    return (
        <div className={`pfa${className ? ` ${className}` : ''}`} data-testid="profile-activity">
            {activities.map((a, i) => (
                <React.Fragment key={`${a.kind}:${a.source}:${a.title}:${i}`}>
                    <Row a={a} full={full} open={open} />
                    {a.join && <StatusJoinButton {...a.join} className="pfa-app-join" />}
                </React.Fragment>
            ))}
        </div>
    );
};

export default ProfileActivityRow;
