import React from 'react';
import { PhoneCall, Loader2 } from 'lucide-react';
import { MicIcon, HeadphonesIcon } from '../icons/SlashableIcon';
import type { CallJoinPhase } from '../../utils/callJoinFlow';
import { joinPhaseLabel } from '../../utils/callJoinFlow';
import { t } from '../../i18n';
import { PingReadout } from './PingReadout';
import { NoiseSwitch } from './NoiseSwitch';
import { PopoutButton } from './popout/PopoutButton';
import type { VoiceSettingsHook } from '../../hooks/useVoiceSettings';

/**
 * The call controls while a join is still in flight (see utils/callJoinFlow.ts).
 *
 * Same capsule as the real ControlBar (.cl-console / .cl-ctrlbtn, so it sits
 * in exactly the same place at exactly the same size), with:
 *   - mic + deafen live — pressing them records the user's INTENT, which is
 *     applied the moment the room connects (a pre-muted join never publishes
 *     the mic at all — see CallPane's `audio` prop);
 *   - the three video slots replaced by one status segment with a spinner and
 *     "Joining… / Securing… / Connecting…";
 *   - Leave, which works in every phase: it cancels a join whose request is
 *     still in flight, or tears down a call that is mounted but not yet up.
 * When the room reports Connected, Dashboard stops rendering this in the same
 * commit SidebarConference mounts the real ControlBar into #call-controlbar-root.
 *
 * Deliberately no mount/exit animation: the real bar has none either (see the
 * note above .cl-share-live in index.css), and a fade here would read as the
 * controls arriving late — the opposite of the point.
 */
export interface JoiningControlBarProps {
    phase: CallJoinPhase;
    muted: boolean;
    deafened: boolean;
    /** False when the join's token carries no microphone grant (listen-only). */
    canSpeak: boolean;
    onToggleMute: () => void;
    onToggleDeafen: () => void;
    onLeave: () => void;
    /** For the dock's noise-suppression switch, so it is there (and usable) before the room connects too. */
    voice?: VoiceSettingsHook;
}

const offTone: React.CSSProperties = { background: 'var(--cl-ctrl-off, rgb(var(--cl-flash-rgb) / 0.16))', color: 'var(--cl-flash-text)' };
const neutralTone: React.CSSProperties = { background: 'var(--cl-ctrl-fill, transparent)', color: 'rgb(var(--cl-bright-rgb) / 0.92)' };
const disabledTone: React.CSSProperties = { background: 'rgb(var(--cl-bright-rgb) / 0.035)', color: 'rgb(var(--cl-bright-rgb) / 0.28)', boxShadow: 'none' };

export const JoiningControlBar = ({ phase, muted, deafened, canSpeak, onToggleMute, onToggleDeafen, onLeave, voice }: JoiningControlBarProps) => {
    const micOff = muted || deafened || !canSpeak;
    const label = joinPhaseLabel(phase);
    return (
        <div className="shrink-0 w-full select-none" data-call-joining={phase}>
            <div className="cl-console">
                <div className="cl-console-inner">
                    {/* The dock's top row, as in ControlBar: "—" until the room connects, so nothing moves at the hand-over. */}
                    <div className="cl-console-status" data-testid="call-console-ping">
                        <PingReadout stats={null} variant="dock" className="px-1 py-0.5" />
                        <NoiseSwitch voice={voice} />
                        <PopoutButton />
                    </div>
                    <button
                        type="button"
                        className="cl-ctrlbtn"
                        data-tone={micOff ? 'off' : 'neutral'}
                        disabled={!canSpeak}
                        aria-pressed={micOff}
                        aria-label={!canSpeak ? t('You don\'t have permission to speak here') : micOff ? t('Unmute') : t('Mute')}
                        title={!canSpeak ? t('You don\'t have permission to speak here') : micOff ? t('Unmute') : t('Mute')}
                        onClick={onToggleMute}
                        style={!canSpeak ? disabledTone : micOff ? offTone : neutralTone}
                    >
                        <span className="cl-ico"><MicIcon off={micOff} className="w-4 h-4" /></span>
                    </button>

                    <button
                        type="button"
                        className="cl-ctrlbtn"
                        data-tone={deafened ? 'off' : 'neutral'}
                        aria-pressed={deafened}
                        aria-label={deafened ? t('Undeafen') : t('Deafen')}
                        title={deafened ? t('Undeafen') : t('Deafen')}
                        onClick={onToggleDeafen}
                        style={deafened ? offTone : neutralTone}
                    >
                        <span className="cl-ico"><HeadphonesIcon off={deafened} className="w-4 h-4" /></span>
                    </button>

                    <span className="cl-console-sep" aria-hidden="true" />

                    {/* Holds the width of camera + share + fullscreen so nothing
                        shifts when the real controls take over. */}
                    <div className="cl-join-status" role="status" aria-live="polite">
                        <Loader2 className="cl-join-spinner motion-safe:animate-spin" aria-hidden="true" />
                        <span className="cl-join-label">{label}</span>
                    </div>

                    <span className="cl-console-sep cl-console-sep--leave" aria-hidden="true" />

                    <button
                        type="button"
                        className="cl-ctrlbtn cl-ctrlbtn--wide"
                        data-tone="danger"
                        onClick={onLeave}
                        title={t('Leave Call')}
                        aria-label={t('Leave call')}
                        style={{ background: 'var(--cl-flash)', color: '#fff' }}
                    >
                        <span className="cl-ico"><PhoneCall className="w-4 h-4 rotate-[135deg]" /></span>
                        <span className="cl-ctrl-label">{t('Leave')}</span>
                    </button>
                </div>
            </div>
        </div>
    );
};
