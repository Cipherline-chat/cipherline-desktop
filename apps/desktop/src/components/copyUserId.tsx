import { Link as LinkIcon } from 'lucide-react';
import type { ContextMenuItem } from './primitives/ContextMenu';
import { writeToClipboard } from '../utils/clipboard';
import { t } from '../i18n';

/** Puts a user's ID on the clipboard; `onFail` gets a ready-made sentence to show. */
export function copyUserId(userId: string, onFail?: (message: string) => void): void {
    void writeToClipboard(userId).catch(() => onFail?.(t('Could not copy — try selecting and copying manually.')));
}

/** The "Copy User ID" row every right-click menu about a person ends with. */
export function copyUserIdItem(userId: string, onFail?: (message: string) => void): ContextMenuItem {
    return { icon: <LinkIcon />, label: t('Copy User ID'), onSelect: () => copyUserId(userId, onFail) };
}
