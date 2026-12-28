/* eslint-disable -- harness, not shipped */
/** The call: who is in it and what their cameras show, drawn here (nobody real, nothing downloaded). */
import { Track } from 'livekit-client';

const CAM = Track.Source.Camera, SS = Track.Source.ScreenShare, MIC = Track.Source.Microphone;
interface Look { wall: string; lamp: string; skin: string; hair: string; top: string; style: number; prop: 'plant' | 'shelf' | 'window' | 'lamp' | 'poster'; phones?: string; glasses?: boolean; beard?: boolean }
const LOOKS: Record<string, Look> = {
    me: { wall: '#2b3a55', lamp: '#ffcf8a', skin: '#eebf9a', hair: '#3b2519', top: '#28527a', style: 0, prop: 'shelf', phones: '#e8edf5' },
    elena: { wall: '#4b3550', lamp: '#ffb3a1', skin: '#d99c70', hair: '#241513', top: '#c9574f', style: 1, prop: 'plant' },
    kenji: { wall: '#24474a', lamp: '#9ff0dc', skin: '#f0cba6', hair: '#17181f', top: '#e2ddcf', style: 2, prop: 'window', glasses: true },
    mira: { wall: '#59442c', lamp: '#ffd98f', skin: '#8f5a3a', hair: '#1d1310', top: '#3f8f73', style: 3, prop: 'lamp', phones: '#ff8a5c' },
    priya: { wall: '#35406b', lamp: '#b7c6ff', skin: '#b9794c', hair: '#120d10', top: '#e0a93c', style: 1, prop: 'poster' },
    tomas: { wall: '#3a4a33', lamp: '#e6f0a8', skin: '#f3cfb0', hair: '#b0692f', top: '#4a4e69', style: 0, prop: 'shelf', beard: true },
};

/** Somebody at a desk, waist up, 16:9. */
function draw(g: CanvasRenderingContext2D, w: number, h: number, k: Look, n: number, phase: number) {
    const t = n / 26 + phase;
    const grad = g.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, k.wall); grad.addColorStop(1, '#141822');
    g.fillStyle = grad; g.fillRect(0, 0, w, h);
    const glow = g.createRadialGradient(w * .84, h * .2, 4, w * .84, h * .2, h * .9);
    glow.addColorStop(0, k.lamp + '66'); glow.addColorStop(1, k.lamp + '00');
    g.fillStyle = glow; g.fillRect(0, 0, w, h);
    const box = (x: number, y: number, bw: number, bh: number, c: string, r = 4) => { g.fillStyle = c; g.beginPath(); g.roundRect(x * w, y * h, bw * w, bh * h, r); g.fill(); };
    if (k.prop === 'shelf') {
        for (const y of [.3, .58]) { box(.04, y, .24, .022, '#00000059'); for (let i = 0; i < 8; i++) box(.05 + i * .026, y - .14 - (i * 7 % 4) * .012, .02, .14 + (i * 7 % 4) * .012, ['#d98e5f', '#7fa6c9', '#e6d9b8', '#8f6fb0', '#6fae93'][i % 5], 2); }
    } else if (k.prop === 'window') {
        box(.05, .1, .24, .5, '#0b1524', 6); box(.062, .12, .1, .46, '#1f3f63', 3); box(.178, .12, .1, .46, '#1f3f63', 3);
        g.fillStyle = '#f6edc8'; g.beginPath(); g.arc(w * .24, h * .22, h * .035, 0, 7); g.fill();
        for (let i = 0; i < 9; i++) box(.07 + (i * 37 % 19) / 100, .38 + (i * 13 % 16) / 100, .008, .014, '#ffd98faa', 1);
    } else if (k.prop === 'poster') {
        box(.05, .1, .19, .5, '#f1e7d2', 4); g.fillStyle = '#d9664a'; g.beginPath(); g.arc(w * .145, h * .28, h * .085, 0, 7); g.fill(); box(.07, .44, .15, .02, '#2c3454', 2); box(.07, .49, .1, .02, '#2c345488', 2);
    } else {
        box(.08, .52, .09, .16, '#b76a45', 5);
        g.strokeStyle = '#5fae7e'; g.lineWidth = h * .022; g.lineCap = 'round';
        for (const [dx, dy] of [[-.06, -.24], [-.025, -.34], [.02, -.32], [.06, -.2], [.0, -.2]]) { g.beginPath(); g.moveTo(w * .125, h * .53); g.quadraticCurveTo(w * (.125 + dx * .4), h * (.53 + dy * .8), w * (.125 + dx), h * (.53 + dy)); g.stroke(); }
    }
    if (k.prop === 'lamp' || k.prop === 'plant') { box(.86, .26, .012, .5, '#0006', 2); g.fillStyle = k.lamp; g.beginPath(); g.moveTo(w * .82, h * .3); g.lineTo(w * .845, h * .12); g.lineTo(w * .887, h * .12); g.lineTo(w * .912, h * .3); g.fill(); }
    const x = w * (.52 + Math.sin(t * .7) * .008), y = h * (.44 + Math.sin(t) * .006), R = h * .185;
    const el = (cx: number, cy: number, rx: number, ry: number, c: string) => { g.fillStyle = c; g.beginPath(); g.ellipse(cx, cy, rx, ry, 0, 0, 7); g.fill(); };
    if (k.style === 1) { g.fillStyle = k.hair; g.beginPath(); g.roundRect(x - R * 1.2, y - R * .9, R * 2.4, R * 2.9, R * .9); g.fill(); }
    if (k.style === 3) el(x, y - R * 1.42, R * .62, R * .55, k.hair);
    // shoulders, neck, head
    g.fillStyle = k.top; g.beginPath(); g.moveTo(x - R * 2.35, h); g.quadraticCurveTo(x - R * 2.2, y + R * 1.62, x - R * .7, y + R * 1.42); g.lineTo(x + R * .7, y + R * 1.42); g.quadraticCurveTo(x + R * 2.2, y + R * 1.62, x + R * 2.35, h); g.fill();
    g.fillStyle = '#0002'; g.fillRect(x - R * .34, y + R * .7, R * .68, R * .8); g.fillStyle = k.skin; g.beginPath(); g.roundRect(x - R * .34, y + R * .6, R * .68, R * 1.02, R * .3); g.fill();
    el(x - R * .93, y + R * .08, R * .16, R * .24, k.skin); el(x + R * .93, y + R * .08, R * .16, R * .24, k.skin);
    el(x, y, R * .92, R * 1.1, k.skin);
    if (k.beard) { g.fillStyle = k.hair; g.beginPath(); g.moveTo(x - R * .9, y + R * .1); g.quadraticCurveTo(x - R * .85, y + R * 1.25, x, y + R * 1.25); g.quadraticCurveTo(x + R * .85, y + R * 1.25, x + R * .9, y + R * .1); g.quadraticCurveTo(x + R * .5, y + R * .55, x, y + R * .42); g.quadraticCurveTo(x - R * .5, y + R * .55, x - R * .9, y + R * .1); g.fill(); }
    // hair
    g.fillStyle = k.hair; g.beginPath();
    if (k.style === 0) { g.moveTo(x - R * .98, y - R * .1); g.quadraticCurveTo(x - R * 1.15, y - R * 1.35, x, y - R * 1.36); g.quadraticCurveTo(x + R * 1.18, y - R * 1.3, x + R * .98, y - R * .1); g.quadraticCurveTo(x + R * .7, y - R * .72, x + R * .1, y - R * .62); g.quadraticCurveTo(x - R * .6, y - R * .6, x - R * .98, y - R * .1); }
    else if (k.style === 1) { g.moveTo(x - R * 1.02, y + R * .3); g.quadraticCurveTo(x - R * 1.15, y - R * 1.3, x, y - R * 1.3); g.quadraticCurveTo(x + R * 1.15, y - R * 1.3, x + R * 1.02, y + R * .3); g.quadraticCurveTo(x + R * .8, y - R * .5, x + R * .1, y - R * .82); g.quadraticCurveTo(x - R * .75, y - R * .5, x - R * 1.02, y + R * .3); }
    else if (k.style === 2) { g.moveTo(x - R * .97, y - R * .05); g.lineTo(x - R * 1.02, y - R * .8); g.quadraticCurveTo(x - R * .6, y - R * 1.5, x + R * .3, y - R * 1.36); g.quadraticCurveTo(x + R * 1.1, y - R * 1.2, x + R * .97, y - R * .05); g.lineTo(x + R * .78, y - R * .55); g.lineTo(x + R * .3, y - R * .48); g.lineTo(x - R * .1, y - R * .66); g.lineTo(x - R * .5, y - R * .46); g.lineTo(x - R * .8, y - R * .5); }
    else { g.moveTo(x - R * .97, y); g.quadraticCurveTo(x - R * 1.05, y - R * 1.28, x, y - R * 1.28); g.quadraticCurveTo(x + R * 1.05, y - R * 1.28, x + R * .97, y); g.quadraticCurveTo(x + R * .75, y - R * .78, x, y - R * .8); g.quadraticCurveTo(x - R * .75, y - R * .78, x - R * .97, y); }
    g.fill();
    // face
    const blink = n % 95 < 3;
    for (const s of [-1, 1]) {
        if (blink) { g.strokeStyle = '#2a1a14'; g.lineWidth = R * .05; g.beginPath(); g.moveTo(x + s * R * .36 - R * .1, y + R * .04); g.lineTo(x + s * R * .36 + R * .1, y + R * .04); g.stroke(); }
        else { el(x + s * R * .36, y + R * .03, R * .085, R * .11, '#231612'); el(x + s * R * .36 + R * .03, y, R * .028, R * .032, '#fff'); }
        g.strokeStyle = k.hair; g.lineWidth = R * .075; g.lineCap = 'round'; g.beginPath(); g.moveTo(x + s * R * .52, y - R * .22); g.quadraticCurveTo(x + s * R * .36, y - R * .31, x + s * R * .2, y - R * .24); g.stroke();
        if (k.glasses) { g.strokeStyle = '#1a1d26'; g.lineWidth = R * .055; g.beginPath(); g.roundRect(x + s * R * .37 - R * .26, y - R * .17, R * .52, R * .42, R * .16); g.stroke(); }
    }
    if (k.glasses) { g.beginPath(); g.moveTo(x - R * .11, y); g.lineTo(x + R * .11, y); g.stroke(); }
    g.strokeStyle = '#0003'; g.lineWidth = R * .05; g.beginPath(); g.moveTo(x, y + R * .12); g.quadraticCurveTo(x + R * .1, y + R * .3, x - R * .02, y + R * .33); g.stroke();
    g.strokeStyle = '#8c3f35'; g.lineWidth = R * .07; g.beginPath(); g.moveTo(x - R * .26, y + R * .56); g.quadraticCurveTo(x, y + R * (.72 + Math.sin(t * 3) * .03), x + R * .26, y + R * .56); g.stroke();
    if (k.phones) {
        g.strokeStyle = k.phones; g.lineWidth = R * .13; g.beginPath(); g.arc(x, y - R * .12, R * 1.16, Math.PI * 1.03, Math.PI * 1.97); g.stroke();
        for (const s of [-1, 1]) { g.fillStyle = k.phones; g.beginPath(); g.roundRect(x + s * R * 1.08 - R * .17, y - R * .18, R * .34, R * .6, R * .15); g.fill(); }
    }
    // the desk
    g.fillStyle = '#1a1310'; g.fillRect(0, h * .93, w, h * .07); g.fillStyle = '#ffffff10'; g.fillRect(0, h * .93, w, 2);
}

class Person {
    attributes: Record<string, string> = {}; metadata = ''; isLocal = false; isSpeaking = false; audioLevel = 0;
    isScreenShareEnabled = false; isCameraEnabled = false; isMicrophoneEnabled = true; sid: string; permissions = { canPublish: true, canPublishData: true, canSubscribe: true };
    connectionQuality = 'excellent'; joinedAt = new Date(Date.now() - 600_000); audioTrackPublications = new Map();
    trackPublications = new Map<string, any>(); handlers = new Map<string, Set<(...a: unknown[]) => void>>();
    constructor(public identity: string, public name: string, private n: number) { this.sid = `PA_${identity}`; }
    on(e: string, f: any) { (this.handlers.get(e) ?? this.handlers.set(e, new Set()).get(e)!).add(f); return this; }
    off(e: string, f: any) { this.handlers.get(e)?.delete(f); return this; }
    getTrackPublication(s: string) { return this.trackPublications.get(s); }
    get videoTrackPublications() { return new Map([...this.trackPublications].filter(([s]) => s === CAM || s === SS)); }
    getTrackPublications() { return [...this.trackPublications.values()]; }
    async setMetadata(m: string) { this.metadata = m; } async setMicrophoneEnabled(on: boolean) { this.isMicrophoneEnabled = on; refresh(); } async setCameraEnabled() {} async setScreenShareEnabled() {}
    async publishTrack() {} async unpublishTrack() {} async publishData() {} setVolume() {} getVolume() { return 1; } async setAttributes() {}
    mic(on: boolean) { this.isMicrophoneEnabled = on; this.trackPublications.set(MIC, { source: MIC, kind: 'audio', trackSid: `m-${this.identity}`, isMuted: !on, isSubscribed: true, isEnabled: true, track: null, setSubscribed() {}, on() { return this; }, off() { return this; } }); return this; }
    cam(screen = false) {
        const c = document.createElement('canvas'); c.width = 960; c.height = 540;
        const g = c.getContext('2d')!; let n = 0; const paint = () => draw(g, 960, 540, LOOKS[this.identity] ?? Object.values(LOOKS)[this.n % 6], n++, this.n * 1.7);
        paint(); setInterval(paint, 66);
        const stream = c.captureStream(15);
        const track = {
            kind: 'video', source: screen ? SS : CAM, sid: `v-${this.identity}`, streamState: 'active', isMuted: false,
            attach: (el?: HTMLVideoElement) => { const v = el ?? document.createElement('video'); (window as any).__attached = ((window as any).__attached ?? 0) + 1; v.srcObject = stream; v.muted = true; void v.play().catch(() => {}); return v; },
            detach: (el?: HTMLVideoElement) => { if (el) el.srcObject = null; return el ?? []; },
            mediaStreamTrack: stream.getVideoTracks()[0], mediaStream: stream, on() { return this; }, off() { return this; }, attachedElements: [],
        };
        if (screen) { this.isScreenShareEnabled = true; this.trackPublications.set(SS, { source: SS, kind: 'video', track, videoTrack: track, isSubscribed: true, isMuted: false, isEnabled: true, isDesired: true, trackSid: `s-${this.identity}`, dimensions: { width: 960, height: 540 }, setSubscribed() {}, setVideoDimensions() {}, setVideoQuality() {}, setEnabled() {}, on() { return this; }, off() { return this; } }); return this; }
        this.isCameraEnabled = true;
        this.trackPublications.set(CAM, { source: CAM, kind: 'video', track, videoTrack: track, isSubscribed: true, isMuted: false, isEnabled: true, isDesired: true, trackSid: `v-${this.identity}`, dimensions: { width: 960, height: 540 }, setSubscribed() {}, setVideoDimensions() {}, setVideoQuality() {}, setEnabled() {}, on() { return this; }, off() { return this; } });
        return this;
    }
}
const listeners = new Set<() => void>();
export const refresh = () => listeners.forEach(f => f());

/** `ids`: who is in the call (the first is this member). `cams`: the ones with a camera on. */
export function startCall(ids: string[], names: Record<string, string>, cams: string[], muted: string[], speaking: string[], screens: string[] = []) {
    const people = ids.map((id, i) => { const p = new Person(id, names[id], i); p.isLocal = i === 0; p.mic(!muted.includes(id)); if (cams.includes(id)) p.cam(); if (screens.includes(id)) p.cam(true); p.metadata = JSON.stringify({ username: names[id] }); p.isSpeaking = speaking.includes(id); return p; });
    const room = {
        name: 'hangout', state: 'connected', localParticipant: people[0], remoteParticipants: new Map(people.slice(1).map(p => [p.identity, p])), numParticipants: people.length, activeSpeakers: [], options: {}, isE2EEEnabled: true,
        on() { return room; }, off() { return room; }, once() { return room; }, async switchActiveDevice() { return true; }, getActiveDevice() { return 'default'; }, engine: { on() {}, off() {}, pcManager: { subscriber: { getStats: async () => new Map([['p', { type: 'candidate-pair', nominated: true, currentRoundTripTime: .024 }]]) } } }, async disconnect() {},
    } as any;
    (window as any).__call = { participants: people, local: people[0], room, speaking: new Set(speaking), subscribe(f: () => void) { listeners.add(f); return () => { listeners.delete(f); }; } };
}

/** The same face as on camera, for the profile picture; null for people who are never on camera. */
const faces = new Map<string, string>();
export function faceUrl(id: string): string | null {
    const k = LOOKS[id];
    if (!k) return null;
    if (!faces.has(id)) {
        const big = document.createElement('canvas'); big.width = 960; big.height = 540; draw(big.getContext('2d')!, 960, 540, k, 0, 0);
        const c = document.createElement('canvas'); c.width = c.height = 160;
        c.getContext('2d')!.drawImage(big, 960 * .52 - 170, 540 * .44 - 175, 340, 340, 0, 0, 160, 160);
        faces.set(id, c.toDataURL('image/png'));
    }
    return faces.get(id)!;
}
