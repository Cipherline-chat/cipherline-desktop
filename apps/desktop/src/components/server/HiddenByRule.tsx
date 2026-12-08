import { EyeOff } from 'lucide-react';
import { HIDDEN_BY_RULES, HIDDEN_FROM_OTHERS, ONLY_YOU } from '../../utils/modState/copy';
import { t, tDynamic } from '../../i18n';

/**
 * Under the SENDER's own message when this server's rules hide it on everyone else's screen (owner decision, audit 2026-12-07):
 * they see their message as normal, so without this they would never know. Private (nothing is sent; it is worked out on this
 * device the same way the receivers work it out) and it never names the rule. PRESENTATION ONLY (`useReceiverRules.hiddenFromOthers`).
 */
export function HiddenFromOthersNote() {
    return (
        <div className="ms ms-tomb" role="note" data-testid="hidden-from-others" style={{ flexWrap: 'nowrap', alignItems: 'flex-start', padding: '2px 0', marginTop: 2 }}>
            <EyeOff size={14} aria-hidden="true" style={{ flex: 'none', marginTop: 2 }} />
            <span style={{ minWidth: 0 }}>{tDynamic(HIDDEN_FROM_OTHERS)} <span className="ms-tomb__only">{tDynamic(ONLY_YOU)}</span></span>
        </div>
    );
}

/**
 * The stand-in for a message this device hid under a server rule: "Hidden by this server's rules · Show". "Show" reveals it on this
 * screen only; nothing is deleted or sent anywhere. Closed tone (a dashed, neutral pill: a door that's shut, said kindly), never red.
 * PRESENTATION ONLY (the decision is `useReceiverRules`). Where a rule forbids revealing, the caller passes `canShow={false}` and the
 * tooltip says so.
 */
export function HiddenByRule({ reason, onShow, canShow = true }: { reason: string | null; onShow: () => void; canShow?: boolean }) {
    return (
        <div className="ms ms-hid" data-tone="closed" data-hidden-by-rule="" title={canShow ? (reason ?? undefined) : t('This server doesn’t allow showing messages hidden by this rule.')}>
            <EyeOff size={14} aria-hidden="true" />
            <span>{tDynamic(HIDDEN_BY_RULES)}</span>
            {canShow && (
                <>
                    <span aria-hidden="true">·</span>
                    <button type="button" onClick={onShow} aria-label={t('Show the hidden message')}
                        style={{ background: 'none', border: 0, padding: 0, color: 'var(--cl-lume-text)', fontWeight: 800, cursor: 'pointer', font: 'inherit' }}>
                        {t('Show')}</button>
                </>
            )}
        </div>
    );
}
