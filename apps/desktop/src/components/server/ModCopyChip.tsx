import { useRef, useState } from 'react';
import { Archive } from 'lucide-react';
import { ClMenu } from '../cl';
import { MOD_COPY_CHIP_SHORT, MOD_COPY_CHIP_TEXT, modCopyDetail, type ModCopyStatus } from '../../utils/modLogCopy';
import { tDynamic } from '../../i18n';

/**
 * "Moderators keep a copy of messages they remove": the standing disclosure in a covered channel's header (owner decision D4: no silent
 * logging). Shown to EVERY member who can see the channel, hidden when the channel is not covered. Click for the plain explanation and the
 * retention. PRESENTATION ONLY: the status comes from `useModCopyStatus`.
 */
export function ModCopyChip({ status }: { status: ModCopyStatus }) {
    const [open, setOpen] = useState(false);
    const btn = useRef<HTMLButtonElement>(null);
    if (!status.covered) return null;
    return (
        <span className="cl-chan-hchip" style={{ position: 'relative', display: 'inline-flex' }} data-testid="mod-copy-chip">
            <button ref={btn} type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(o => !o)}
                title={MOD_COPY_CHIP_TEXT} aria-label={MOD_COPY_CHIP_TEXT} className="cl-chan-chip mc-chip">
                <Archive className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
                <span className="mc-chip-long">{MOD_COPY_CHIP_TEXT}</span>
                <span className="mc-chip-short">{tDynamic(MOD_COPY_CHIP_SHORT)}</span>
            </button>
            <ClMenu open={open} onClose={() => setOpen(false)} anchorRef={btn} align="end" role="dialog" label={MOD_COPY_CHIP_TEXT} contentWidth={300} maxWidth={360}>
                <div style={{ padding: '10px 12px', fontSize: 13, lineHeight: 1.45 }}>
                    <strong style={{ display: 'block', marginBottom: 4 }}>{MOD_COPY_CHIP_TEXT}</strong>
                    {modCopyDetail(status.retention_days)}
                </div>
            </ClMenu>
        </span>
    );
}
