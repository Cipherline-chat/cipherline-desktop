import { useEffect, useRef } from 'react';
import { ClButton } from '../cl';
import type { RulesCard } from '../../hooks/useRulesAcceptance';
import { t } from '../../i18n';

/**
 * "Read and accept the rules to chat": shown in place of the composer for a member who has not accepted. They can still read.
 * Enter or Space on the button accepts; focus lands on it when the card appears. PRESENTATION ONLY: the server is the gate.
 */
export function RulesAcceptCard({ card, onAccept, busy, error }: { card: RulesCard; onAccept: () => void; busy: boolean; error: string | null }) {
    const ref = useRef<HTMLDivElement>(null);
    useEffect(() => { ref.current?.querySelector<HTMLButtonElement>('button')?.focus(); }, []);
    return (
        <div ref={ref} role="region" aria-label={t('Server rules')} style={{ margin: '0 8px 8px', padding: 14, borderRadius: 14, background: 'rgb(var(--cl-bright-rgb) / .06)' }}>
            <div style={{ fontWeight: 700, marginBottom: 6 }}>{t('Read and accept the rules to chat')}</div>
            {card.rules.length > 0 ? (
                <ol style={{ margin: '0 0 10px', paddingLeft: 20, maxHeight: 200, overflow: 'auto', fontSize: 13 }}>
                    {card.rules.map((r, i) => (
                        <li key={i}><strong>{r.title}</strong>{r.detail ? <div style={{ opacity: 0.75 }}>{r.detail}</div> : null}</li>
                    ))}
                </ol>
            ) : <p style={{ fontSize: 13, opacity: 0.75, margin: '0 0 10px' }}>{t('The moderators haven’t written any rules yet.')}</p>}
            <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                <ClButton onClick={onAccept} disabled={busy}>{(busy ? t('Saving…') : t('I agree'))}</ClButton>
                <span role="alert" style={{ fontSize: 12.5 }}>{error ?? ''}</span>
            </div>
        </div>
    );
}
