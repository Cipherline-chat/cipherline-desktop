import type { BuilderCtx } from './types';
import { t } from '../../../../i18n';

/** The value of the "+ Create a role…" row. Never a real role id (those are UUIDs). */
export const CREATE_ROLE = '__create_role';

/** The picker's rows plus "+ Create a role…" last, when this viewer may create roles. */
export function withCreateRole<O extends { value: string; label: string }>(options: readonly O[], ctx: BuilderCtx): Array<O | { value: string; label: string }> {
    return ctx.createRole ? [...options, { value: CREATE_ROLE, label: t('+ Create a role…') }] : [...options];
}

/**
 * A role picker's onChange: an ordinary pick passes straight through; the create row opens the dialog and,
 * once the role exists, picks it. Cancelling leaves the picker as it was.
 */
export function pickOrCreateRole(v: string, ctx: BuilderCtx, onPick: (id: string) => void): void {
    if (v !== CREATE_ROLE) { onPick(v); return; }
    void ctx.createRole?.().then(id => { if (id) onPick(id); });
}
