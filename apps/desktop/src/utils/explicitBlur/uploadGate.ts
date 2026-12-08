/**
 * The sender's side of a server whose rule is BLOCK (`media.explicit_action: 'block'`): an image the sender's own device labels 'explicit' is
 * refused outright at send, with no "Use anyway" and the draft kept (D3a: classification happens ONCE, on the sender's device). Where blur is
 * allowed the picture is sent WITH its label instead (sharedAssetGate.ts `explicitLabelForSend`) and viewers act on the label.
 *
 * Pure over the injected `isExplicit`, so the ordering and the "keep the draft" decision are unit-tested without React. Videos and other
 * files are not checked (the model scores stills), and a check that cannot run lets the file through (it carries no label, and is shown
 * normally to receivers).
 */
import { t } from '../../i18n';
export const isCheckableImage = (f: { type: string }): boolean => /^image\/(png|jpe?g|webp|gif|avif|bmp)$/i.test(f.type);

/** The pre-send refusal applies only in a server channel whose rule is Block (and which asks for explicit handling at all). */
export function sendIsBlocked(p: { scope: 'server' | 'dm'; serverForcesBlur: boolean; serverBlocks: boolean }): boolean {
    return p.scope === 'server' && p.serverForcesBlur && p.serverBlocks;
}

export async function gateBlockedUploads(
    files: readonly File[],
    blocks: boolean,
    isExplicit: (blob: Blob) => Promise<boolean>,
): Promise<{ refused: File[] }> {
    const refused: File[] = [];
    if (!blocks) return { refused };
    for (const f of files) {
        if (!isCheckableImage(f)) continue;
        if (await isExplicit(f)) refused.push(f);
    }
    return { refused };
}

/** Calm copy for a refused send in a Block server; names the file(s). */
export function blockedUploadMessage(names: readonly string[]): string {
    const list = names.length <= 2 ? names.map(n => `"${n}"`).join(' and ') : `${names.length} pictures`;
    return t('{list} can\'t be sent here: this server doesn\'t allow explicit images. Your message is still here.', { list });
}
