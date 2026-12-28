import React from 'react';
import { mentionsToDisplayText, mentionsToPlainText } from '../utils/mentionTokens';
import { previewParts } from '../utils/conversationPreviewParts';
import { PersonalEmojiImage } from './PersonalEmoji';
import { ServerEmojiInline } from './ServerEmojiInline';

/**
 * Message text for a one-line preview (the DM / group list, a reply quote, the
 * pinned panel), with custom emojis drawn as the emoji itself instead of
 * `:name:` (owner, 2026-11-08 personal; 2026-12-26 server).
 *
 * A server emoji is looked up by id among what this device already knows
 * (ServerEmojiInline); unknown, it reads as its plain name. Everything else
 * (mentions, @everyone, plain text) goes through the plain-text rules, one
 * segment at a time, so the preview never shows a raw user id.
 *
 * The emoji box is 1.15em: one line of the preview, so the row height does not
 * change. Not saveable from here (no right-click menu inside a clickable row).
 */
const GLYPH_CLASS = 'inline-block align-text-bottom';
const GLYPH_STYLE: React.CSSProperties = { width: '1.15em', height: '1.15em' };

export function ConversationPreviewText({ text, resolveUsername, prefix }: {
    text: string;
    /** Absent: mentions read as the names written when the message was sent. */
    resolveUsername?: (userId: string) => string | undefined;
    /** Shown before the text, e.g. "You: ". */
    prefix?: string;
}) {
    const words = (t: string) => (resolveUsername ? mentionsToPlainText(t, resolveUsername) : mentionsToDisplayText(t));
    const parts = previewParts(text);
    if (!parts.some(p => p.kind === 'emoji')) {
        return <>{prefix}{words(text)}</>;
    }
    return (
        <>
            {prefix}
            {parts.map((p, i) => p.kind !== 'emoji'
                ? <React.Fragment key={i}>{words(p.text)}</React.Fragment>
                : p.personal
                    ? <PersonalEmojiImage key={i} id={p.id} name={p.label} saveable={false} className={GLYPH_CLASS} style={GLYPH_STYLE} />
                    : <ServerEmojiInline key={i} id={p.id} name={p.label} className={GLYPH_CLASS} style={GLYPH_STYLE} />)}
        </>
    );
}
