import type { CardDraft } from '../../../messageCard/infoCardModel';

/**
 * A card draft handed from another Server Settings page to Automations -> Messages ("Post the rules as a card" in Rules & filters). In memory
 * only, for one server, taken once: the Messages page opens the card builder with it and clears it, so a later visit starts normally.
 * Nothing here is persisted (the builder's own "Save draft" keeps it on this device if the person wants).
 */
let pending: { serverId: string; draft: CardDraft } | null = null;

export function handOffCardDraft(serverId: string, draft: CardDraft): void { pending = { serverId, draft }; }

/** The draft waiting for this server, removed as it is read. */
export function takeCardDraft(serverId: string): CardDraft | null {
    if (!pending || pending.serverId !== serverId) return null;
    const d = pending.draft;
    pending = null;
    return d;
}

export const hasCardDraft = (serverId: string): boolean => pending?.serverId === serverId;
