/**
 * CallNamingSection — the "Call names" block of a Calls channel's settings
 * (create + edit). Controlled: the dialog owns the draft, this renders it.
 *
 * Rows, top to bottom:
 *   • Never change call names (master switch) — when on, the two automatic /
 *     rename rows below are disabled with a note, because the server ignores
 *     them (a locked channel shows no game and accepts no rename).
 *   • Name new calls — how a call is named when it starts. Still applies
 *     when locked: it is the name the call then keeps.
 *   • While a game is being played — replace / after / don't show.
 *   • Call starters can rename their call.
 * A live example line under them mirrors exactly what the shared policy
 * functions will produce.
 */
import React, { useRef } from 'react';
import { Lock, Tag, Gamepad2, Pencil } from 'lucide-react';
import { ClInput, ClSelect, ClToggle } from '../cl';
import type { CallNameStyle, CallNamingSettings } from '@cipherline/shared';
import { CALL_NAME_MAX_LENGTH, DISPLAY_NAME_MAX_UNITS_PER_GRAPHEME } from '@cipherline/shared';

/** Paste guard in UTF-16 units; the real limit (grapheme clusters) is validated. */
const CALL_NAME_INPUT_MAX_UNITS = CALL_NAME_MAX_LENGTH * DISPLAY_NAME_MAX_UNITS_PER_GRAPHEME;
import { callNamingFormError, previewCallNames } from '../../utils/callNaming';
import * as i18n from '../../i18n';

interface Props {
    value: CallNamingSettings;
    onChange: (next: CallNamingSettings) => void;
    /** The channel's name as currently typed (for {channel} and the fixed fallback). */
    channelName: string;
    /** Name used for {host} in the example line. */
    exampleHost?: string;
    disabled?: boolean;
}

const EXAMPLE_GAME = i18n.msg('Elden Ring');
const TOKENS = ['{host}', '{channel}', '{n}'] as const;

/** One switch / select row of a Calls channel settings card. Shared with
 *  CallBehaviorSection so the two cards cannot drift apart visually. */
export const Row: React.FC<{ icon: React.ReactNode; label: string; sublabel: React.ReactNode; control: React.ReactNode; dim?: boolean; children?: React.ReactNode }> = ({
    icon, label, sublabel, control, dim, children,
}) => (
    <div className={`px-3 py-2.5 ${dim ? 'opacity-55' : ''}`}>
        <div className="flex items-center gap-3">
            <div className="w-6 h-6 rounded-md bg-cl-lume/10 text-cl-lume-text/80 flex items-center justify-center shrink-0">{icon}</div>
            <div className="min-w-0 flex-1">
                <div className="text-[12.5px] font-semibold text-cl-text leading-tight">{label}</div>
                <div className="text-[10.5px] text-cl-faint leading-snug">{sublabel}</div>
            </div>
            <div className="shrink-0">{control}</div>
        </div>
        {children}
    </div>
);

export const CallNamingSection: React.FC<Props> = ({ value, onChange, channelName, exampleHost = 'Alex', disabled }) => {
    const set = (patch: Partial<CallNamingSettings>) => onChange({ ...value, ...patch });
    const templateRef = useRef<HTMLInputElement>(null);
    const channel = channelName.trim() || 'General';
    const error = callNamingFormError(value);
    const preview = previewCallNames(value, { host: exampleHost, channel, game: i18n.tDynamic(EXAMPLE_GAME) });
    const autoNote = value.locked ? 'Off while “Never change call names” is on.' : null;

    const insertToken = (tok: string) => {
        const el = templateRef.current;
        const cur = value.template ?? '';
        const at = el?.selectionStart ?? cur.length;
        const end = el?.selectionEnd ?? at;
        const next = cur.slice(0, at) + tok + cur.slice(end);
        set({ template: next });
        requestAnimationFrame(() => {
            el?.focus();
            const pos = Math.min(at + tok.length, next.length);
            el?.setSelectionRange(pos, pos);
        });
    };

    const styleOptions: { value: CallNameStyle; label: string }[] = [
        { value: 'host', label: i18n.t('Starter’s name — “{exampleHost}’s Call”', { exampleHost }) },
        { value: 'numbered', label: i18n.t('Channel name + number — “{channel} 2”', { channel }) },
        { value: 'fixed', label: i18n.t('Always the same name') },
        { value: 'template', label: i18n.t('Custom pattern') },
    ];

    return (
        <div className="rounded-xl border border-solid border-cl-border/50 bg-cl-surface/40 divide-y divide-white/[0.05]" data-testid="call-naming">
            <Row
                icon={<Lock size={13} />}
                label={i18n.t('Never change call names')}
                sublabel={i18n.t('Calls keep the name they start with — no game names, no renaming.')}
                control={<ClToggle checked={value.locked} onChange={v => set({ locked: v })} disabled={disabled} aria-label={i18n.t('Never change call names')} />}
            />
            <Row
                icon={<Tag size={13} />}
                label={i18n.t('Name new calls')}
                sublabel={i18n.t('What a call is called when someone starts it.')}
                control={
                    <ClSelect<CallNameStyle>
                        options={styleOptions}
                        value={value.style}
                        onChange={v => set({ style: v })}
                        ariaLabel={i18n.t('Name new calls')}
                        disabled={disabled}
                        style={{ width: 250 }}
                    />
                }
            >
                {value.style === 'fixed' && (
                    <div className="mt-2 pl-9">
                        <ClInput
                            value={value.fixed_name ?? ''}
                            onChange={e => set({ fixed_name: e.target.value })}
                            placeholder={i18n.t('{channel} (leave empty to use the channel name)', { channel })}
                            maxLength={CALL_NAME_INPUT_MAX_UNITS}
                            aria-label={i18n.t('Call name')}
                            disabled={disabled}
                            className="w-full"
                        />
                    </div>
                )}
                {value.style === 'template' && (
                    <div className="mt-2 pl-9 space-y-1.5">
                        <ClInput
                            ref={templateRef}
                            value={value.template ?? ''}
                            onChange={e => set({ template: e.target.value })}
                            placeholder={i18n.t('\'{\'channel\'}\' \'{\'n\'}\'')}
                            maxLength={CALL_NAME_INPUT_MAX_UNITS}
                            aria-label={i18n.t('Call name pattern')}
                            disabled={disabled}
                            className="w-full"
                        />
                        <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] text-cl-faint">
                            <span>{i18n.t('Insert:')}</span>
                            {TOKENS.map(t => (
                                <button
                                    key={t}
                                    type="button"
                                    disabled={disabled}
                                    onClick={() => insertToken(t)}
                                    className="px-1.5 h-[20px] rounded-md border border-solid border-cl-border/50 text-cl-muted hover:border-cl-lume/40 hover:text-cl-lume-text font-mono"
                                >
                                    {t}
                                </button>
                            ))}
                            <span className="ml-1">{i18n.t('starter · channel · lowest free number')}</span>
                        </div>
                    </div>
                )}
            </Row>
            <Row
                icon={<Gamepad2 size={13} />}
                label={i18n.t('Show the game being played')}
                sublabel={autoNote ?? i18n.t('The call is titled with the game while at least half of it plays the same one.')}
                dim={value.locked}
                control={
                    <ClToggle
                        checked={value.game === 'replace'}
                        onChange={v => set({ game: v ? 'replace' : 'off' })}
                        disabled={disabled || value.locked}
                        aria-label={i18n.t('Show the game being played')}
                    />
                }
            />
            <Row
                icon={<Pencil size={13} />}
                label={i18n.t('Call starters can rename their call')}
                sublabel={autoNote ?? i18n.t('Off: only people who can manage this channel rename calls.')}
                dim={value.locked}
                control={
                    <ClToggle
                        checked={value.starter_can_rename}
                        onChange={v => set({ starter_can_rename: v })}
                        disabled={disabled || value.locked}
                        aria-label={i18n.t('Call starters can rename their call')}
                    />
                }
            />
            <div className="px-3 py-2 text-[11px]" aria-live="polite">
                {error ? (
                    <span className="text-cl-flash-text" role="alert">{error}</span>
                ) : (
                    <span className="text-cl-faint" data-testid="call-naming-example">
                        {i18n.tx('Example: <span>{start}</span>', { start: preview.start }, { span: (chunks) => <span className="text-cl-muted">{chunks}</span> })}
                        {preview.whilePlaying
                            ? <> {' '}{i18n.tx('→ <span>{whilePlaying}</span> while playing {EXAMPLE_GAME}', { whilePlaying: preview.whilePlaying, EXAMPLE_GAME }, { span: (chunks) => <span className="text-cl-muted">{chunks}</span> })}</>
                            : value.locked ? ' ' + i18n.t('— never changes') : ' ' + i18n.t('— stays the same while playing')}
                    </span>
                )}
            </div>
        </div>
    );
};

export default CallNamingSection;
