/**
 * "Apps and bots are here": shown once to people who updated (utils/appsAnnouncement.ts).
 * Two big doors, one to the app directory and one to the bot store, both inside Discover.
 * The art is our own drawing; every animation runs once and stops.
 */
import React from 'react';
import { ArrowRight, Bot, CalendarDays, Dices, Gamepad2, Play, Sparkles, type LucideIcon } from 'lucide-react';
import { ClButton, ClModal } from '../cl';
import { DialogBody, DialogFooter, DialogHeader } from '../dialog/DialogFrame';
import { Keys } from '../mascot/Keys';
import { useModalExit } from '../../hooks/useModalExit';
import { usePrefersReducedMotion } from '../../hooks/usePrefersReducedMotion';
import type { DiscoverTab } from '../../utils/openDiscover';
import '../../styles/apps-announcement.css';
import * as i18n from '../../i18n';

/** A command name, the same in every language. */
const BOT_COMMAND = '/poll';

/** A friendly bot head, drawn here. */
const BotFace: React.FC = () => (
    <svg viewBox="0 0 72 68" focusable="false" aria-hidden="true">
        <path d="M36 14 V6" stroke="currentColor" strokeWidth="4" strokeLinecap="round" />
        <circle cx="36" cy="5" r="5" fill="var(--cl-flash)" />
        <rect x="2" y="30" width="8" height="18" rx="4" fill="currentColor" />
        <rect x="62" y="30" width="8" height="18" rx="4" fill="currentColor" />
        <rect x="8" y="14" width="56" height="50" rx="18" fill="currentColor" />
        <rect x="16" y="24" width="40" height="28" rx="12" fill="var(--cl-keys-ink)" />
        <circle cx="28" cy="36" r="4.5" fill="var(--cl-lume)" />
        <circle cx="44" cy="36" r="4.5" fill="var(--cl-lume)" />
        <path d="M29 44 Q36 49 43 44" fill="none" stroke="var(--cl-lume)" strokeWidth="3" strokeLinecap="round" />
    </svg>
);

const Tile: React.FC<{ icon: LucideIcon; tone: string; slot: string; i: number }> = ({ icon: Icon, tone, slot, i }) => (
    <span className={`aan-tile aan-tile--${slot} aan-tone--${tone}`} style={{ '--i': i } as React.CSSProperties}>
        <Icon size={24} strokeWidth={2.3} />
    </span>
);

const Stage: React.FC<{ still: boolean }> = ({ still }) => (
    <div className={`aan-stage${still ? ' is-still' : ''}`} aria-hidden="true">
        <Tile icon={Gamepad2} tone="lume" slot="a" i={0} />
        <Tile icon={Play} tone="flash" slot="b" i={1} />
        <Tile icon={CalendarDays} tone="glow" slot="c" i={2} />
        <Tile icon={Dices} tone="info" slot="d" i={3} />
        <div className="aan-keys">
            <Keys size={84} interactive={false} waveOnMount={false} idleSway={false} ariaLabel={i18n.t('Keys')} />
        </div>
        <div className="aan-bot">
            <span className="aan-say">{BOT_COMMAND}</span>
            <BotFace />
        </div>
    </div>
);

const Door: React.FC<{ icon: LucideIcon; tone: string; name: string; text: string; cta: string; onClick: () => void; autoFocus?: boolean }> = ({ icon: Icon, tone, name, text, cta, onClick, autoFocus }) => (
    <button type="button" className={`aan-door aan-tone--${tone}`} onClick={onClick} autoFocus={autoFocus}>
        <span className="aan-door-icon"><Icon size={20} strokeWidth={2.3} /></span>
        <span className="aan-door-name">{name}</span>
        <span className="aan-door-text">{text}</span>
        <span className="aan-door-cta">{cta}<ArrowRight size={15} strokeWidth={2.6} /></span>
    </button>
);

interface Props {
    onClose: () => void;
    /** Close, then open Discover on this tab. */
    onBrowse: (tab: Extract<DiscoverTab, 'apps' | 'bots'>) => void;
}

export const AppsAnnouncementDialog: React.FC<Props> = ({ onClose, onBrowse }) => {
    const { closing, handleClose } = useModalExit(onClose, 200);
    const reduced = usePrefersReducedMotion();
    const title = i18n.t('Apps and bots are here');
    return (
        <ClModal open={!closing} onClose={handleClose} width={580} label={title} cardClassName="dlg-card aan-card" overlayStyle={{ zIndex: 10001 }}>
            <DialogHeader icon={<Sparkles size={18} strokeWidth={2.2} />} title={title} subtitle={i18n.t('Do more together, right inside Cipherline')} />
            <DialogBody>
                <Stage still={reduced} />
                <div className="aan-doors">
                    <Door
                        icon={Gamepad2} tone="lume" autoFocus
                        name={i18n.t('Apps')}
                        text={i18n.t('Watch videos together, play games and plan events, right in your chats and calls.')}
                        cta={i18n.t('Browse apps')}
                        onClick={() => onBrowse('apps')}
                    />
                    <Door
                        icon={Bot} tone="flash"
                        name={i18n.t('Bots')}
                        text={i18n.t('Add helpers to your server for polls, reminders, giveaways and more.')}
                        cta={i18n.t('Browse bots')}
                        onClick={() => onBrowse('bots')}
                    />
                </div>
            </DialogBody>
            <DialogFooter>
                <span className="aan-hint">{i18n.t('You can find them any time in Discover.')}</span>
                <ClButton variant="ghost" size="sm" onClick={handleClose}>{i18n.t('Maybe later')}</ClButton>
            </DialogFooter>
        </ClModal>
    );
};
