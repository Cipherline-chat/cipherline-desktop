/**
 * The "What's new in <version>" dialog, and the host that decides when to show it.
 *
 * The decision (first launch after an update, never twice, never on a fresh
 * install) is utils/whatsNew.ts; the notes are CHANGELOG.md's `### What's new`,
 * baked in at build time. This file is the pixels and the wiring.
 *
 * Two editions of one dialog:
 *   - regular (Electron and Next, every update): Keys unboxing himself in a
 *     burst of confetti, then the notes as cards, each with its own icon.
 *   - next (Cipherline Next only, once per account per device): "You're on
 *     Cipherline Next". A new engine spins up, Keys waves from in front of it
 *     and a small crab (Rust's unofficial animal) scuttles in. What changed for
 *     the member, then this version's notes, if it has any.
 *
 * Every animation runs once and stops (no infinite loops: a dialog that sits
 * open must cost nothing), transform/opacity only (styles/whats-new.css).
 * Under reduced motion everything is already in place and nothing moves.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
    Bell, Gamepad2, Gift, Image as ImageIcon, MessageSquareText, MonitorUp, Music, PackageCheck, Palette, Phone,
    Rocket, Settings2, ShieldCheck, Sparkles, Users, Zap, type LucideIcon,
} from 'lucide-react';
import { ClButton, ClModal } from './cl';
import { DialogBody, DialogFooter, DialogHeader, useInitialFocus } from './dialog/DialogFrame';
import { Keys } from './mascot/Keys';
import { useModalExit } from '../hooks/useModalExit';
import { usePrefersReducedMotion } from '../hooks/usePrefersReducedMotion';
import { openExternalLink } from '../utils/openExternalLink';
import secureLocalStore from '../utils/secureLocalStore';
import { APP_VERSION } from '../constants';
import type { NoteItem, ReleaseNotes } from '../utils/changelogParse';
import {
    CHANGELOG_URL, OPEN_WHATS_NEW_EVENT, decideWhatsNew, formatReleaseDate, isNextHost, notesForVersion, readNextWelcomed,
    readSeenVersion, writeNextWelcomed, writeSeenVersion, type WhatsNewEdition,
} from '../utils/whatsNew';
import { noteAppsAnnounceEligibility } from '../utils/appsAnnouncement';
import { noteUltraPromoEligibility } from '../utils/ultraPromo';
import '../styles/whats-new.css';
import * as i18n from '../i18n';

/** Confetti around the stage: where each piece lands (from the middle), its turn, shape and colour. */
const CONFETTI: ReadonlyArray<{ x: number; y: number; r: number; s: 'bar' | 'dot' | 'tri'; c: 'lume' | 'glow' | 'flash' | 'info' }> = [
    { x: -150, y: -34, r: -30, s: 'bar', c: 'glow' },
    { x: -112, y: 26, r: 40, s: 'dot', c: 'flash' },
    { x: -178, y: 14, r: 12, s: 'tri', c: 'info' },
    { x: -82, y: -50, r: 70, s: 'dot', c: 'lume' },
    { x: 96, y: -46, r: 20, s: 'bar', c: 'flash' },
    { x: 142, y: -14, r: -50, s: 'tri', c: 'glow' },
    { x: 118, y: 30, r: 90, s: 'dot', c: 'info' },
    { x: 176, y: 8, r: -18, s: 'bar', c: 'lume' },
    { x: -58, y: 40, r: -64, s: 'bar', c: 'info' },
    { x: 70, y: 44, r: 30, s: 'dot', c: 'glow' },
];

const Confetti: React.FC = () => (
    <div className="wn-confetti" aria-hidden="true">
        {CONFETTI.map((p, i) => (
            <span
                key={i}
                className={`wn-bit wn-bit--${p.s} wn-tone--${p.c}`}
                style={{ '--x': `${p.x}px`, '--y': `${p.y}px`, '--r': `${p.r}deg`, '--i': i } as React.CSSProperties}
            />
        ))}
    </div>
);

/** Keys waves once he is in place (a controlled rising edge). */
function useWaveAfter(ms: number, reduced: boolean): boolean {
    const [wave, setWave] = useState(false);
    useEffect(() => {
        if (reduced) return;
        const t = window.setTimeout(() => setWave(true), ms);
        return () => window.clearTimeout(t);
    }, [ms, reduced]);
    return wave;
}

/** The unboxing: a box, its lid, and Keys coming out of it, with confetti. */
const UnboxArt: React.FC<{ reduced: boolean }> = ({ reduced }) => {
    const wave = useWaveAfter(1250, reduced);
    return (
        <div className={`wn-stage${reduced ? ' is-still' : ''}`} aria-hidden="true">
            <Confetti />
            <div className="wn-art">
                <div className="wn-box-back" />
                <div className="wn-keys">
                    <Keys size={64} interactive={false} waveOnMount={false} wave={wave} idleSway={false} ariaLabel={i18n.t('Keys, out of the box')} />
                </div>
                <div className="wn-box-front" />
                <div className="wn-lid" />
            </div>
        </div>
    );
};

/** A small crab in Flash coral, claws up. Static drawing; the wrappers move. */
const Crab: React.FC = () => (
    <svg className="wn-crab-svg" viewBox="0 0 64 44" focusable="false" aria-hidden="true">
        <g className="wn-crab-legs" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round">
            <path d="M16 30 L6 36" /><path d="M18 34 L10 42" /><path d="M48 30 L58 36" /><path d="M46 34 L54 42" />
        </g>
        <g className="wn-claw wn-claw--l">
            <path d="M18 24 L11 14" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
            <path d="M11 14 C3 13 2 4 8 2 C8 6 11 8 14 7 C15 10 14 13 11 14 Z" fill="currentColor" />
        </g>
        <g className="wn-claw wn-claw--r">
            <path d="M46 24 L53 14" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
            <path d="M53 14 C61 13 62 4 56 2 C56 6 53 8 50 7 C49 10 50 13 53 14 Z" fill="currentColor" />
        </g>
        <ellipse cx="32" cy="29" rx="17" ry="11" fill="currentColor" />
        <path d="M26 20 L25 13 M38 20 L39 13" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
        <circle cx="25" cy="12" r="3.4" fill="var(--cl-bright)" /><circle cx="39" cy="12" r="3.4" fill="var(--cl-bright)" />
        <circle cx="25.6" cy="12.4" r="1.7" fill="var(--cl-keys-ink)" /><circle cx="39.6" cy="12.4" r="1.7" fill="var(--cl-keys-ink)" />
        <path d="M27 31 Q32 35 37 31" fill="none" stroke="var(--cl-keys-ink)" strokeWidth="2" strokeLinecap="round" />
    </svg>
);

/** A cog, drawn once (12 teeth around a ring). */
const Cog: React.FC = () => {
    const teeth = Array.from({ length: 12 }, (_, i) => i * 30);
    return (
        <svg className="wn-cog-svg" viewBox="0 0 120 120" focusable="false" aria-hidden="true">
            <g fill="currentColor">
                {teeth.map((a) => <rect key={a} x="52" y="4" width="16" height="22" rx="4" transform={`rotate(${a} 60 60)`} />)}
            </g>
            <circle cx="60" cy="60" r="42" fill="currentColor" />
            <circle cx="60" cy="60" r="26" fill="var(--wn-stage-bg)" />
        </svg>
    );
};

/** Next's welcome: the new engine spins up, Keys waves in front of it, the crab arrives. */
const NextArt: React.FC<{ reduced: boolean }> = ({ reduced }) => {
    const wave = useWaveAfter(1400, reduced);
    return (
        <div className={`wn-stage wn-stage--next${reduced ? ' is-still' : ''}`} aria-hidden="true">
            <div className="wn-streaks"><i /><i /><i /><i /></div>
            <Confetti />
            <div className="wn-next-art">
                <div className="wn-cog"><Cog /></div>
                <div className="wn-next-keys">
                    <Keys size={68} interactive={false} waveOnMount={false} wave={wave} idleSway={false} ariaLabel={i18n.t('Keys, waving')} />
                </div>
                <div className="wn-crab"><div className="wn-crab-step"><Crab /></div></div>
            </div>
        </div>
    );
};

type Tone = 'lume' | 'glow' | 'flash' | 'info';
const TONES: Tone[] = ['lume', 'glow', 'flash', 'info'];

/** An icon for a note, from the English words of the CHANGELOG bullet (the notes are written in English). */
const ICON_RULES: ReadonlyArray<[RegExp, LucideIcon]> = [
    [/\b(call|calls|voice|ping|huddle|camera|mic)/i, Phone],
    [/\b(music|song|spotify|soundcloud|playlist|listening)/i, Music],
    [/\b(secur|privacy|private|encrypt|keys?\b|safe|protect)/i, ShieldCheck],
    [/\b(fast|faster|speed|lighter|memory|instant|quick)/i, Zap],
    [/\b(server|member|invite|friends|community|discord)/i, Users],
    [/\b(picture|image|photo|gif|instagram|video|reel)/i, ImageIcon],
    [/\b(theme|colour|color|look|design|style)/i, Palette],
    [/\b(notification|alert|badge)/i, Bell],
    [/\b(game|games|play)/i, Gamepad2],
    [/\b(update|windows|mac|linux|next|rust)/i, Rocket],
    [/\b(setting|option)/i, Settings2],
    [/\b(paste|format|table|message|chat|reply|thread)/i, MessageSquareText],
    [/\b(gift|anniversary|birthday|reward)/i, Gift],
];
// eslint-disable-next-line react-refresh/only-export-components -- co-located pure helper (tested); splitting the file would only affect dev Fast Refresh
export function iconForNote(item: Pick<NoteItem, 'title' | 'text'>): LucideIcon {
    const head = item.title ?? '';
    for (const [re, Icon] of ICON_RULES) if (re.test(head)) return Icon;   // the bold lead decides first
    for (const [re, Icon] of ICON_RULES) if (re.test(item.text)) return Icon;
    return Sparkles;
}

const NoteList: React.FC<{ notes: ReleaseNotes; startAt?: number; heading?: string }> = ({ notes, startAt = 0, heading }) => {
    let n = startAt;
    return (
        <>
            {heading && <h3 className="wn-also">{heading}</h3>}
            {notes.groups.map((g, gi) => (
                <section key={gi} className="wn-group" aria-label={g.title ?? undefined}>
                    {g.title && <h3 className="wn-gtitle">{g.title}</h3>}
                    <ul className="wn-list">
                        {g.items.map((it, ii) => {
                            const i = n++;
                            const Icon = iconForNote(it);
                            return (
                                <li key={ii} className={`wn-item wn-tone--${TONES[i % TONES.length]}`} style={{ '--i': Math.min(i, 9) } as React.CSSProperties}>
                                    <span className="wn-ico" aria-hidden="true"><Icon size={16} strokeWidth={2.4} /></span>
                                    <span className="wn-itext">
                                        {it.title && <b className="wn-ititle">{it.title}</b>}
                                        <span>{it.text}</span>
                                    </span>
                                </li>
                            );
                        })}
                    </ul>
                </section>
            ))}
        </>
    );
};

/** What changed for the member when they arrive on Next. */
const NextPerks: React.FC = () => {
    const perks: Array<{ Icon: LucideIcon; tone: Tone; title: string; text: string }> = [
        { Icon: Zap, tone: 'glow', title: i18n.t('Faster and lighter'), text: i18n.t('A new engine, built to start quicker and use less of your PC.') },
        { Icon: PackageCheck, tone: 'lume', title: i18n.t('Everything came with you'), text: i18n.t('Your account, settings and keys moved across on this PC.') },
        { Icon: ShieldCheck, tone: 'info', title: i18n.t('Same privacy'), text: i18n.t('Still end-to-end encrypted. Only the people in a chat can read it.') },
        { Icon: MonitorUp, tone: 'flash', title: i18n.t('Windows’ own share picker'), text: i18n.t('Share a screen or a window with the Windows picker, sound included.') },
    ];
    return (
        <ul className="wn-perks">
            {perks.map((p, i) => (
                <li key={i} className={`wn-perk wn-tone--${p.tone}`} style={{ '--i': i } as React.CSSProperties}>
                    <span className="wn-ico" aria-hidden="true"><p.Icon size={17} strokeWidth={2.4} /></span>
                    <b className="wn-ititle">{p.title}</b>
                    <span className="wn-perk-text">{p.text}</span>
                </li>
            ))}
        </ul>
    );
};

interface DialogProps {
    /** The notes for this version; may be null only in the `next` edition. */
    notes: ReleaseNotes | null;
    edition?: WhatsNewEdition;
    /** The running version (the `next` edition names it when there are no notes). */
    version?: string;
    onClose: () => void;
}

export const WhatsNewDialog: React.FC<DialogProps> = ({ notes, edition = 'regular', version = APP_VERSION, onClose }) => {
    const { closing, handleClose } = useModalExit(onClose, 200);
    const reduced = usePrefersReducedMotion();
    const primarySlot = useRef<HTMLDivElement>(null);
    useInitialFocus(primarySlot, !closing);
    const isNext = edition === 'next';
    const date = notes ? formatReleaseDate(notes.date) : null;
    const shownVersion = notes && notes.version !== 'Unreleased' ? notes.version : version;
    const title = isNext
        ? i18n.t('You’re on Cipherline Next')
        : notes?.version === 'Unreleased' ? i18n.t('What’s new (draft)') : i18n.t('What’s new in {version}', { version: notes?.version ?? version });
    const subtitle = isNext
        ? i18n.t('Version {version}, now running on Rust', { version: shownVersion })
        : date ? i18n.t('Released {date}', { date }) : undefined;

    return (
        <ClModal
            open={!closing}
            onClose={handleClose}
            width={548}
            label={title}
            cardClassName={`dlg-card wn-card${isNext ? ' wn-card--next' : ''}`}
            overlayStyle={{ zIndex: 10001 }}
        >
            <DialogHeader
                icon={isNext ? <Rocket size={18} strokeWidth={2.2} /> : <Sparkles size={18} strokeWidth={2.2} />}
                title={title}
                subtitle={subtitle}
            />
            <DialogBody>
                {isNext ? <NextArt reduced={reduced} /> : <UnboxArt reduced={reduced} />}
                <div className={`wn-scroll${reduced ? ' is-still' : ''}`} tabIndex={0} role="region" aria-label={isNext ? i18n.t('What’s new in Cipherline Next') : i18n.t('Release notes')}>
                    {isNext && (
                        <>
                            <p className="wn-lead">{i18n.t('Same Cipherline, brand-new engine. We rebuilt the app underneath in Rust, and everything is right where you left it.')}</p>
                            <NextPerks />
                        </>
                    )}
                    {notes && (
                        <NoteList
                            notes={notes}
                            startAt={isNext ? 4 : 0}
                            heading={isNext ? i18n.t('Also new in {version}', { version: shownVersion }) : undefined}
                        />
                    )}
                </div>
            </DialogBody>
            <DialogFooter>
                <ClButton variant="ghost" size="sm" onClick={() => { openExternalLink(CHANGELOG_URL); }}>
                    {i18n.t('See all release notes')}</ClButton>
                <div className="dlg-focus-slot" ref={primarySlot}>
                    <ClButton size="sm" onClick={handleClose}>{isNext ? i18n.t('Let’s go') : i18n.t('Got it')}</ClButton>
                </div>
            </DialogFooter>
        </ClModal>
    );
};

/** How long after the app is ready (and calm) before the dialog arrives. */
export const WHATS_NEW_DELAY_MS = 1200;

interface HostProps {
    /** True when it is a good moment: the app is loaded, not locked, not in or answering a call. */
    enabled: boolean;
    /** The running version; the app's own by default (a prop for tests). */
    version?: string;
    /** Cipherline Next (the Rust host)? Read from the shim by default (a prop for tests). */
    nextHost?: boolean;
}

interface Shown { notes: ReleaseNotes | null; edition: WhatsNewEdition }

/**
 * Mounted once in the signed-in app. Decides ONCE per session (after the
 * account's store is readable) whether this launch is the first after an
 * update; records the version the moment the dialog opens.
 */
export const WhatsNewHost: React.FC<HostProps> = ({ enabled, version = APP_VERSION, nextHost = isNextHost() }) => {
    const [shown, setShown] = useState<Shown | null>(null);
    const decided = useRef(false);
    const enabledRef = useRef(enabled);
    enabledRef.current = enabled;

    useEffect(() => {
        if (!enabled || decided.current) return;
        let cancelled = false;
        let timer: number | undefined;
        void secureLocalStore.whenAccountReady().catch(() => { /* read anyway */ }).then(() => {
            if (cancelled || decided.current) return;
            const lastSeen = readSeenVersion();
            noteAppsAnnounceEligibility(lastSeen);               // before this launch records its version
            noteUltraPromoEligibility(lastSeen);
            const d = decideWhatsNew(version, lastSeen, undefined, nextHost ? { welcomed: readNextWelcomed() } : undefined);
            if (d.action === 'none') { decided.current = true; return; }
            if (d.action === 'record') {
                decided.current = true;
                writeSeenVersion(version);
                if (nextHost) writeNextWelcomed();   // a fresh Next sign-in never gets the welcome later
                return;
            }
            // Show: after a beat, and only if it is still a good moment then.
            timer = window.setTimeout(() => {
                if (cancelled || !enabledRef.current) return;   // not decided: the next calm moment retries
                decided.current = true;
                writeSeenVersion(version);                       // seen from the moment it opens
                if (d.edition === 'next') writeNextWelcomed();
                setShown({ notes: d.notes, edition: d.edition ?? 'regular' });
            }, WHATS_NEW_DELAY_MS);
        });
        return () => { cancelled = true; if (timer !== undefined) window.clearTimeout(timer); };
    }, [enabled, version, nextHost]);

    // On demand: Settings -> Advanced (and, in a dev build only, ?whats-new=<version|draft|next>).
    useEffect(() => {
        const open = (v?: string, edition: WhatsNewEdition = 'regular') => {
            const n = notesForVersion(v || version);
            if (edition === 'next') setShown({ notes: n, edition });
            else if (n) setShown({ notes: n, edition });
        };
        const onOpen = (e: Event) => {
            const d = (e as CustomEvent<{ version?: string; edition?: WhatsNewEdition } | undefined>).detail;
            open(d?.version, d?.edition === 'next' ? 'next' : 'regular');
        };
        window.addEventListener(OPEN_WHATS_NEW_EVENT, onOpen);
        if (import.meta.env.DEV) {
            const q = new URLSearchParams(window.location.search).get('whats-new');
            if (q === 'next') open(undefined, 'next');
            else if (q) open(q === 'draft' || q === 'preview' ? 'Unreleased' : q);
        }
        return () => window.removeEventListener(OPEN_WHATS_NEW_EVENT, onOpen);
    }, [version]);

    const close = useCallback(() => setShown(null), []);
    if (!shown) return null;
    return <WhatsNewDialog notes={shown.notes} edition={shown.edition} version={version} onClose={close} />;
};

export default WhatsNewHost;
