import { Lock } from 'lucide-react';
import type { ComposerNote } from '../../utils/rules/rulesCopy';

/**
 * The one-line hint above the composer when a server rule stops the draft (plan 6.3). The text is announced politely
 * (`aria-live="polite"`) and is the same sentence as the Send button's tooltip. PRESENTATION ONLY: the note comes from
 * `useComposerRules`; the draft stays in the composer untouched.
 */
export function ComposerRulesNote({ note }: { note: ComposerNote | null }) {
    return (
        <div role="status" aria-live="polite" data-rules-note={note?.kind ?? ''}>
            {note && (
                <div className="mx-2 mb-1 px-3 py-2 rounded-xl bg-cl-glow/[0.08] border border-cl-glow/20 flex items-center gap-2.5">
                    <Lock className="w-3.5 h-3.5 text-cl-glow-text/80 shrink-0" aria-hidden="true" />
                    <p className="flex-1 min-w-0 text-[11.5px] font-semibold text-cl-glow-text leading-tight">{note.text}</p>
                </div>
            )}
        </div>
    );
}
