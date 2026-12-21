/**
 * The "who reacted" card over a reaction chip (moved out of ChatPane so the bot-UI harness draws the real one).
 * A bot reactor shows its name with the BOT tag (contract 9.5.b), never "app".
 */
import React from 'react';
import { createPortal } from 'react-dom';
import { t } from '../i18n';
import { AppTag } from './apps/AppIdentity';

export interface ReactorsTip {
    emoji: string;
    names: string[];
    /** Parallel to `names`: true for a bot. */
    bots?: boolean[];
    rect: DOMRect;
}

export const ReactorsTooltip: React.FC<{ tip: ReactorsTip; glyph: React.ReactNode }> = ({ tip, glyph }) => createPortal(
    <div
        data-reactors-tooltip=""
        style={{
            position:      'fixed',
            // Centred ON the pill (translateX(-50%)): the box is 120-220px wide, so the old
            // fixed "-90" offset put a narrow tooltip ~30px left of its pill, over the avatar column.
            left:          Math.max(118, Math.min(tip.rect.left + tip.rect.width / 2, window.innerWidth - 118)),
            top:           tip.rect.top > 80 ? tip.rect.top - 8 : tip.rect.bottom + 8,
            transform:     tip.rect.top > 80 ? 'translate(-50%, -100%)' : 'translateX(-50%)',
            zIndex:        9999,
            background:    'var(--cl-deep)',
            border:        '1px solid rgb(var(--cl-bright-rgb) / 0.10)',
            borderRadius:  10,
            boxShadow:     '0 4px 20px rgb(var(--cl-shade-rgb) / 0.55)',
            padding:       '8px 12px',
            minWidth:      120,
            maxWidth:      220,
            pointerEvents: 'none',
        }}
    >
        <div style={{ fontSize: 22, textAlign: 'center', marginBottom: 4 }}>{glyph}</div>
        <div style={{ fontSize: 11, color: 'var(--cl-faint)', marginBottom: 4, textAlign: 'center', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
            {t('Reacted')}</div>
        {tip.names.map((name, i) => (
            <div key={i} data-reactor-bot={tip.bots?.[i] ? '' : undefined} style={{ fontSize: 13, color: 'var(--cl-text)', padding: '1px 0', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, minWidth: 0 }}>
                <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</span>
                {tip.bots?.[i] && <AppTag kind="app" />}
            </div>
        ))}
    </div>,
    document.body,
);
