/**
 * messageDeleteConfirm — the confirmation policy for deleting a chat message.
 *
 * Pure decision logic, deliberately kept out of ChatPane so it can be tested
 * without a renderer. Two things live here:
 *
 *   1. The ENTRY-POINT TABLE. A confirmation that guards some delete buttons
 *      and not others is worse than no confirmation at all — the user stops
 *      expecting the dialog and then loses a message on the path that skipped
 *      it. So every affordance that can delete a message is listed explicitly
 *      with its own `requiresConfirmation` flag, and `shouldConfirmMessageDelete`
 *      refuses to guess: an entry point that is not in the table confirms.
 *
 *   2. The DIALOG COPY — a title and a Delete label. See buildDeleteConfirmCopy.
 */

/** Every affordance in the app that can issue a `delete` ClientContent. */
import { t } from '../i18n';
export type MessageDeleteEntryPoint =
    /** Hover the message row, click the trash icon in the floating action bar. */
    | 'msgbar-mouse'
    /** Same button, activated from the keyboard (Enter/Space on the focused button). */
    | 'msgbar-keyboard'
    /**
     * Right-click the message, pick Delete from the context menu. The menu's
     * `onSelect` carries no MouseEvent, so there is no Shift state to read
     * here — this path always confirms, which `requiresConfirmation: true`
     * plus a hard-coded `shiftKey: false` at the call site both express.
     */
    | 'contextmenu';

export interface MessageDeleteEntryPointSpec {
    id: MessageDeleteEntryPoint;
    /** What the user physically does to reach this. */
    description: string;
    /**
     * Whether this path shows the confirmation dialog. Spelled out per entry
     * point rather than assumed, so a future path that opts out shows up as a
     * visible `false` in this table instead of as a silent omission.
     */
    requiresConfirmation: boolean;
}

export const MESSAGE_DELETE_ENTRY_POINTS: readonly MessageDeleteEntryPointSpec[] = [
    {
        id: 'msgbar-mouse',
        get description() { return t('Message hover action bar — trash button, clicked with the mouse'); },
        requiresConfirmation: true,
    },
    {
        id: 'msgbar-keyboard',
        get description() { return t('Message hover action bar — trash button, activated with Enter/Space'); },
        requiresConfirmation: true,
    },
    {
        id: 'contextmenu',
        get description() { return t('Right-click message context menu — Delete item'); },
        requiresConfirmation: true,
    },
];

export interface DeleteActivation {
    entryPoint: MessageDeleteEntryPoint;
    /**
     * Whether Shift was held at the moment of activation.
     *
     * This is read off the click event, NOT off a mousedown, so the bypass is
     * input-agnostic: the browser stamps the current modifier state onto the
     * click it synthesises when a focused <button> is activated with Enter or
     * Space, so Shift+Enter on the focused trash button bypasses exactly the
     * way a shift-click does. Keyboard users are not locked out of the bypass.
     */
    shiftKey: boolean;
}

/**
 * Should this delete activation raise the confirmation dialog?
 *
 * `table` is injectable purely so the unit tests can positive-control the
 * `requiresConfirmation` flag — production always uses the module table.
 */
export function shouldConfirmMessageDelete(
    activation: DeleteActivation,
    table: readonly MessageDeleteEntryPointSpec[] = MESSAGE_DELETE_ENTRY_POINTS,
): boolean {
    const spec = table.find(s => s.id === activation.entryPoint);
    // Unknown entry point — a path that was added without being registered
    // here. Fail toward the dialog; losing a message is the worse outcome.
    if (!spec) return true;
    if (!spec.requiresConfirmation) return false;
    return !activation.shiftKey;
}

export interface DeleteConfirmCopy {
    title: string;
    confirmLabel: string;
    /** Small footer hint (bottom-left), not body text. */
    hint: string;
}

export interface DeleteCopyContext {
    /** False when a moderator is deleting somebody else's message. */
    isOwnMessage: boolean;
    /** A client-only line (join/leave) removed from THIS user's view, not deleted for everyone. */
    localOnly?: boolean;
    /** A moderator removing someone else's message in a channel where moderators keep a copy: how many days the copy is kept. */
    keepsCopyDays?: number | null;
}

/**
 * The dialog is a bare yes/no: a title and two buttons, with no body text.
 *
 * It used to carry a paragraph on sync semantics and relay retention plus a
 * "Hold Shift to skip" line in the body. The owner asked for that to go
 * (2026-09-16) — a paragraph in front of the buttons slows down the common
 * case. On 2026-10-19 the owner asked for the Shift tip back as the small
 * footer hint (bottom-left), which does not sit between the user and the
 * buttons. Shift only bypasses from the trash button (the context menu
 * carries no modifier state), so the hint names that path.
 */
export function buildDeleteConfirmCopy(ctx: DeleteCopyContext): DeleteConfirmCopy {
    if (ctx.localOnly) {
        return { title: t('Remove this message from your view?'), confirmLabel: t('Remove'), hint: t('Shift-click to skip') };
    }
    return {
        title: ctx.isOwnMessage ? t('Delete this message?') : t('Delete this message as a moderator?'),
        confirmLabel: t('Delete'),
        // Said to the moderator before they act, not only to members in the channel chip: a copy goes to the mod log.
        hint: !ctx.isOwnMessage && ctx.keepsCopyDays ? t('A copy stays in the mod log for {keepsCopyDays} days · Shift-click to skip', { keepsCopyDays: ctx.keepsCopyDays }) : t('Shift-click to skip'),
    };
}
