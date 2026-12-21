/** The one open host chooser behind `mentions.pick` (state only; the dialog is MentionPicker.tsx). */
import type { Miniapps } from '@cipherline/shared';
import { MiniappError } from '../contract';
import type { MentionChoice, PickerCandidates } from './host';

export interface OpenPicker { candidates: PickerCandidates; kinds: readonly Miniapps.MentionKind[]; app: string; resolve: (c: MentionChoice | null) => void }
let current: OpenPicker | null = null;
const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) l(); };

/** Opens the picker. Rejects (MINIAPP_RATE_LIMITED) while another is open. */
export function openMentionPicker(app: string): (c: PickerCandidates, kinds: readonly Miniapps.MentionKind[]) => Promise<MentionChoice | null> {
    return (candidates, kinds) => {
        if (current) return Promise.reject(new MiniappError('MINIAPP_RATE_LIMITED', 'a chooser is already open'));
        return new Promise((resolve) => { current = { candidates, kinds, app, resolve }; emit(); });
    };
}

export const subscribePicker = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const currentPicker = (): OpenPicker | null => current;
export function finishPicker(resolve: OpenPicker['resolve'], c: MentionChoice | null): void { current = null; emit(); resolve(c); }
