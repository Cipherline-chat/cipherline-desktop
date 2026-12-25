/** `ui.copy` (contract §42): plain text onto the clipboard, after the member's press. There is no reading. */
import { Miniapps } from '@cipherline/shared';
import { MiniappError } from '../../contract';

/** Control characters (tab and new line stay) and the marks that turn writing around: what is pasted is what it looks like. */
const HIDDEN_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;

export function copyableText(text: string): string {
    if (new TextEncoder().encode(text).length > Miniapps.SmallLimits.COPY_BYTES_MAX) throw new MiniappError('MINIAPP_TOO_LARGE', 'at most 64 KB can be copied');
    return text.replace(/\r\n?/g, '\n').replace(HIDDEN_RE, '');
}
