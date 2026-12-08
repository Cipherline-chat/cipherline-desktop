import React, { useEffect, useState } from 'react';
import { Pin } from 'lucide-react';
import { listInfoCards, stripTitle, type InfoCardRef } from '../../utils/infoCards';
import '../../styles/server-menu.css';
import { tx } from '../../i18n';

/**
 * The welcome card, shown ONCE (UX round 2026-12-02, screen 08). A channel's pinned info card is an ordinary message that is ALSO
 * drawn as the strip above (or below) the messages; drawing it in full twice said the same thing twice. In the timeline the pinned
 * message becomes one quiet line that points at the strip. Every other card message is drawn as before.
 *
 * Which message is pinned comes from the same short-lived cache the strip reads (`listInfoCards`), so this costs no extra request.
 */
// eslint-disable-next-line react-refresh/only-export-components -- the hook and the line it feeds belong together
export function usePinnedCard(serverId: string | null, channelId: string | null, token: string | null): InfoCardRef | null {
    const [pinned, setPinned] = useState<InfoCardRef | null>(null);
    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- a new channel starts with nothing pinned
        setPinned(null);
        if (!serverId || !channelId || !token) return undefined;
        let live = true;
        listInfoCards(serverId, token)
            .then(list => { if (live) setPinned(list.cards.find(c => c.channel_id === channelId) ?? null); })
            .catch(() => { /* the full card is drawn as usual */ });
        return () => { live = false; };
    }, [serverId, channelId, token]);
    return pinned;
}

/** The one line that stands in for the pinned card's message. */
export const PinnedCardStub: React.FC<{ content: unknown; position: 'top' | 'bottom' }> = ({ content, position }) => (
    <div className="pcs" role="note" data-testid="pinned-card-stub">
        <Pin size={13} aria-hidden="true" />
        {(position === 'bottom' ? tx('<span>{stripTitle}</span> <span2>is pinned below the messages</span2>', { stripTitle: stripTitle(content) }, { span: (chunks) => <span className="pcs-title">{chunks}</span>, span2: (chunks) => <span className="pcs-where">{chunks}</span> }) : tx('<span>{stripTitle}</span> <span2>is pinned at the top of this channel</span2>', { stripTitle: stripTitle(content) }, { span: (chunks) => <span className="pcs-title">{chunks}</span>, span2: (chunks) => <span className="pcs-where">{chunks}</span> }))}
    </div>
);

export default PinnedCardStub;
