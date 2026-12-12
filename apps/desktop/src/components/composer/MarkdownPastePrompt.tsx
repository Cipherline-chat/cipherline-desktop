/**
 * The one prompt a paste can get (utils/formatting/composerPaste.ts):
 *  - a web page / Word / Google Docs paste, or a table (Excel, Sheets, a web
 *    table, tab-separated text): "Keep the formatting?" (htmlPaste.ts; tables
 *    have no prompt of their own, owner 2026-12-10);
 *  - Markdown from elsewhere: "Paste as formatted text?" (markdownPaste.ts);
 *  - source code / a log / a trace: "Paste as a code block?" (codePaste.ts).
 * The paste has ALREADY
 * gone in as typed; Format swaps that exact range for the converted text (as
 * an undoable edit), Keep as plain just dismisses. Escape = keep as plain.
 *
 * It never takes focus (the person is mid-typing); it announces itself
 * politely and its buttons are ordinary tab stops.
 */
import React from 'react';
import { SquareCode, WandSparkles } from 'lucide-react';
import { useEscape } from '../../hooks/useEscape';
import '../../styles/formatting.css';
import { t } from '../../i18n';

export type PastePromptKind = 'markdown' | 'rich' | 'code';

export interface MarkdownPastePromptProps {
    onFormat: () => void;
    onKeep: () => void;
    /** Which offer this is (default Markdown). */
    kind?: PastePromptKind;
    /** Code: the detected fence language, shown when known. */
    lang?: string | null;
}

function copyFor(kind: PastePromptKind, lang: string | null | undefined): { label: string; title: string; detail: string } {
    switch (kind) {
        case 'code':
            return {
                label: t('Pasted code'),
                title: t('Paste as a code block?'),
                detail: lang ? t('That looked like {lang} code. A code block keeps it monospaced, highlighted and exact.', { lang }) : t('That looked like code. A code block keeps it monospaced, highlighted and exact.'),
            };
        case 'rich':
            return {
                label: t('Pasted formatted text'),
                title: t('Keep the formatting?'),
                detail: t('That came from a web page or document. Format keeps its headings, lists, links and tables.'),
            };
        default:
            return {
                label: t('Pasted Markdown'),
                title: t('Paste as formatted text?'),
                detail: t('That looked like Markdown. We can convert it to chat formatting.'),
            };
    }
}

export const MarkdownPastePrompt: React.FC<MarkdownPastePromptProps> = ({ onFormat, onKeep, kind = 'markdown', lang }) => {
    useEscape(() => { onKeep(); });
    const c = copyFor(kind, lang);
    const Icon = kind === 'code' ? SquareCode : WandSparkles;
    return (
        <div className="fmt-paste" role="group" aria-label={c.label} data-md-paste-prompt="" data-kind={kind}>
            <Icon size={16} strokeWidth={2.2} className="fmt-paste-ico" aria-hidden="true" />
            <span className="fmt-paste-text" aria-live="polite">
                {c.title}
                <small>{c.detail}</small>
            </span>
            <button type="button" className="fmt-paste-btn fmt-paste-btn--go" onMouseDown={(e) => e.preventDefault()} onClick={onFormat}>{t('Format')}</button>
            <button type="button" className="fmt-paste-btn" onMouseDown={(e) => e.preventDefault()} onClick={onKeep}>{t('Keep as plain')}</button>
        </div>
    );
};

export default MarkdownPastePrompt;
