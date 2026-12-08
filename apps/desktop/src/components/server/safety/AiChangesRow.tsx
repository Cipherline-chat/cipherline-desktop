import { ClToggle } from '../../cl';
import { SettingRow } from '../kit/ModKit';
import { buildAiChangesPut, modConfigOf } from './safetyLogic';
import type { SafetyCtx } from './parts';
import { t } from '../../../i18n';

/**
 * Safety -> Rogue moderators & AI -> "Changes made by AI assistants" (it was hidden in the Advanced fold until 2026-11-28). The owner decides whether a change made through an AI assistant (a connected tool the owner
 * approved a change for) is accepted at all. Off = the server refuses those writes with AI_CHANGES_DISABLED.
 *
 * Honest about what it is: an assistant that identifies itself is refused; this is a guard against mistakes, not a security boundary
 * (a modified app could leave the label off), so the hint says so instead of promising more. Owner only: the API refuses anyone else
 * (OWNER_ONLY), so for everyone else the row is a plain sentence and no control.
 */
export function AiChangesRow({ ctx }: { ctx: SafetyCtx }) {
    const allowed = modConfigOf(ctx.view).ai_changes === 'allowed';
    if (!ctx.isOwner) {
        return (
            <p className="ms-row-note" data-testid="ai-changes-readonly">
                {(allowed ? t('AI assistants may change this server’s settings. Only the server owner can change that.') : t('AI assistants may not change this server’s settings. Only the server owner can change that.'))}</p>
        );
    }
    const set = (next: boolean) => void ctx.saveMod(
        buildAiChangesPut(next ? 'allowed' : 'blocked'),
        next ? 'AI assistants may change settings again' : 'AI assistants can no longer change settings',
        buildAiChangesPut(next ? 'blocked' : 'allowed'),
    );
    return (
        <SettingRow label={t('Accept changes made through an AI assistant')} hint={t('When off, they are refused. Either way they are marked “Made through an AI assistant” in the audit log. This stops honest mistakes; it is not a lock against a modified app.')}>
            <ClToggle checked={allowed} disabled={ctx.saving} aria-label={t('Let AI assistants change settings')} onChange={set} />
        </SettingRow>
    );
}
