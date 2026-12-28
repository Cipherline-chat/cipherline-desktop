/* eslint-disable -- harness, not shipped */
// The call pop-out against a real LiveKit room with the app's end-to-end encryption (driven by call-popout-electron.ts).
// REAL here: the room, keys, E2EE worker, CallProvider, FullscreenOverlay, VideoTile, ParticipantCard, ControlBar, the
// pop-out, every stylesheet. Stood in for: auth, subscription, avatars, storage, the few lines of SidebarConference that
// keep the hide/watch state, and cameras (canvases, published by ANOTHER process: ?role=peers).
import React from 'react';
import ReactDOM from 'react-dom';
import { createRoot } from 'react-dom/client';
import { Room, RoomEvent, Track, VideoPreset, type RoomOptions } from 'livekit-client';
import { RoomContext } from '@livekit/components-react';
import e2eeWorkerUrl from '../src/workers/e2eeWorker?worker&url';
import { stableE2EEOptions } from '../src/utils/e2eeRoomOptions';
import { installE2EEKey, activateRoomE2EE } from '../src/utils/e2eeActivation';
import { RotatingKeyProvider } from '../src/utils/e2eeKeyRing';
import { installE2EESenderCodecPin, e2eeWorkerOf } from '../src/utils/e2eeSenderCodec';
import { buildScreenSharePublishOptions } from '../src/utils/screenShare';
import '../src/utils/clPhysics';
import '../src/index.css';
import '../src/styles/brand-fonts.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/theme-light-kit.css';
import '../src/styles/layout-drift.css';
import '../src/styles/theme-light.css';
import '../src/styles/theme-midnight.css';
import '../src/styles/theme-contrast.css';
import { applyTheme } from '../src/theme/engine';
import { THEMES } from '../src/theme/themes';
import { CallProvider, useCallContext } from '../src/contexts/CallContext';
import { FullscreenOverlay } from '../src/components/call/FullscreenOverlay';
import { ControlBar } from '../src/components/call/ControlBar';
import { CallPopoutLife } from '../src/components/call/popout/CallPopoutLife';
import { ToastProvider } from '../src/contexts/ToastContext';
import { CallPopout, CallPopoutNote } from '../src/components/call/popout/CallPopout';
import { TalkingVideo } from '../src/components/call/pip/TalkingVideo';
import { hideTalkingVideo } from '../src/components/call/pip/hiddenFloat';
import { useSpeakerPromotion } from '../src/hooks/useSpeakerPromotion';
import { useCallParticipants } from '../src/hooks/useCallParticipants';
import { ROSTER_ONLY } from '../src/utils/callRosterEvents';
import { miniappsStore } from '../src/miniapps/store';
import { FullApp } from './call-popout-fullapp';
import { FLOATING } from '../src/miniapps/mini/around';
import { cutAround } from '../src/miniapps/web/placement';
import { callPopout, useCallPopout } from '../src/components/call/popout/popoutController';

const q = new URLSearchParams(location.search);
const url = q.get('lk')!;
const key = q.get('key')!;
const W = window as any;

async function join(token: string): Promise<Room> {
    const keys = new RotatingKeyProvider();
    const worker = new Worker(e2eeWorkerUrl, { type: 'module' });
    const room = new Room({
        adaptiveStream: false, dynacast: true,
        publishDefaults: { simulcast: true, videoSimulcastLayers: [new VideoPreset(320, 180, 200_000, 30), new VideoPreset(640, 360, 600_000, 30)], red: false, dtx: false },
        encryption: stableE2EEOptions(keys, worker),
    } as RoomOptions);
    room.on(RoomEvent.EncryptionError, (e) => { (W.errors ??= []).push(String(e)); });
    const ready = installE2EEKey(keys, key);
    activateRoomE2EE(room as never, keys as never, { onFailure: (f) => { (W.errors ??= []).push(`e2ee ${f.kind}`); }, onActive: () => { W.e2ee = true; } }, { keyReady: ready });
    installE2EESenderCodecPin(room as never, e2eeWorkerOf(room as never), () => undefined);
    await room.connect(url, token, { autoSubscribe: true });
    return room;
}

/** A moving picture with a face-like shape, a clock and a name, so a still frame and a wrong person are both visible. */
function picture(w: number, h: number, fps: number, name: string, hue: number, kind: 'cam' | 'share') {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d')!; let n = 0;
    setInterval(() => {
        n++;
        const bg = g.createLinearGradient(0, 0, w, h); bg.addColorStop(0, `hsl(${hue} 45% 34%)`); bg.addColorStop(1, `hsl(${hue + 40} 50% 14%)`);
        g.fillStyle = bg; g.fillRect(0, 0, w, h);
        if (kind === 'cam') {
            const x = w / 2 + Math.sin(n / 20) * w * .04;
            g.fillStyle = `hsl(${(hue + 180) % 360} 35% 70%)`;
            g.beginPath(); g.arc(x, h * .42, h * .17, 0, 7); g.fill(); g.beginPath(); g.ellipse(x, h * .98, h * .34, h * .34, 0, 0, 7); g.fill();
        } else for (let i = 0; i < 16; i++) { g.fillStyle = i % 3 ? 'rgba(255,255,255,.22)' : `hsl(${hue + 60} 80% 62%)`; g.fillRect(w * .05, h * (.12 + i * .05), w * (.2 + ((i * 41) % 47) / 100), h * .02); }
        g.fillStyle = 'rgba(255,255,255,.85)'; g.font = `600 ${Math.round(h * .04)}px sans-serif`; g.fillText(`${name} ${String(n).padStart(5, '0')}`, w * .04, h * .08);
        g.fillStyle = '#fff'; g.fillRect((n * 7) % w, h - 8, w * .06, 8);
    }, 1000 / fps);
    return c.captureStream(fps).getVideoTracks()[0];
}

async function peers() {
    const list = JSON.parse(q.get('tokens')!) as Record<string, string>;
    const rooms: Record<string, Room> = {}; let i = 0;
    for (const [id, token] of Object.entries(list)) {
        const r = rooms[id] = await join(token); const hue = 40 + i++ * 95;
        W[`cam_${id}`] = async (on: boolean) => {
            const p = r.localParticipant.getTrackPublication(Track.Source.Camera);
            if (!on) { if (p?.track) await r.localParticipant.unpublishTrack(p.track as any); return; }
            if (p?.track) return;
            await r.localParticipant.publishTrack(picture(1280, 720, 30, id, hue, 'cam'), { source: Track.Source.Camera, videoCodec: 'vp8', simulcast: true });
        };
        // A real voice (a hum), so the server decides who is talking.
        let hum: GainNode | null = null;
        W[`voice_${id}`] = async (on: boolean) => {
            if (!hum) {
                const ac = new AudioContext(), o = ac.createOscillator(), out = ac.createMediaStreamDestination(); hum = ac.createGain(); hum.gain.value = 0;
                o.type = 'sawtooth'; o.frequency.value = 130 + hue; o.connect(hum).connect(out); o.start(); await ac.resume();
                await r.localParticipant.publishTrack(out.stream.getAudioTracks()[0], { source: Track.Source.Microphone, dtx: false, red: false });
            }
            hum.gain.value = on ? .6 : 0;
        };
        W[`share_${id}`] = (on: boolean) => on
            ? r.localParticipant.publishTrack(picture(1920, 1080, 30, `${id}'s screen`, hue, 'share'), { ...buildScreenSharePublishOptions('1080p', 30, 'vp8', { lowerLayer: true }), source: Track.Source.ScreenShare, name: 'screen' } as never)
            : (() => { const p = r.localParticipant.getTrackPublication(Track.Source.ScreenShare); return p?.track ? r.localParticipant.unpublishTrack(p.track as any) : undefined; })();
    }
    // What each sender really sends: a machine under load drops the large picture by itself (`limited`: cpu or bandwidth).
    W.sent = async () => {
        const out: Record<string, string[]> = {};
        for (const [id, r] of Object.entries(rooms)) {
            const s = await (r.localParticipant.getTrackPublication(Track.Source.Camera)?.track as any)?.sender?.getStats(); out[id] = [];
            s?.forEach((l: any) => { if (l.type === 'outbound-rtp') out[id].push(`${l.rid ?? '-'} ${l.active ? 'on' : 'off'} ${l.frameWidth ?? 0}w ${Math.round(l.framesPerSecond ?? 0)}fps limited:${l.qualityLimitationReason}`); });
        }
        return out;
    };
    W.ready = true;
}

const EMPTY = new Set<string>();
const NOOP = () => {};

function Surface({ room }: { room: Room }) {
    const ctx = useCallContext();
    const pop = useCallPopout();
    const [hidden, setHidden] = React.useState<Set<string>>(new Set());
    const [watched, setWatched] = React.useState<Set<string>>(new Set());
    const [log, setLog] = React.useState<string[]>([]);
    const say = (s: string) => () => { setLog((l) => [...l, s]); (W.pressed ??= []).push(s); };
    const toggle = (id: string, on: boolean, set: typeof setHidden) => set((p) => { const n = new Set(p); if (on) n.add(id); else n.delete(id); return n; });
    const overlay = {
        token: 't', isLocalDeafened: false, localMutedParticipantIds: EMPTY, onToggleLocalMute: NOOP, isGroup: true,
        hiddenVideoIds: hidden, hiddenScreenShareIds: EMPTY, onHideVideoChange: (id: string, on: boolean) => toggle(id, on, setHidden), onHideScreenShareChange: NOOP,
        subscribedScreenshares: watched, onSubscribeScreenshare: (id: string) => toggle(id, true, setWatched), onStopWatchingScreenshare: (id: string) => toggle(id, false, setWatched),
    };
    const bar = (where: string) => React.createElement(ControlBar as unknown as React.FC<any>, {
        localParticipant: room.localParticipant, isLocalDeafened: false,
        onToggleMic: say(`${where}:mic`), onToggleDeafen: say(`${where}:deafen`), onToggleCamera: say(`${where}:camera`), onToggleScreenshare: say(`${where}:share`),
        onOpenScreenSharePicker: say(`${where}:picker`), onAdjustScreenShareQuality: NOOP, onToggleScreenShareAudio: NOOP,
        currentShareResolution: '1080p', currentShareFrameRate: 30, currentShareAudio: false, onLeave: say(`${where}:leave`), showFullscreenButton: true,
        pingStats: { pingMs: 24, packetLossPercent: 0, serverUrl: 'wss://rtc.cipherline.chat' }, localPreviewHidden: false, onToggleLocalPreview: NOOP,
    });
    const people = useCallParticipants(ROSTER_ONLY);
    const { promotedIds, speakOrder } = useSpeakerPromotion(people);
    const [player, setPlayer] = React.useState(false);
    W.H = {
        app: (on: boolean) => miniappsStore.setFullscreen(on ? 'x' : null), player: setPlayer, unhide: () => hideTalkingVideo(null),
        talk: (ids: string[]) => { for (const p of room.remoteParticipants.values()) (p as any).isSpeaking = ids.includes(p.identity); },
        /** The real rule for a website's native view: it ends beside every floating window. */
        cut: (r: any) => { for (const w of document.querySelectorAll(FLOATING)) r = cutAround(r, w.getBoundingClientRect()); return r; },
        float: () => { const e = document.querySelector('.cl-talk'); if (!e) return null; const b = e.getBoundingClientRect(); const v = e.querySelector('video'); return { label: e.getAttribute('aria-label'), box: [b.left, b.top, b.width, b.height].map(Math.round), frames: v?.getVideoPlaybackQuality().totalVideoFrames ?? null, w: v?.videoWidth ?? null }; },
        full: (on: boolean) => ctx.setIsFullscreen(on), focus: (id: string | null, s: string = Track.Source.Camera) => ctx.setFocusedStream(id ? { identity: id, source: s } as never : null),
        watch: (id: string) => toggle(id, true, setWatched), pop: () => callPopout().popOut(), snap: () => ({ ...callPopout().get(), view: !!callPopout().get().view }), send: (e: any) => callPopout().send(e),
        theme: (t: string) => applyTheme((THEMES as any)[t]), mainFocus: () => ctx.focusedStream, room,
    };
    const controls = document.getElementById('call-fullscreen-controls-root');
    return (
        <>
            <div className="p-4 text-cl-text" style={{ minHeight: '100vh', background: 'var(--cl-abyss)' }}>
                <p id="chat">The app: chat, channels, members. {log.join(' ')}</p>
                <input id="composer" placeholder="Message" className="bg-cl-deep p-2" />
                <div style={{ width: 420, marginTop: 16 }}>{pop.out ? <CallPopoutNote /> : <p id="here">The call is in the app</p>}{bar('app')}</div>
            </div>
            <FullscreenOverlay {...(overlay as any)} />
            {ctx.isFullscreen && controls && ReactDOM.createPortal(bar('full'), controls)}
            <FullApp player={player} />
            <TalkingVideo callId="call-1" overlay={overlay as any} promotedIds={promotedIds} speakOrder={speakOrder} onShown={(id) => { W.told = id; }} />
            <CallPopoutLife callId="call-1" />
            <CallPopout title="Friday crew 🎧" overlay={overlay as any} controls={bar('pop')} />
        </>
    );
}

async function me() {
    applyTheme((THEMES as any)[q.get('theme') ?? 'dark'] ?? Object.values(THEMES)[0]);
    const room = await join(q.get('token')!);
    W.room = room;
    createRoot(document.getElementById('root')!).render(<ToastProvider><RoomContext.Provider value={room as any}><CallProvider><Surface room={room} /></CallProvider></RoomContext.Provider></ToastProvider>);
    W.ready = true;
}

/** Frames shown by every <video> of a page, and the picture's size: read by the driver from outside. */
W.videoStats = (doc: Document) => Array.from(doc.querySelectorAll('video')).map((v) => ({ w: v.videoWidth, h: v.videoHeight, box: Math.round(v.getBoundingClientRect().width), frames: v.getVideoPlaybackQuality().totalVideoFrames, paused: v.paused }));
W.decode = async () => {
    const out: any[] = [];
    for (const p of (W.room as Room).remoteParticipants.values()) for (const pub of p.trackPublications.values()) {
        if (pub.kind !== Track.Kind.Video || !pub.track) continue;
        const row: any = { who: p.identity, source: pub.source, gcm: (pub as any).trackInfo?.encryption === 1, enabled: pub.isEnabled };
        (await (pub.track as any).getRTCStatsReport())?.forEach((s: any) => { if (s.type === 'inbound-rtp') { row.frames = s.framesDecoded; row.w = s.frameWidth; row.bytes = s.bytesReceived; } });
        out.push(row);
    }
    return out;
};
void (q.get('role') === 'peers' ? peers() : me()).catch((e) => { W.failed = String(e?.stack ?? e); });
