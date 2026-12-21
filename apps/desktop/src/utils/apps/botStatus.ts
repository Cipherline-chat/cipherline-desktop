// Bot status line wording (contract 9.5.f, branch claude/bot-parity-status). Pure, so tests and non-React code can use it.
import type { Bots } from '@cipherline/shared';
import { t } from '../../i18n';

/** "Playing chess", "Listening to lo-fi", "Watching the queue", "Competing in the finals", or the custom text as is. */
export function botStatusText(st: Bots.BotStatus): string {
    switch (st.type) {
        case 0: return t('Playing {thing}', { thing: st.text });
        case 2: return t('Listening to {thing}', { thing: st.text });
        case 3: return t('Watching {thing}', { thing: st.text });
        case 5: return t('Competing in {thing}', { thing: st.text });
        default: return st.text;
    }
}
