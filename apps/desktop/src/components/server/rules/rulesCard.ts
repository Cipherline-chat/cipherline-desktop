import { INFO_CARD_LIMITS } from '@cipherline/shared';
import { blankCard, cardColor, type CardDraft } from '../../messageCard/infoCardModel';
import type { RulesTextItem } from '../../../hooks/useRulesEditor';
import { t } from '../../../i18n';

/**
 * "Post the rules as a card": the server's rules as an info-card draft, numbered, for the Messages card builder, where the owner can give it a
 * look (colours, border, background, or their own CSS through the safe card-style parser) and pin it in a rules channel. Pure.
 *
 * The draft is only a starting point; nothing is posted until the person chooses Post or Pin in the builder. Kept inside the card limits so the
 * builder never opens on an invalid card: a long rule list is cut at the last whole rule that fits, with a line saying where the rest are.
 */
export function rulesCardDraft(items: readonly RulesTextItem[], serverName?: string): CardDraft {
    const filled = items.filter(r => r.title.trim());
    const title = (serverName?.trim() ? `${serverName.trim()} rules` : 'Server rules').slice(0, INFO_CARD_LIMITS.title);
    const more = '\n…and more: see the full list when you join.';
    let body = '';
    for (let i = 0; i < filled.length; i++) {
        const r = filled[i];
        const line = `${i + 1}. ${r.title.trim()}${r.detail?.trim() ? `\n    ${r.detail.trim()}` : ''}`;
        const next = body ? `${body}\n${line}` : line;
        if (next.length > INFO_CARD_LIMITS.body - more.length) { body = `${body}${more}`; break; }
        body = next;
    }
    return { ...blankCard(), title, body: body || t('Be kind. No spam.'), color: cardColor('Amber') };
}
