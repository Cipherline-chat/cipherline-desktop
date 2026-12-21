/**
 * Bot platform T8: text a bot wrote (message content, embed fields, V2 text displays), drawn with the app's own
 * markdown renderer (components/formatting). No HTML pass-through; bare https links open through the shared
 * leaving-Cipherline gate; mention tokens (`<@id>`, `<@&id>`, `<#id>`) are shown as quiet names, never as pings
 * (who gets notified was decided by the server-checked `declared` block, not by the text).
 */
import React from 'react';
import { renderFormatted, type RenderLeaf } from '../formatting/FormattedText';
import { openExternalLink } from '../../utils/openExternalLink';

const URL_RE = /https:\/\/[^\s<>"'`]+[^\s<>"'`.,;:!?)\]]/g;
const MENTION_RE = /<(@!?|@&|#)([0-9a-f-]{36})>/gi;

export interface AppTextNames {
    user?: (id: string) => string | null | undefined;
    role?: (id: string) => string | null | undefined;
    channel?: (id: string) => string | null | undefined;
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
            if (i > last) parts.push(...linkify(text.slice(last, i), `${key}.${i}a`, ctx.inLink));
            const id = m[2].toLowerCase();
            const kind = m[1];
            const name = kind === '#' ? names?.channel?.(id) : kind === '@&' ? names?.role?.(id) : names?.user?.(id);
            const label = kind === '#' ? `#${name ?? 'channel'}` : `@${name ?? (kind === '@&' ? 'role' : 'someone')}`;
            parts.push(<span key={`${key}.m${i}`} className="app-mention">{label}</span>);
            last = i + m[0].length;
        }
        if (last < text.length) parts.push(...linkify(text.slice(last), `${key}.z`, ctx.inLink));
        return <>{parts}</>;
    };
}

export const AppText: React.FC<{ text: string; names?: AppTextNames; className?: string }> = ({ text, names, className }) => {
    const leaf = React.useMemo(() => makeLeaf(names), [names]);
    if (!text) return null;
    return <div className={['app-text', className ?? ''].filter(Boolean).join(' ')}>{renderFormatted(text, { renderLeaf: leaf })}</div>;
};
