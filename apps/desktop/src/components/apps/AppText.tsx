/**
 * Bot platform T8: text a bot wrote (message content, embed fields, V2 text displays), drawn with the app's own
 * markdown renderer (components/formatting). No HTML pass-through; bare https links open through the shared
 * leaving-Cipherline gate; mention tokens (`<@id>`, `<@&id>`, `<#id>`) are shown as quiet names, never as pings
 * (who gets notified was decided by the server-checked `declared` block, not by the text). A channel the reader can
 * see, and a member, can be clicked, whether the bot wrote the token or plain `#name` / `@name`.
 */
import React from 'react';
import { renderFormatted, type RenderLeaf } from '../formatting/FormattedText';
import { openExternalLink } from '../../utils/openExternalLink';
import { findChannelRefSpans, segmentByChannelSpans, type LinkableChannel } from '../../utils/channelRefs';
import { ChannelRefPill } from '../ChannelRefPill';
import { formatDateTime } from '../../utils/a11y/timeFormat';

const URL_RE = /https:\/\/[^\s<>"'`]+[^\s<>"'`.,;:!?)\]]/g;
const MENTION_RE = /<(@!?|@&|#)([0-9a-f-]{36})>/gi;
/** Discord's time code, `<t:1767225600:R>`: drawn in the reader's own time zone and language. */
const TIME_RE = /<t:(-?\d{1,13})(?::([tTdDfFR]))?>/g;

const TIME_STYLES: Record<string, Intl.DateTimeFormatOptions> = {
    t: { timeStyle: 'short' },
    T: { timeStyle: 'medium' },
    d: { dateStyle: 'short' },
    D: { dateStyle: 'long' },
    f: { dateStyle: 'long', timeStyle: 'short' },
    F: { dateStyle: 'full', timeStyle: 'short' },
};

const RELATIVE_UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
    ['year', 31_536_000], ['month', 2_592_000], ['day', 86_400], ['hour', 3600], ['minute', 60], ['second', 1],
];

/** The words for a time code, or null for a number no calendar can show (the text then stays as written). */
export function formatTimeCode(seconds: number, style = 'f', now = Date.now()): string | null {
    const date = new Date(seconds * 1000);
    if (Number.isNaN(date.getTime())) return null;
    if (style !== 'R') return formatDateTime(date, undefined, TIME_STYLES[style] ?? TIME_STYLES.f);
    const diff = Math.round((date.getTime() - now) / 1000);
    const [unit, size] = RELATIVE_UNITS.find(([, n]) => Math.abs(diff) >= n) ?? RELATIVE_UNITS[RELATIVE_UNITS.length - 1];
    return new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }).format(Math.round(diff / size), unit);
}

function withTimes(text: string, key: string, names?: AppTextNames): React.ReactNode[] {
    const out: React.ReactNode[] = [];
    let last = 0;
    for (const m of text.matchAll(TIME_RE)) {
        const seconds = Number(m[1]);
        const label = formatTimeCode(seconds, m[2]);
        if (label === null) continue;
        const i = m.index ?? 0;
        if (i > last) out.push(...plainRun(text.slice(last, i), `${key}.t${last}`, false, names));
        out.push(<span key={`${key}.time${i}`} className="app-mention" title={formatTimeCode(seconds, 'F') ?? undefined}>{label}</span>);
        last = i + m[0].length;
    }
    if (!out.length) return plainRun(text, key, false, names);
    if (last < text.length) out.push(...plainRun(text.slice(last), `${key}.t${last}`, false, names));
    return out;
}

/** A plain `@name` a bot typed: not the middle of a word or an email address. */
const AT_NAME_RE = /(?<![\p{L}\p{N}_@.])@([\p{L}\p{N}_.-]{1,32})/gu;

export interface AppTextNames {
    user?: (id: string) => string | null | undefined;
    role?: (id: string) => string | null | undefined;
    channel?: (id: string) => string | null | undefined;
    /** The member a plain `@name` means, if there is one. */
    userId?: (name: string) => string | null | undefined;
    /** Open a member's profile (absent = names are not clickable). */
    onUser?: (id: string, e: React.MouseEvent | React.KeyboardEvent) => void;
    /** Channels of the open server the reader can view (server channels only). */
    channels?: readonly LinkableChannel[] | null;
    onChannel?: (channelId: string) => void;
}

function userPill(id: string, label: string, key: string, names: AppTextNames): React.ReactNode {
    const open = names.onUser;
    if (!open) return <span key={key} className="app-mention">{label}</span>;
    const activate = (e: React.MouseEvent | React.KeyboardEvent) => { e.stopPropagation(); e.preventDefault(); open(id, e); };
    return (
        <span
            key={key}
            role="button"
            tabIndex={0}
            className="app-mention app-mention--link"
            data-app-user={id}
            onClick={activate}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') activate(e); }}
        >
            {label}
        </span>
    );
}

/** Text between tokens: plain `@name` of a member, then links. */
function withPeople(text: string, key: string, names?: AppTextNames): React.ReactNode[] {
    if (!names?.userId || !names.onUser) return linkify(text, key, false);
    const out: React.ReactNode[] = [];
    let last = 0;
    for (const m of text.matchAll(AT_NAME_RE)) {
        const i = m.index ?? 0;
        let name = m[1];
        let id = names.userId(name);
        // "Thanks @sam." ends a sentence: try again without the closing punctuation.
        if (!id && /[.-]+$/.test(name)) { name = name.replace(/[.-]+$/, ''); id = names.userId(name); }
        // Never inside an address: `https://site/@name` stays one link.
        if (!id || /https?:\/\/\S*$/.test(text.slice(0, i))) continue;
        if (i > last) out.push(...linkify(text.slice(last, i), `${key}.p${last}`, false));
        out.push(userPill(id, `@${name}`, `${key}.p${i}.at`, names));
        last = i + 1 + name.length;
    }
    if (last < text.length) out.push(...linkify(text.slice(last), `${key}.p${last}`, false));
    return out;
}

/** Text between tokens: plain `#name` of a channel the reader can see, then people and links. */
function plainRun(text: string, key: string, inLink: boolean, names?: AppTextNames): React.ReactNode[] {
    if (inLink) return [text];
    const channels = names?.channels;
    if (!channels?.length || !names?.onChannel) return withPeople(text, key, names);
    const spans = findChannelRefSpans(text, channels.map((c) => ({ id: c.channel_id, name: c.name })));
    return segmentByChannelSpans(0, text.length, spans).flatMap((seg) => (seg.kind === 'ref'
        ? [<ChannelRefPill key={`${key}.c${seg.span.start}`} channelRef={seg.span.ref} visibleChannels={channels} onNavigate={names.onChannel} />]
        : withPeople(text.slice(seg.from, seg.to), `${key}.t${seg.from}`, names)));
}

function linkify(text: string, key: string, inLink: boolean): React.ReactNode[] {
    if (inLink) return [text];
    const out: React.ReactNode[] = [];
    let last = 0;
    for (const m of text.matchAll(URL_RE)) {
        const i = m.index ?? 0;
        if (i > last) out.push(text.slice(last, i));
        const url = m[0];
        out.push(
            <span
                key={`${key}.u${i}`}
                role="link"
                tabIndex={0}
                className="cl-fmt-link"
                data-href={url}
                onClick={(e) => { e.stopPropagation(); openExternalLink(url); }}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); openExternalLink(url); } }}
            >
                {url}
            </span>,
        );
        last = i + url.length;
    }
    if (last < text.length) out.push(text.slice(last));
    return out;
}

function makeLeaf(names?: AppTextNames): RenderLeaf {
    return (text, key, ctx) => {
        const parts: React.ReactNode[] = [];
        let last = 0;
        for (const m of text.matchAll(MENTION_RE)) {
            const i = m.index ?? 0;
            if (i > last) parts.push(...(ctx.inLink ? [text.slice(last, i)] : withTimes(text.slice(last, i), `${key}.${i}a`, names)));
            const id = m[2].toLowerCase();
            const kind = m[1];
            const name = kind === '#' ? names?.channel?.(id) : kind === '@&' ? names?.role?.(id) : names?.user?.(id);
            const label = kind === '#' ? `#${name ?? 'channel'}` : `@${name ?? (kind === '@&' ? 'role' : 'someone')}`;
            const k = `${key}.m${i}`;
            if (kind === '#' && !ctx.inLink && names?.channels !== undefined) {
                // Resolved by id against what this reader can see: a hidden channel reads as unknown, never by name.
                parts.push(<ChannelRefPill key={k} channelRef={{ id, name: name ?? 'channel' }} visibleChannels={names.channels} onNavigate={names.onChannel} />);
            } else if (kind !== '#' && kind !== '@&' && name && !ctx.inLink && names) {
                parts.push(userPill(id, label, k, names));
            } else {
                parts.push(<span key={k} className="app-mention">{label}</span>);
            }
            last = i + m[0].length;
        }
        if (last < text.length) parts.push(...(ctx.inLink ? [text.slice(last)] : withTimes(text.slice(last), `${key}.z`, names)));
        return <>{parts}</>;
    };
}

export const AppText: React.FC<{ text: string; names?: AppTextNames; className?: string }> = ({ text, names, className }) => {
    const leaf = React.useMemo(() => makeLeaf(names), [names]);
    if (!text) return null;
    return <div className={['app-text', className ?? ''].filter(Boolean).join(' ')}>{renderFormatted(text, { renderLeaf: leaf })}</div>;
};
