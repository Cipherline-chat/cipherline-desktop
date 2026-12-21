/* eslint-disable -- harness, not shipped */
/** The call's member list with a bot among the people (real ParticipantCard). ?scene=list|menu|modmenu|off|muted  ?w=<px> ?broken=1 */
import { createRoot } from 'react-dom/client';
import React from 'react';
import { RoomContext } from '@livekit/components-react';
import '../src/utils/clPhysics';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import { loadWebFonts } from '../src/utils/webFonts';
import { applyTheme } from '../src/theme/engine';
import { THEMES } from '../src/theme/themes';
import { BotVoiceStore, BotVoiceStoreContext, BotVoiceStrip } from '../src/components/call/BotVoice';
import { ParticipantCard } from '../src/components/call/ParticipantCard';

loadWebFonts();
const q = new URLSearchParams(location.search);
const scene = q.get('scene') ?? 'list';
const w = Number(q.get('w') ?? 320);
applyTheme((THEMES as any)[q.get('theme') ?? 'dark'] ?? Object.values(THEMES as any)[0]);

const person = (id: string, name: string, speaking = false): any => ({ identity: id, name, speaking, attributes: {}, getTrackPublication: () => undefined, on() {}, off() {} });
const BOT = 'b0700001-0000-4000-8000-0000000000a1';
const bot = (name: string, speaking: boolean): any => ({ ...person(`${BOT}~bot-voice`, name, speaking), attributes: { 'cl.app': '0b0a0001-0000-4000-8000-00000000a001', 'cl.bv': '1' } });
const me = person('me-0000', 'You');
const store = new BotVoiceStore();
const mod = scene === 'modmenu' || scene === 'off';
store.config = { callId: 'c', channelId: 'ch', serverId: 's', canHandoff: true, canRemove: mod, canVoice: mod, onReport: () => {} };
const b = bot('Jukebox', true);
store.setBots([{ identity: b.identity, botUserId: BOT, appId: '0b0a0001-0000-4000-8000-00000000a001', name: 'Jukebox', participant: b }]);
if (scene === 'muted') store.setMuted(BOT, true);
if (scene === 'off') store.markVoiceOff('b0700003-0000-4000-8000-0000000000a1', 'Quiet Bot', '0b0a0003-0000-4000-8000-00000000a001');
const room: any = { localParticipant: me };
const list = [me, person('alex-0001', 'Alex', false), b, person('sam-0002', 'Samantha Longname-Smith', false)];
const props = (p: any) => ({
    p, localParticipant: me, token: 't', isLocalDeafened: false, compact: false, sizeMode: 'row' as const, isLocalMuted: false,
    onToggleLocalMute: () => {}, isGroup: true, showLocalPing: false,
});

const App = () => {
    React.useEffect(() => {
        if (scene !== 'menu' && scene !== 'modmenu') return;
        const el = document.querySelector('[data-bot="1"]') as HTMLElement | null;
        const r = (el ?? document.body).getBoundingClientRect();
        setTimeout(() => (document.querySelector('[data-bot="1"] [role=button], [data-bot="1"] div') as HTMLElement)?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 60, clientY: r.top + 20 })), 200);
    }, []);
    return (
        <div style={{ width: w, padding: 12, boxSizing: 'border-box', background: 'var(--cl-bg, #0B0F1E)', minHeight: 420 }}>
            <RoomContext.Provider value={room}>
                <BotVoiceStoreContext.Provider value={store}>
                    <div className="rounded-xl overflow-hidden bg-white/[0.04] border border-white/[0.07] flex flex-col w-full">
                        {list.map(p => <div key={p.identity} data-bot={p === b ? '1' : undefined}><ParticipantCard {...props(p)} /></div>)}
                    </div>
                    <BotVoiceStrip />
                </BotVoiceStoreContext.Provider>
            </RoomContext.Provider>
            {q.get('broken') === '1' && <div style={{ width: w + 600, height: 10, background: 'red' }} />}
        </div>
    );
};
createRoot(document.getElementById('root')!).render(<App />);
