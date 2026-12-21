/**
 * Chat header controls for the collapsible right panel (owner 2026-12-13).
 *
 *  - PanelToggleButton: ONE quiet button in the chat's top bar that hides the
 *    right panel completely (chat full width) and brings it back. It replaced
 *    the panel's own "Hide panel" button and the strip's Expand button. The
 *    faces strip is only reached by dragging the panel past its minimum width.
 *    The icon is a window whose chat area grows: open = the right column is
 *    filled and the chevron points into it (the chat will take that room);
 *    hidden = empty column, chevron back.
 *  - ChatHeaderSearch: while the panel is collapsed its search bar is gone, so
 *    the top bar gets a Search button that opens the same in-channel search
 *    (ChannelMessageSearch: client-side, over the already-decrypted messages;
 *    the query never leaves this device) in a drop-down under the button.
 */
import React, { useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { ClButton } from '../cl';
import { ChannelMessageSearch, type SearchableMessage } from './ChannelMessageSearch';
import { useDismissOnOutsideClick } from '../../hooks/useDismissOnOutsideClick';
import { useEscape } from '../../hooks/useEscape';
import { t } from '../../i18n';

/** Muted until hovered: the top bar's quiet controls. */
const QUIET = 'cl-hdr-quiet';

export const PanelToggleIcon: React.FC<{ open: boolean; className?: string }> = ({ open, className }) => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
        <rect x="3" y="4" width="18" height="16" rx="2.5" />
        <path d="M15 4v16" />
        {open && <rect x="15" y="4" width="6" height="16" rx="0" fill="currentColor" stroke="none" opacity={0.35} />}
        {open ? <path d="M8 9.5l2.5 2.5L8 14.5" /> : <path d="M10.5 9.5L8 12l2.5 2.5" />}
    </svg>
);

export const PanelToggleButton: React.FC<{ open: boolean; onToggle: () => void }> = ({ open, onToggle }) => {
    const label = open ? t('Hide panel') : t('Show panel');
    return (
        <span className="inline-flex" data-testid="right-panel-toggle" data-open={open ? 'true' : 'false'}>
        <ClButton icon variant="ghost" onClick={onToggle} tooltip={label} ariaLabel={label} className={QUIET}>
            <PanelToggleIcon open={open} className="w-[18px] h-[18px]" />
        </ClButton>
        </span>
    );
};

export const ChatHeaderSearch: React.FC<{
    channelId: string;
    /** Read only while the drop-down is open (no per-render copy of the history). */
    getMessages: () => SearchableMessage[];
    onJumpToMessage: (messageId: string) => void;
    onSearchOlder?: () => Promise<'loaded' | 'none'>;
}> = ({ channelId, getMessages, onJumpToMessage, onSearchOlder }) => {
    const [open, setOpen] = useState(false);
    const wrapRef = useRef<HTMLSpanElement>(null);
    useDismissOnOutsideClick((target: Node) => !!wrapRef.current?.contains(target), open, () => setOpen(false));
    useEscape(() => setOpen(false), open);
    // Close when the channel changes (the search itself also resets on it).
    const [lastChannel, setLastChannel] = useState(channelId);
    if (lastChannel !== channelId) { setLastChannel(channelId); if (open) setOpen(false); }

    return (
        <span ref={wrapRef} className="relative inline-flex" data-testid="chat-header-search">
            <ClButton
                icon
                variant="ghost"
                onClick={() => setOpen(o => !o)}
                active={open}
                tooltip={t('Search in channel')}
                ariaLabel={t('Search in channel')}
                className={QUIET}
            >
                <Search className="w-[18px] h-[18px]" />
            </ClButton>
            {open && (
                <div
                    className="absolute right-0 top-full mt-1.5 z-50 w-[340px] max-w-[calc(100vw-24px)] p-2 rounded-xl bg-cl-surface border border-cl-border/60 shadow-2xl fade-pop-enter"
                    data-testid="chat-header-search-popover"
                >
                    <ChannelMessageSearch
                        channelId={channelId}
                        messages={getMessages()}
                        autoFocus
                        onSearchOlder={onSearchOlder}
                        onEscapeEmpty={() => setOpen(false)}
                        onJumpToMessage={(id) => { setOpen(false); onJumpToMessage(id); }}
                    />
                </div>
            )}
        </span>
    );
};
