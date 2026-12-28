/* eslint-disable @typescript-eslint/no-explicit-any -- test page: window globals driven by run.mjs */
import { Room, RoomEvent, Track, LocalAudioTrack, ExternalE2EEKeyProvider } from 'livekit-client';
import { MiniappSoundPublisher } from '../publisher';
import { MiniappSoundReceiver } from '../receive';
import { appsInCall, encodeCallApps, setAppMuted, setAppVolume } from '../callApps';
import { encodeForShelf } from '../../encode';
const w = window as any;
const ctx = new AudioContext();
function meter(track: MediaStreamTrack) {
  const src = ctx.createMediaStreamSource(new MediaStream([track])); const an = ctx.createAnalyser(); an.fftSize = 2048; src.connect(an);
  const buf = new Float32Array(an.fftSize);
  return () => { an.getFloatTimeDomainData(buf); let s = 0; for (const x of buf) s += x * x; return Math.sqrt(s / buf.length); };
}
w.join = async (url: string, token: string, role: string, e2ee = false) => {
  // e2ee: the same shape as a real call (CallPane): `encryption` with a key provider + the E2EE worker, turned on before connect.
  const keyProvider = e2ee ? new ExternalE2EEKeyProvider() : null;
  const room = keyProvider ? new Room({ encryption: { keyProvider, worker: new Worker('/e2ee.worker.mjs', { type: 'module' }) } }) : new Room(); w.room = room; w.meters = {};
  if (keyProvider) { await keyProvider.setKey('soundboard-test-room-key'); await room.setE2EEEnabled(true); }
  if (role !== 'speaker') room.on(RoomEvent.TrackSubscribed, (track, pub) => { if (pub.source === Track.Source.Microphone) document.body.append(track.attach()); });
  await room.connect(url, token); await ctx.resume();
  if (role === 'speaker') {
    const osc = ctx.createOscillator(); osc.frequency.value = 300; const dst = ctx.createMediaStreamDestination(); osc.connect(dst); osc.start(); const mic = new LocalAudioTrack(dst.stream.getAudioTracks()[0]); await room.localParticipant.publishTrack(mic, { source: Track.Source.Microphone });
    w.pub = new MiniappSoundPublisher(room);
    // a 3 s tone encoded with the real shelf encoder
    const sr = 48000, n = sr * 3, b = new ArrayBuffer(44 + n * 2), v = new DataView(b), wr = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    wr(0,'RIFF'); v.setUint32(4,36+n*2,true); wr(8,'WAVEfmt '); v.setUint32(16,16,true); v.setUint16(20,1,true); v.setUint16(22,1,true); v.setUint32(24,sr,true); v.setUint32(28,sr*2,true); v.setUint16(32,2,true); v.setUint16(34,16,true); wr(36,'data'); v.setUint32(40,n*2,true);
    for (let i = 0; i < n; i++) v.setInt16(44+i*2, Math.round(Math.sin(2*Math.PI*660*i/sr)*0.5*32767), true);
    const out = await encodeForShelf(b, { accept: ['audio'], maxBytes: 1048576, maxAudioSeconds: 10 });
    const bytes = out.bytes.buffer.slice(out.bytes.byteOffset, out.bytes.byteOffset + out.bytes.byteLength) as ArrayBuffer;
    w.sound = { key: 'test/tone', load: async () => bytes.slice(0) };
  } else {
    w.rx = new MiniappSoundReceiver(room);
    w.meters = {};
  }
  return room.localParticipant.identity;
};

w.play = () => w.pub.play(w.sound, 1);
// The app as the others see it (index.ts sets the same two attributes).
w.announce = (playing: boolean) => w.room.localParticipant.setAttributes({ 'cl.apps': encodeCallApps([{ id: 'ab.race', name: 'ab.race' }]), 'cl.appplay': playing ? 'ab.race' : '' });
w.apps = () => { const r = appsInCall([w.room.localParticipant, ...w.room.remoteParticipants.values()]); return { apps: r.apps, playing: [...r.playing] }; };
w.appVol = (v: number) => setAppVolume('ab.race', v);
w.appMute = (v: boolean) => setAppMuted('ab.race', v);
w.boostNow = async () => {
  const e: any = [...w.rx.entries.values()][0];
  const an = e.boost.gain.context.createAnalyser(); e.boost.gain.connect(an);
  const input = meter(e.pub.track.mediaStreamTrack);
  const buf = new Float32Array(an.fftSize); let out = 0, inn = 0;
  for (let i = 0; i < 20; i++) { await new Promise(r => setTimeout(r, 60)); an.getFloatTimeDomainData(buf); out = Math.max(out, Math.sqrt(buf.reduce((s, x) => s + x * x, 0) / buf.length)); inn = Math.max(inn, input()); }
  return { gain: e.boost.gain.gain.value, muted: e.el.muted, in: +inn.toFixed(3), out: +out.toFixed(3) };
};
w.gainNow = () => [...w.rx.entries.values()].map((e: any) => e.el?.volume ?? null);
w.state = async () => {
  const pubs: any[] = [];
  for (const p of w.room.remoteParticipants.values()) for (const pub of p.trackPublications.values()) pubs.push(pub);
  for (const pub of pubs) { const k = pub.trackName || pub.source; if (pub.track && pub.isSubscribed && w.meterTrack?.[k] !== pub.track.mediaStreamTrack) { (w.meterTrack ??= {})[k] = pub.track.mediaStreamTrack; w.meters[k] = meter(pub.track.mediaStreamTrack); } }
  const out: any = {};
  for (const pub of pubs) out[pub.trackName || pub.source] = { subscribed: pub.isSubscribed, level: 0 };
  for (let i = 0; i < 8; i++) {
    await new Promise(r => setTimeout(r, 60));
    for (const pub of pubs) { const k = pub.trackName || pub.source; if (pub.isSubscribed && w.meters[k]) out[k].level = Math.max(out[k].level, +w.meters[k]().toFixed(4)); }
  }
  return out;
};
