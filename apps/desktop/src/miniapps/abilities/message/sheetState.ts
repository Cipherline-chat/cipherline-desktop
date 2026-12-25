/** The one open "give this message to an app" window (state only; the window is HandOverSheet.tsx). */
import { t } from '../../../i18n';
import type { AttachmentMeta } from './pick';

export interface HandOverAsk {
    app: string;
    /** The server the app belongs to; '' when not known. */
    server: string;
    action: string;
    /** Websites of a connected app; empty for an app that stays on the device. */
    goesTo: string[];
    author: string;
    text: string;
    attachments: Array<AttachmentMeta & { /** This device holds its contents. */ ready: boolean }>;
}
export interface OpenAsk { ask: HandOverAsk; answer: (ticked: number[] | null) => void }

let current: OpenAsk | null = null;
const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) l(); };

/** Who else may see what is handed over. */
export const seenByWords = (server: string): string => (server
    ? t('People who use this app in {server} may be able to see it.', { server })
    : t('People who use this app may be able to see it.'));

/** null: the member closed it. A second press replaces the first question, which counts as closed. */
export function askHandOver(ask: HandOverAsk): Promise<number[] | null> {
    current?.answer(null);
    return new Promise((resolve) => {
        const open: OpenAsk = {
            ask,
            answer: (t) => {
                if (current !== open) return;
                current = null;
                emit();
                resolve(t);
            },
        };
        current = open;
        emit();
    });
}
export const subscribeAsk = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const currentAsk = (): OpenAsk | null => current;
/** The account changed: nothing is handed over. */
export const dropAsk = (): void => { current?.answer(null); };
