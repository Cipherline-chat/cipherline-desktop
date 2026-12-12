import { Lock } from 'lucide-react';
import type { ComposerNote } from '../../utils/rules/rulesCopy';
import { t } from '../../i18n';

/**
 * The one-line hint above the composer when a server rule stops the draft (plan 6.3). The text is announced politely
 * (`aria-live="polite"`) and is the same sentence as the Send button's tooltip. PRESENTATION ONLY: the note comes from
 * `useComposerRules`; the draft stays in the composer untouched. A "Getting this server's rules" wait that has gone on too long
 * (`note.slow`) gets a Retry, so a member is never left looking at a spinner-sentence with nothing to do.
 */
export function ComposerRulesNote({ note, onRetry, retrying = false }: { note: ComposerNote | null; onRetry?: () => void; retrying?: boolean }) {
    return (
        <div role="status" aria-live="polite" data-rules-note={note?.kind ?? ''} data-rules-note-slow={note?.slow ? '' : undefined}>
            {note && (
                <div className="mx-2 mb-1 px-3 py-2 rounded-xl bg-cl-glow/[0.08] border border-cl-glow/20 flex items-center gap-2.5">
                    <Lock className="w-3.5 h-3.5 text-cl-glow-text/80 shrink-0" aria-hidden="true" />
                    <p className="flex-1 min-w-0 text-[11.5px] font-semibold text-cl-glow-text leading-tight break-words">{note.text}</p>
                    {note.kind === 'lists' && note.slow && onRetry && (
                        <button
                            type="button"
                            onClick={onRetry}
                            disabled={retrying}
                            data-testid="rules-note-retry"
                            className="shrink-0 px-2.5 py-1 rounded-lg text-[11.5px] font-bold text-cl-glow-text bg-cl-glow/[0.12] hover:bg-cl-glow/[0.2] focus-visible:outline focus-visible:outline-2 focus-visible:outline-cl-glow disabled:opacity-60"
                        >
                            {retrying ? t('Trying…') : t('Retry')}
                        </button>
                    )}
                </div>
            )}
        </div>
    );
}
