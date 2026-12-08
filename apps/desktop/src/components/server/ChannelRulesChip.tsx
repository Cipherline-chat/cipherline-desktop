import { useRef, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { useChannelRuleSummary } from '../../hooks/useServerRules';
import { ClMenu } from '../cl';
import { t } from '../../i18n';

/**
 * "Filters" chip (owner 2026-12-02: "6 rules" collided with the server's rules): a small shield chip that opens a popover listing every rule that can stop a message
 * here, in plain words (plan 6.3, SPEC 5.5), plus the one thing a server can ask of members' apps without stopping anyone: blurring images
 * that look explicit ("media.explicit_blur"; members are entitled to know). Hidden when nothing applies. A custom word list shows by NAME only, never its contents.
 * PRESENTATION ONLY: the lines come from `useChannelRuleSummary`. The popover is the shared `ClMenu` (portaled, end-aligned,
 * flips and clamps, Escape through the shared stack and focus returns to the chip), so the header can never clip it.
 */
export function ChannelRulesChip({ serverId, channelId }: { serverId: string | null; channelId: string | null }) {
    const lines = useChannelRuleSummary(serverId, channelId);
    const [open, setOpen] = useState(false);
    const btn = useRef<HTMLButtonElement>(null);
    if (lines.length === 0) return null;
    return (
        <span className="cl-chan-hchip" style={{ position: 'relative', display: 'inline-flex' }}>
            <button ref={btn} type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(o => !o)}
                title={t('Message filters in this channel')} aria-label={t('Message filters in this channel')} style={{ display: 'inline-flex', gap: 4, alignItems: 'center', background: 'none', border: 0, color: 'inherit', cursor: 'pointer', opacity: 0.8 }}>
                <ShieldCheck size={14} aria-hidden="true" />
                <span className="cl-chan-hlabel" style={{ fontSize: 12 }}>{t('Filters')}</span>
            </button>
            <ClMenu open={open} onClose={() => setOpen(false)} anchorRef={btn} align="end" role="dialog" label={t('Message filters in this channel')} contentWidth={280} maxWidth={340}>
                <ul style={{ margin: 0, padding: '10px 12px 10px 28px', fontSize: 13 }}>
                    {lines.map(l => <li key={l.id}>{l.text}</li>)}
                </ul>
            </ClMenu>
        </span>
    );
}
