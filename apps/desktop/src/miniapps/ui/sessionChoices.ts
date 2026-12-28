import { t } from '../../i18n';
import type { SessionRow } from '../api';
import type { SessionChoice } from './AppHeader';

/**
 * `meId` is the member's own user id (session rows carry member ids; only the frame sees AppUserIds). In an app with
 * rooms (`only` = the session on screen), tables from phones or older apps never show (owner 2026-12-24, apps tally
 * N3): only the one a card in a chat opened is named, so there is a way back from it.
 */
export function sessionChoices(sessions: SessionRow[], installId: string, meId: string | null, only?: string): SessionChoice[] {
    const out: SessionChoice[] = [{ id: installId, label: t('Shared'), detail: t('Everyone in this channel') }];
    for (const s of sessions) {
        if (s.session_id === installId || s.mode !== 'private' || (only !== undefined && s.session_id !== only)) continue;
        const mine = !!meId && s.players.includes(meId);
        out.push({
            id: s.session_id,
            label: mine ? t('Your game') : t('A game'),
            detail: t('{count, plural, one {# player} other {# players}}', { count: s.players.length }) + (mine ? '' : ` · ${t('watching')}`),
            mine,
        });
    }
    return out;
}
