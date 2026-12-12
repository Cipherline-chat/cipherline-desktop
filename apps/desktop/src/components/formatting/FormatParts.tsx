/**
 * The interactive leaves of formatted message text (FormattedText.tsx):
 * spoilers, code blocks and masked links. Kept in their own module so
 * FormattedText.tsx exports only its render function (React Fast Refresh).
 * See FormattedText.tsx for the security shape these follow.
 */
import React, { useMemo, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { useClTooltip } from '../cl';
import { highlight } from '../../utils/formatting/highlight';
import { openExternalLink } from '../../utils/openExternalLink';
import { writeToClipboard } from '../../utils/clipboard';
import { t } from '../../i18n';

export function Spoiler({ children }: { children: React.ReactNode }) {
    const [shown, setShown] = useState(false);
    if (shown) return <span className="cl-fmt-spoiler" data-revealed="">{children}</span>;
    const reveal = (e: React.SyntheticEvent) => { e.stopPropagation(); e.preventDefault(); setShown(true); };
    return (
        <span
            className="cl-fmt-spoiler"
            role="button"
            tabIndex={0}
            aria-label={t('Spoiler, hidden. Activate to reveal.')}
            title={t('Spoiler: click to reveal')}
            onClick={reveal}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') reveal(e); }}
        >
            <span className="cl-fmt-spoiler-inner" aria-hidden="true" inert>{children}</span>
        </span>
    );
}

export function CodeBlock({ lang, code, clipped }: { lang: string | null; code: string; clipped?: boolean }) {
    const segs = useMemo(() => highlight(code, lang), [code, lang]);
    const [copied, setCopied] = useState(false);
    const copy = (e: React.MouseEvent) => {
        e.stopPropagation();
        writeToClipboard(code).then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1400);
        }, () => { /* the button just doesn't flip; the code is still selectable */ });
    };
    return (
        <div className={clipped ? 'cl-fmt-pre cl-fmt-pre--clipped' : 'cl-fmt-pre'} data-lang={lang ?? undefined} data-clipped={clipped ? '' : undefined}>
            <div className="cl-fmt-pre-head" data-paste-skip="">
                <span className="cl-fmt-pre-lang">{lang ?? 'code'}</span>
                {/* A collapsed preview holds only the first lines: copy from the full view. */}
                {!clipped && <button type="button" className="cl-fmt-pre-copy" onClick={copy} aria-label={copied ? t('Copied') : t('Copy code')} title={copied ? t('Copied') : t('Copy code')}>
                    {copied ? <Check size={13} strokeWidth={2.4} /> : <Copy size={13} strokeWidth={2.2} />}
                </button>}
            </div>
            <pre><code>{segs.map((s, i) => (s.kind ? <span key={i} className={`cl-hl-${s.kind}`}>{s.text}</span> : <React.Fragment key={i}>{s.text}</React.Fragment>))}</code></pre>
        </div>
    );
}

/**
 * The frame around a message table (FormattedText renders the cells): a
 * small strip with the row count and a Copy button that copies the table as
 * tab-separated text (pastes straight into a spreadsheet), and a
 * horizontally scrollable body so a wide table never widens the chat pane.
 */
export function TableFrame({ rows, tsv, clipped, children }: { rows: number; tsv: string; clipped?: boolean; children: React.ReactNode }) {
    const [copied, setCopied] = useState(false);
    const copy = (e: React.MouseEvent) => {
        e.stopPropagation();
        writeToClipboard(tsv).then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1400);
        }, () => { /* the button just doesn't flip; the cells are still selectable */ });
    };
    return (
        <div className="cl-fmt-table" data-clipped={clipped ? '' : undefined}>
            <div className="cl-fmt-pre-head" data-paste-skip="">
                <span className="cl-fmt-pre-lang">{t('{rows, plural, one {Table · # row} other {Table · # rows}}', { rows })}</span>
                {!clipped && <button type="button" className="cl-fmt-pre-copy" onClick={copy} aria-label={copied ? t('Copied') : t('Copy table')} title={copied ? t('Copied') : t('Copy table')}>
                    {copied ? <Check size={13} strokeWidth={2.4} /> : <Copy size={13} strokeWidth={2.2} />}
                </button>}
            </div>
            <div className="cl-fmt-table-scroll" tabIndex={0} role="region" aria-label={t('Table')}>
                {children}
            </div>
        </div>
    );
}

/** Longest destination shown in the hover tip before it is cut with an ellipsis. */
const SHOWN_URL_MAX = 300;
const shortUrl = (u: string) => (u.length > SHOWN_URL_MAX ? `${u.slice(0, SHOWN_URL_MAX)}…` : u);

/**
 * A masked `[label](url)` link. The hover tip shows the real destination; a
 * click goes through openExternalLink with the label, so the shared
 * "You're leaving Cipherline" dialog shows the full URL and, when the label
 * names a different site (utils/formatting/linkSafety.ts), says so — even for
 * a trusted destination. (This used to raise its own ClConfirm; the shared
 * dialog replaced it so every external link asks the same way.)
 */
export function MaskedLink({ url, labelText, children }: { url: string; labelText: string; children: React.ReactNode }) {
    const tip = useClTooltip(shortUrl(url), { wide: true });
    const open = (e: React.SyntheticEvent) => {
        e.stopPropagation();
        e.preventDefault();
        const r = openExternalLink(url, { label: labelText });
        if (!r.ok) console.warn(`[FormattedText] refused to open link (${r.reason})`);
    };
    return (
        <>
            <span
                {...tip.anchorProps}
                role="link"
                tabIndex={0}
                className="cl-fmt-link"
                data-href={url}
                aria-describedby={tip.describedBy}
                onClick={open}
                onKeyDown={(e) => { if (e.key === 'Enter') open(e); }}
            >
                {children}
            </span>
            {tip.tooltip}
        </>
    );
}
