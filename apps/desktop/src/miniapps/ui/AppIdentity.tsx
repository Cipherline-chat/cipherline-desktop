/**
 * How an in-chat app looks in host UI: its tile (drawn by the HOST for first-party apps; another app's own icon out of
 * its signed release, see `appIcons.ts`), its name and the APP tag (contract §4.3, §9.1; I10: no impersonation). Bots keep the
 * BOT tag (components/apps/AppIdentity.tsx); apps get APP, in the violet the design renders use.
 */
import React from 'react';
import { CalendarDays, Clapperboard, ClipboardList, LayoutGrid, MessagesSquare, Monitor, ShieldCheck } from 'lucide-react';
import { useClTooltip } from '../../components/cl';
import { t } from '../../i18n';
import { useAppIcon } from '../appIcons';
import { PartyBoxGlyph } from './PartyBoxGlyph';
import { WordNoodleGlyph } from './WordNoodleGlyph';
import { TableFlipGlyph } from './TableFlipGlyph';
import './miniapps.css';

interface Look { icon: React.ComponentType<{ size?: number; strokeWidth?: number; 'aria-hidden'?: boolean }>; hue: string }

/** Cipherline's own apps (contract §1); the phones have the same list (`MiniappLook`). Anything else gets a letter tile. */
const LOOKS: Record<string, Look> = {
    'cl.watchparty': { icon: Clapperboard, hue: 'watch' },
    'cl.calendar': { icon: CalendarDays, hue: 'calendar' },
    'cl.boardnight': { icon: TableFlipGlyph, hue: 'board' },
    'cl.kiosk': { icon: Monitor, hue: 'web' },
    'cl.forum': { icon: MessagesSquare, hue: 'forum' },
    'cl.forms': { icon: ClipboardList, hue: 'forms' },
    'cl.verification': { icon: ShieldCheck, hue: 'verify' },
    'cl.wordnight': { icon: WordNoodleGlyph, hue: 'words' },
    'cl.partynight': { icon: PartyBoxGlyph, hue: 'party' },
};

export const AppTile: React.FC<{ appId: string; name: string; size?: number; className?: string }> = ({ appId, name, size = 20, className }) => {
    const look = LOOKS[appId];
    const Icon = look?.icon ?? LayoutGrid;
    const letter = (name.trim()[0] ?? '?').toUpperCase();
    const own = useAppIcon(appId);
    return (
        <span
            className={`mapp-tile${className ? ` ${className}` : ''}`}
            data-hue={look?.hue ?? 'other'}
            style={{ width: size, height: size, borderRadius: Math.round(size * 0.28) }}
            aria-hidden="true"
        >
            {look ? <Icon size={Math.round(size * 0.6)} strokeWidth={2.2} aria-hidden />
                : own ? <img src={own} alt="" draggable={false} style={{ width: size, height: size, borderRadius: 'inherit', objectFit: 'cover' }} />
                : <span style={{ fontSize: Math.round(size * 0.55) }}>{letter}</span>}
        </span>
    );
};

/** The APP tag. `compact` for rows where every pixel counts (channel list at 1000 px). */
export const MiniAppTag: React.FC<{ compact?: boolean }> = ({ compact }) => {
    const tip = useClTooltip(t('An app, not a person. It runs sealed off from your keys and messages.'));
    return (
        <>
            <span {...tip.anchorProps} aria-describedby={tip.describedBy} className={`mapp-tag${compact ? ' mapp-tag--compact' : ''}`}>{t('APP')}</span>
            {tip.tooltip}
        </>
    );
};
