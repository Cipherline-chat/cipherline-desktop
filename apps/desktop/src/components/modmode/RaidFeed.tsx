import React, { forwardRef, useMemo, useState } from 'react';
import { normalizeText, type MemberFacts, type RaidMessage } from './raidSignals';
import { PersonBadges } from './RaidPanels';
import { clock, displayText } from './raidFormat';

/** Rows rendered at once (newest first). The session keeps up to 5000; the search reaches all of them. */
export const FEED_RENDER_MAX = 300;

/**
 * Live feed: every message this device decrypted in the server while the view is open, newest first, including ones
 * deleted during the session (struck through, "deleted by author" / "removed by a moderator"). Memory only; gone when the
 * view closes. `/` focuses the search box.
 */
export const RaidFeed = forwardRef<HTMLInputElement, {
    messages: readonly RaidMessage[];
    now: number;
    facts: ReadonlyMap<string, MemberFacts>;
    nameOf: (id: string) => string;
    channelName: (id: string) => string;
    isSelected: (id: string) => boolean;
    onPerson: (id: string, e: React.MouseEvent) => void;
}>(function RaidFeed({ messages, now, facts, nameOf, channelName, isSelected, onPerson }, searchRef) {
    const [q, setQ] = useState('');
    const rows = useMemo(() => {
        const needle = normalizeText(q);
        const out: RaidMessage[] = [];
        // Newest first by send time (a late-decrypted message lands where it belongs, not on top).
        const sorted = [...messages].sort((a, b) => b.ts - a.ts);
        for (const m of sorted) {
            if (out.length >= FEED_RENDER_MAX) break;
            if (needle && !normalizeText(m.text).includes(needle) && !normalizeText(nameOf(m.userId)).includes(needle)) continue;
            out.push(m);
        }
        return out;
    }, [messages, q, nameOf]);
    const deleted = useMemo(() => messages.filter(m => m.deletedAt).length, [messages]);
    return (
        <section className="rv-feed" aria-labelledby="rv-feed-h" data-testid="rv-feed">
            <div className="rv-feed-head">
                <h3 id="rv-feed-h">Live feed</h3>
                <input
                    ref={searchRef}
                    className="rv-search"
                    type="search"
                    placeholder="Search messages and names  /"
                    aria-label="Search the live feed"
                    value={q}
                    onChange={(e) => setQ(e.target.value)}
                />
            </div>
            <ul className="rv-feed-list" aria-live="off">
                {rows.length === 0 && <li className="rv-empty" style={{ padding: '8px' }}>{q ? 'No message matches.' : 'Messages appear here as they arrive in channels you can read.'}</li>}
                {rows.map(m => (
                    <li key={m.id} className={`rv-msg${m.deletedAt ? ' is-deleted' : ''}${isSelected(m.userId) ? ' is-sel' : ''}`} onClick={(e) => onPerson(m.userId, e)} data-testid="rv-feed-row">
                        <span className="rv-msg-time">{clock(m.ts)}</span>
                        <span className="rv-msg-who">
                            <span className="rv-name">{nameOf(m.userId)}</span>
                            <span className="rv-msg-ch">#{channelName(m.channelId)}</span>
                            <PersonBadges f={facts.get(m.userId)} now={now} />
                            {m.ghostPing && <span className="rv-badge is-kick">GHOST PING</span>}
                            {m.deletedAt && !m.ghostPing && <span className="rv-badge is-left">{m.deletedBy === 'author' ? 'DELETED BY AUTHOR' : 'REMOVED'}</span>}
                        </span>
                        <span className="rv-msg-text">{displayText(m.text) || <span className="rv-msg-note">{m.note ?? 'No text'}</span>}</span>
                    </li>
                ))}
            </ul>
            <div className="rv-feed-foot">{messages.length} message{messages.length === 1 ? '' : 's'} this session{deleted ? ` · ${deleted} deleted` : ''} · kept in memory on this device only, cleared when you close this view</div>
        </section>
    );
});
