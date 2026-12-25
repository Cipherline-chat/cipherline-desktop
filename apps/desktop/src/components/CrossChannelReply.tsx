import React from 'react';
import { CornerUpLeft, Hash, Loader2, Lock, RotateCcw } from 'lucide-react';
import { ClButton } from './ClButton';
import { msgTextPx } from '../utils/a11y/messageTextSize';
import type { CrossQuoteView, PendingReply } from '../utils/crossChannelReply';
import { t } from '../i18n';

/**
 * The two pieces of cross-channel replies that draw (utils/crossChannelReply.ts holds the rules):
 *
 *  - CrossReplyQuote: the quote above a reply whose original lives in another channel — same shape as the
 *    same-channel quote (author on top, one line of the original), plus where it lives ("in #announcements"). A
 *    button: click / Enter opens that channel at the original. The hidden state ("Replying to a message you can't
 *    see") names nothing and does nothing.
 *  - CrossReplyChip: the composer's "Replying to @name in #announcements" strip while the reply follows the user
 *    into another channel. Its channel name jumps back to the original; Cancel (or Esc) drops the reply.
 */

const QUOTE_BASE = 'flex px-2 py-1.5 rounded-lg mb-1 border-l-2 bg-white/[0.03] w-fit max-w-full min-w-0 overflow-hidden text-left';

export const CrossReplyQuote: React.FC<{
    view: CrossQuoteView;
    onOpen: () => void;
    onRetry: () => void;
}> = ({ view, onOpen, onRetry }) => {
    if (view.state === 'hidden' || view.state === 'forbidden') {
        return (
            <div
                data-testid="reply-quote"
                data-reply-state={view.state}
                role="note"
                aria-label={view.aria}
                style={{ fontSize: msgTextPx(12) }}
                className={`${QUOTE_BASE} flex-row items-center gap-1.5 opacity-75 border-[var(--cl-border)]`}
            >
                <Lock aria-hidden className="w-3 h-3 shrink-0 text-cl-faint" />
                <span className="leading-snug italic text-cl-muted truncate">{view.line}</span>
            </div>
        );
    }
    const busy = view.state === 'loading' || view.state === 'opening';
    const actionable = view.action !== null;
    const onClick = (e: React.MouseEvent) => {
        e.stopPropagation();
        if (view.action === 'open') onOpen();
        else if (view.action === 'retry') onRetry();
    };
    const Tag = actionable ? 'button' : 'div';
    return (
        <Tag
            {...(actionable ? { type: 'button' as const, onClick } : { role: 'note' })}
            data-testid="reply-quote"
            data-reply-state={view.state}
            aria-label={view.aria}
            aria-busy={busy || undefined}
            style={{ fontSize: msgTextPx(12) }}
            className={`${QUOTE_BASE} flex-col gap-0.5 border-cl-lume/50 opacity-80 ${actionable ? 'cursor-pointer hover:bg-white/[0.06] hover:opacity-95 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--cl-lume)] transition-colors' : ''}`}
        >
            <span className="flex items-center gap-1 min-w-0 max-w-full leading-tight" style={{ fontSize: msgTextPx(11) }}>
                {view.author && (
                    <span data-testid="reply-quote-author" className="font-bold text-cl-lume-text truncate min-w-0">{view.author}</span>
                )}
                <span className="text-cl-faint shrink-0">{(view.author ? t('in') : t('In'))}</span>
                <span data-testid="reply-quote-channel" className="inline-flex items-center font-semibold text-cl-muted min-w-0 truncate">
                    {view.channelName?.startsWith('#') && <Hash aria-hidden className="w-3 h-3 shrink-0 self-center -ml-px mr-px" />}
                    <span className="truncate">{view.channelName?.replace(/^#/, '')}</span>
                </span>
            </span>
            <span className={`flex items-center gap-1.5 leading-snug min-w-0 ${view.state === 'resolved' ? 'text-cl-text' : 'text-cl-muted italic'}`}>
                {busy && <Loader2 aria-hidden className="w-3 h-3 shrink-0 animate-spin" />}
                {view.state === 'error' && <RotateCcw aria-hidden className="w-3 h-3 shrink-0" />}
                <span className="truncate">{view.state === 'opening' ? t('Opening {channelName}…', { channelName: view.channelName }) : view.line}</span>
            </span>
        </Tag>
    );
};

export const CrossReplyChip: React.FC<{
    reply: PendingReply;
    /** "#announcements" from the user's own channel list; null when that channel is gone from it. */
    channelName: string | null;
    /** False in a channel the user cannot post in (the reply waits for a channel they can). */
    canSendHere: boolean;
    onCancel: () => void;
    onJumpToSource: () => void;
}> = ({ reply, channelName, canSendHere, onCancel, onJumpToSource }) => {
    const who = reply.authorName ? `@${reply.authorName}` : 'a message';
    return (
        <div
            data-testid="cross-reply-chip"
            role="status"
            aria-live="polite"
            aria-label={(channelName ? (canSendHere ? t('Replying to {who} in {channelName}', { who, channelName }) : t('Replying to {who} in {channelName}. Open a channel you can post in to send it.', { who, channelName })) : (canSendHere ? t('Replying to {who}', { who }) : t('Replying to {who}. Open a channel you can post in to send it.', { who })))}
            className="flex items-center justify-between gap-3 px-3 py-2 bg-cl-surface border border-[var(--cl-border)] rounded-[14px] relative min-w-0"
        >
            <div className="flex flex-col min-w-0 flex-1 overflow-hidden">
                {/* The name and the channel keep their width; the snippet (basis 0) is what gives way first. */}
                <div className="flex items-center gap-1.5 text-[13px] min-w-0">
                    <CornerUpLeft aria-hidden className="w-4 h-4 text-cl-muted shrink-0" />
                    <span className="text-cl-muted shrink-0">{t('Replying to')}</span>
                    <span className="font-semibold text-cl-text truncate min-w-[2.5rem] max-w-[14rem]">{who}</span>
                    {channelName && (
                        <>
                            <span className="text-cl-muted shrink-0">{t('in')}</span>
                            <button
                                type="button"
                                data-testid="cross-reply-chip-source"
                                onClick={onJumpToSource}
                                title={t('Go to the original message')}
                                className="inline-flex items-center gap-0.5 min-w-[3rem] max-w-[16rem] font-semibold text-cl-lume-text hover:underline rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--cl-lume)]"
                            >
                                {channelName.startsWith('#') && <Hash aria-hidden className="w-3.5 h-3.5 shrink-0" />}
                                <span className="truncate">{channelName.replace(/^#/, '')}</span>
                            </button>
                        </>
                    )}
                    {reply.snippet && (
                        <span className="text-cl-faint truncate min-w-0 flex-[1_1_0%] hidden min-[1180px]:inline" aria-hidden>· {reply.snippet}</span>
                    )}
                </div>
                {!canSendHere && (
                    <span className="text-[12px] text-cl-faint pl-[22px] truncate">{t('Open a channel you can post in to send it.')}</span>
                )}
            </div>
            <ClButton variant="ghost" size="sm" onClick={onCancel} ariaLabel={t('Cancel reply (Esc)')} style={{ fontSize: 12, gap: 4, flexShrink: 0 }}>
                <span aria-hidden>✕</span><span>{t('Cancel')}</span>
            </ClButton>
        </div>
    );
};
