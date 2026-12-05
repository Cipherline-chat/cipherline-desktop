import { EyeOff } from 'lucide-react';
import { HIDDEN_BY_RULES } from '../../utils/modState/copy';

/**
 * The stand-in for a message this device hid under a server rule: "Hidden by this server's rules · Show". "Show" reveals it on this
 * screen only; nothing is deleted or sent anywhere. Closed tone (a dashed, neutral pill: a door that's shut, said kindly), never red.
 * PRESENTATION ONLY (the decision is `useReceiverRules`). Where a rule forbids revealing, the caller passes `canShow={false}` and the
 * tooltip says so.
 */
export function HiddenByRule({ reason, onShow, canShow = true }: { reason: string | null; onShow: () => void; canShow?: boolean }) {
    return (
        <div className="ms ms-hid" data-tone="closed" data-hidden-by-rule="" title={canShow ? (reason ?? undefined) : 'This server doesn’t allow showing messages hidden by this rule.'}>
            <EyeOff size={14} aria-hidden="true" />
            <span>{HIDDEN_BY_RULES}</span>
            {canShow && (
                <>
                    <span aria-hidden="true">·</span>
                    <button type="button" onClick={onShow} aria-label="Show the hidden message"
                        style={{ background: 'none', border: 0, padding: 0, color: 'var(--cl-lume-text)', fontWeight: 800, cursor: 'pointer', font: 'inherit' }}>
                        Show
                    </button>
                </>
            )}
        </div>
    );
}
