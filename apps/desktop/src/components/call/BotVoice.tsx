/**
 * Speak-only voice bots in a Calls-channel call (spec section 20, docs/plans/bot-voice-speak-only.md, task V3).
 *
 * Three pieces:
 *   - BotVoiceStore: one per CallPane; what the strip draws (bots in the call, who I muted, bots a moderator turned off).
 *   - BotVoiceBridge (inside <LiveKitRoom>): keeps the per-person key provider's roster in step with the room
 *     (room key under people, the bot's send key under the bot only), advertises cl.bvk / cl.bvh, answers the bot's
 *     key requests through BotVoiceHandoff, and stops receiving a bot this member muted.
 *   - BotVoiceStrip (in the call controls): each bot as a row with the BOT tag, speaking light, a volume (capped at
 *     100 %), mute for me, Report, and for moderators Remove / Turn voice off (and back on).
 *
 * Nothing here ever holds the bot's key: B is derived inside the provider, and the sealed copy for the bot is made in
 * the main process from main's own channel key (appsClient.sendVoiceKey).
 */
import React from 'react';
import { ParticipantEvent, RoomEvent, Track, type Participant, type RemoteParticipant, type Room } from 'livekit-client';
import { useRoomContext } from '@livekit/components-react';
import { Flag, MicOff, Mic, UserX, VolumeX } from 'lucide-react';
import { ActionRow, CheckRow } from './PopoverMenu';
import { ClSlider } from '../ClSlider';
import { AppAvatar, AppTag } from '../apps/AppIdentity';
import secureLocalStore from '../../utils/secureLocalStore';
import { APPS_WS_EVENT, type AppsWsDetail } from '../../utils/apps/appsEvents';
import * as appsClient from '../../utils/apps/appsClient';
import {
    BOT_APP_ATTR, BOT_VOICE_CAPABLE_ATTR, BOT_VOICE_HANDOFF_ATTR, botUserIdOf, isVoiceBotParticipant,
} from '../../utils/botVoice/botVoiceKeys';
import { BotVoiceHandoff } from '../../utils/botVoice/botVoiceHandoff';
import type { PerIdentityKeyProvider } from '../../utils/botVoice/perIdentityKeyProvider';
import { t } from '../../i18n';
import { portalEventWall } from './portalEventWall';
import './BotVoice.css';

export interface BotVoiceConfig {
    callId: string;
    channelId: string;
    serverId: string;
    /** This member may hand a bot its key (USE_APPLICATIONS in the channel; the server re-checks). */
    canHandoff: boolean;
    /** MANAGE_CALL_MEMBERS: remove a bot from the call. */
    canRemove: boolean;
    /** MODERATE_CALL_MEDIA: turn a bot's voice off / on for this call. */
    canVoice: boolean;
    onReport?: (botUserId: string, name: string) => void;
}

export interface BotEntry {
    identity: string;
    botUserId: string;
    appId: string;
    name: string;
    participant: RemoteParticipant;
}

interface BotVoiceState {
    bots: BotEntry[];
    /** Bots a moderator turned off in this call (so a moderator can turn them back on). */
    voiceOff: { botUserId: string; name: string; appId: string }[];
    muted: ReadonlySet<string>;
    /** A failed moderator action, shown for a few seconds in the strip. */
    error: string | null;
}

const MUTE_KEY_PREFIX = 'cipherline_bot_voice_muted_';

/** A bot's mute-for-me, per bot user id, persisted on this device. */
function readMuted(botUserId: string): boolean {
    try { return secureLocalStore.getItem(`${MUTE_KEY_PREFIX}${botUserId}`) === '1'; } catch { return false; }
}

// eslint-disable-next-line react-refresh/only-export-components -- see BotVoiceStoreContext
export class BotVoiceStore {
    private state: BotVoiceState = { bots: [], voiceOff: [], muted: new Set(), error: null };
    private errorTimer: ReturnType<typeof setTimeout> | null = null;
    private readonly listeners = new Set<() => void>();
    config: BotVoiceConfig | null = null;

    subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
    getSnapshot = () => this.state;
    private set(next: Partial<BotVoiceState>) {
        this.state = { ...this.state, ...next };
        for (const fn of this.listeners) fn();
    }

    setBots(bots: BotEntry[]) {
        const same = bots.length === this.state.bots.length && bots.every((b, i) => {
            const o = this.state.bots[i];
            return o.identity === b.identity && o.name === b.name && o.participant === b.participant;
        });
        if (same) return;
        const muted = new Set(this.state.muted);
        for (const b of bots) if (readMuted(b.botUserId)) muted.add(b.botUserId);
        const voiceOff = this.state.voiceOff.filter(v => !bots.some(b => b.botUserId === v.botUserId));
        this.set({ bots, muted, voiceOff });
    }

    reportError(msg: string) {
        if (this.errorTimer) clearTimeout(this.errorTimer);
        this.set({ error: msg });
        this.errorTimer = setTimeout(() => this.set({ error: null }), 5000);
    }

    isMuted(botUserId: string) { return this.state.muted.has(botUserId); }

    setMuted(botUserId: string, muted: boolean) {
        const next = new Set(this.state.muted);
        if (muted) next.add(botUserId); else next.delete(botUserId);
        try {
            if (muted) secureLocalStore.setItem(`${MUTE_KEY_PREFIX}${botUserId}`, '1');
            else secureLocalStore.removeItem(`${MUTE_KEY_PREFIX}${botUserId}`);
        } catch { /* a UI preference; best-effort */ }
        this.set({ muted: next });
    }

    markVoiceOff(botUserId: string, name: string, appId: string) {
        if (this.state.voiceOff.some(v => v.botUserId === botUserId)) return;
        this.set({ voiceOff: [...this.state.voiceOff, { botUserId, name, appId }] });
    }

    clearVoiceOff(botUserId: string) {
        if (!this.state.voiceOff.some(v => v.botUserId === botUserId)) return;
        this.set({ voiceOff: this.state.voiceOff.filter(v => v.botUserId !== botUserId) });
    }
}

// eslint-disable-next-line react-refresh/only-export-components -- the store, its context and the components that read it are one unit; splitting only affects dev Fast Refresh
export const BotVoiceStoreContext = React.createContext<BotVoiceStore | null>(null);

function useBotVoiceState(store: BotVoiceStore | null): BotVoiceState | null {
    const subscribe = React.useCallback((fn: () => void) => store ? store.subscribe(fn) : () => {}, [store]);
    const get = React.useCallback(() => store ? store.getSnapshot() : null, [store]);
    return React.useSyncExternalStore(subscribe, get, get);
}

function botName(p: RemoteParticipant): string {
    return (p.name && p.name.trim()) || t('Bot');
}

function botsIn(room: Room): BotEntry[] {
    const out: BotEntry[] = [];
    for (const p of room.remoteParticipants.values()) {
        if (!isVoiceBotParticipant(p)) continue;
        out.push({ identity: p.identity, botUserId: botUserIdOf(p.identity)!, appId: p.attributes[BOT_APP_ATTR].toLowerCase(), name: botName(p), participant: p });
    }
    out.sort((a, b) => a.identity.localeCompare(b.identity));
    return out;
}

interface BotVoiceWsData {
    action?: string;
    call_id?: string;
    bot_user_id?: string;
    application_id?: string;
    epoch?: number;
    key_check_b64?: string;
    reason?: string;
}

/** Mounted inside <LiveKitRoom> only when the call runs in per-person key mode. Renders nothing. */
export const BotVoiceBridge = ({ provider, store, config, myUserId, keyEpoch }: {
    provider: PerIdentityKeyProvider;
    store: BotVoiceStore;
    config: BotVoiceConfig;
    myUserId: string;
    keyEpoch: number | undefined;
}) => {
    const room = useRoomContext();
    const configRef = React.useRef(config);
    React.useEffect(() => { configRef.current = config; store.config = config; });

    const handoff = React.useMemo(() => new BotVoiceHandoff({
        myUserId,
        expectedCheck: (bot, epoch) => provider.keyCheckFor(bot, epoch),
        send: async (bot, appId, epoch) => {
            const c = configRef.current;
            const entry = store.getSnapshot().bots.find(b => b.botUserId === bot);
            await appsClient.sendVoiceKey({ callId: c.callId, serverId: c.serverId, channelId: c.channelId, epoch, botUserId: bot, appId, appName: entry?.name });
        },
        onMismatch: (bot, epoch) => console.warn('[bot-voice] a bot acknowledged a key we did not derive', bot, epoch),
    }), [myUserId, provider, store]);
    React.useEffect(() => () => handoff.dispose(), [handoff]);

    React.useEffect(() => { handoff.setEpoch(keyEpoch ?? null); }, [handoff, keyEpoch]);

    // Roster: room key under every person, the bot key under each bot; who may hand off.
    React.useEffect(() => {
        const known = new Map<string, 'person' | 'bot'>();
        const sync = () => {
            const seen = new Set<string>();
            const candidates: string[] = [];
            if (configRef.current.canHandoff) candidates.push(myUserId);
            for (const p of room.remoteParticipants.values()) {
                seen.add(p.identity);
                const kind = isVoiceBotParticipant(p) ? 'bot' : 'person';
                if (known.get(p.identity) !== kind) {
                    known.set(p.identity, kind);
                    if (kind === 'bot') void provider.addBot(p.identity); else void provider.addPerson(p.identity);
                }
                if (kind === 'bot') handoff.botPresent(botUserIdOf(p.identity)!, p.attributes[BOT_APP_ATTR]);
                else if (p.attributes?.[BOT_VOICE_HANDOFF_ATTR] === '1') candidates.push(p.identity);
            }
            for (const [id, kind] of known) {
                if (seen.has(id)) continue;
                known.delete(id);
                void provider.remove(id);
                if (kind === 'bot') handoff.botGone(botUserIdOf(id)!);
            }
            handoff.setCandidates(candidates);
            store.setBots(botsIn(room));
        };
        sync();
        const events = [RoomEvent.ParticipantConnected, RoomEvent.ParticipantDisconnected, RoomEvent.ParticipantAttributesChanged, RoomEvent.ParticipantNameChanged, RoomEvent.Connected, RoomEvent.Reconnected] as const;
        for (const e of events) room.on(e, sync);
        return () => { for (const e of events) room.off(e, sync); };
    }, [room, provider, handoff, store, myUserId]);

    // What I advertise: I can hear bots (cl.bvk), and I may hand a bot its key (cl.bvh).
    React.useEffect(() => {
        const publish = () => {
            const lp = room.localParticipant;
            if (!lp) return;
            lp.setAttributes({ [BOT_VOICE_CAPABLE_ATTR]: '1', [BOT_VOICE_HANDOFF_ATTR]: config.canHandoff ? '1' : '' }).catch(() => { /* retried on the next connect */ });
        };
        if (room.state === 'connected') publish();
        room.on(RoomEvent.Connected, publish);
        room.on(RoomEvent.Reconnected, publish);
        return () => { room.off(RoomEvent.Connected, publish); room.off(RoomEvent.Reconnected, publish); };
    }, [room, config.canHandoff]);

    // The bot's own events, relayed by the API (spec 20.5). Only this call's.
    React.useEffect(() => {
        const onWs = (ev: Event) => {
            const detail = (ev as CustomEvent<AppsWsDetail>).detail;
            if (detail?.event !== 'huddle:bot_voice') return;
            const d = (detail.data ?? {}) as BotVoiceWsData;
            if (d.call_id !== configRef.current.callId || typeof d.bot_user_id !== 'string') return;
            const bot = d.bot_user_id.toLowerCase();
            const appId = typeof d.application_id === 'string' ? d.application_id : null;
            switch (d.action) {
                case 'join':
                    if (appId) handoff.botPresent(bot, appId);
                    store.clearVoiceOff(bot);
                    break;
                case 'leave': {
                    handoff.botGone(bot);
                    if (d.reason === 'voice_off') {
                        const was = store.getSnapshot().bots.find(b => b.botUserId === bot);
                        store.markVoiceOff(bot, was?.name ?? t('Bot'), appId ?? was?.appId ?? bot);
                    }
                    break;
                }
                case 'key_request':
                    if (appId) handoff.keyRequest(bot, appId, typeof d.epoch === 'number' ? d.epoch : null);
                    break;
                case 'key_ack':
                    if (typeof d.epoch === 'number' && typeof d.key_check_b64 === 'string') handoff.keyAck(bot, d.epoch, d.key_check_b64);
                    break;
            }
        };
        window.addEventListener(APPS_WS_EVENT, onWs);
        return () => window.removeEventListener(APPS_WS_EVENT, onWs);
    }, [handoff, store]);

    // Mute for me: stop receiving the bot's audio at all (no download, no decrypt), not just turn it down.
    const state = useBotVoiceState(store);
    React.useEffect(() => {
        if (!state) return;
        const cleanups: (() => void)[] = [];
        for (const b of state.bots) {
            const want = !state.muted.has(b.botUserId);
            const apply = () => {
                const pub = b.participant.getTrackPublication(Track.Source.Microphone);
                if (pub && pub.isDesired !== want) pub.setSubscribed(want);
            };
            apply();
            b.participant.on(ParticipantEvent.TrackPublished, apply);
            cleanups.push(() => b.participant.off(ParticipantEvent.TrackPublished, apply));
        }
        return () => { for (const c of cleanups) c(); };
    }, [state]);

    return null;
};

/** What a participant card needs to show a bot like a member: null for a person. */
export interface BotCard {
    botUserId: string;
    appId: string;
    name: string;
    muted: boolean;
    config: BotVoiceConfig | null;
    setMuted: (m: boolean) => void;
    moderate: (action: 'remove' | 'voice_off') => Promise<void>;
}

export function useBotCard(p: Participant): BotCard | null {
    const store = React.useContext(BotVoiceStoreContext);
    const state = useBotVoiceState(store);
    if (!store || !state || !isVoiceBotParticipant(p as RemoteParticipant)) return null;
    const botUserId = botUserIdOf(p.identity);
    if (!botUserId) return null;
    const name = botName(p as RemoteParticipant);
    const config = store.config;
    return {
        botUserId, name, config,
        appId: (p.attributes[BOT_APP_ATTR] ?? botUserId).toLowerCase(),
        muted: state.muted.has(botUserId),
        setMuted: (m) => store.setMuted(botUserId, m),
        moderate: async (action) => {
            if (!config) return;
            try { await appsClient.moderateVoiceBot(config.callId, botUserId, action); }
            catch { store.reportError(action === 'remove' ? t('Could not remove {name}.', { name }) : t('Could not turn off {name}.', { name })); }
        },
    };
}

/**
 * Right-click menu of a bot's card: a member's menu, minus everything that needs a person (profile, noise suppression,
 * entrance sound, annotation, server mute / deafen), plus the bot rules: never louder than 100 %, Report names the bot,
 * and for moderators Turn voice off / Remove.
 */
export const BotPopoverMenu = ({ bot, volume, onVolumeChange, popoverRef, style, onClose }: {
    bot: BotCard;
    volume: number;
    onVolumeChange: (v: number) => void;
    popoverRef: React.RefObject<HTMLDivElement | null>;
    style: React.CSSProperties;
    onClose: () => void;
}) => {
    const c = bot.config;
    const pct = Math.round(Math.min(volume, 1) * 100);
    return (
        <div className="cl-kit" {...portalEventWall}>
            <div ref={popoverRef} role="menu" aria-orientation="vertical" className="ctxm"
                style={{ ...style, position: 'fixed', width: 200, maxWidth: '90vw', zIndex: 9999 }}
                onContextMenu={e => e.preventDefault()}>
                <div className="ctxm-title" aria-hidden="true">{bot.name}</div>
                <div className="flex flex-col gap-1 px-[11px] mb-2.5">
                    <label className="flex items-center justify-between text-[11px]">
                        <span>{t('Volume')}</span><span className="ctxm-acc">{pct}%</span>
                    </label>
                    <ClSlider min={0} max={100} step={1} value={pct} resetValue={100} disabled={bot.muted}
                        ariaLabel={t('Volume for {name}', { name: bot.name })} formatLabel={v => `${v}%`}
                        onChange={(v) => onVolumeChange(Math.min(1, v / 100))} />
                </div>
                <div className="ctxm-sep" />
                <CheckRow icon={<VolumeX size={15} />} label={t('Mute')} checked={bot.muted} onChange={bot.setMuted} />
                {(c?.canVoice || c?.canRemove) && <div className="ctxm-sep" />}
                {c?.canVoice && (
                    <CheckRow mod icon={<MicOff size={15} />} label={t('Turn voice off')} checked={false}
                        onChange={() => { void bot.moderate('voice_off'); onClose(); }} />
                )}
                {c?.canRemove && (
                    <ActionRow danger icon={<UserX size={15} />} label={t('Remove from call')}
                        onClick={() => { void bot.moderate('remove'); onClose(); }} />
                )}
                {c?.onReport && (
                    <>
                        <div className="ctxm-sep" />
                        <ActionRow danger icon={<Flag size={15} />} label={t('Report bot')}
                            onClick={() => { window.dispatchEvent(new Event('close-all-popovers')); c.onReport?.(bot.botUserId, bot.name); }} />
                    </>
                )}
            </div>
        </div>
    );
};

/** Bots a moderator turned off (so they can be turned back on) and a failed action's message. Nothing in an ordinary call:
 *  bots that are in the call are cards in the member list, like members. */
export const BotVoiceStrip = (_props: { isLocalDeafened?: boolean }) => {
    const store = React.useContext(BotVoiceStoreContext);
    const state = useBotVoiceState(store);
    if (!store || !state) return null;
    const config = store.config;
    const off = config?.canVoice ? state.voiceOff : [];
    if (off.length === 0 && !state.error) return null;

    const turnOn = async (botUserId: string, name: string) => {
        if (!config) return;
        try { await appsClient.moderateVoiceBot(config.callId, botUserId, 'voice_on'); store.clearVoiceOff(botUserId); }
        catch { store.reportError(t('Could not turn on {name}.', { name })); }
    };

    return (
        <div className="bot-voice-strip" role="group" aria-label={t('Bots in this call')}>
            {off.map(v => (
                <div key={v.botUserId} className="bot-voice-row bot-voice-row--off">
                    <span className="bot-voice-avatar"><AppAvatar id={v.appId} name={v.name} size={24} /></span>
                    <span className="bot-voice-name" title={v.name}>{t('{name} is turned off', { name: v.name })}</span>
                    <AppTag kind="app" />
                    <button type="button" className="bot-voice-btn" onClick={() => void turnOn(v.botUserId, v.name)}
                        title={t('Turn {name} back on', { name: v.name })} aria-label={t('Turn {name} back on', { name: v.name })}>
                        <Mic size={15} />
                    </button>
                </div>
            ))}
            {state.error && <div className="bot-voice-error" role="alert">{state.error}</div>}
        </div>
    );
};
