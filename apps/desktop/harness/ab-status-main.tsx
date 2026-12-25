/* eslint-disable -- visual harness, not shipped */
// §38/§39: the real member rows, profile activity, friends card, call cards, controls line and questions, on made-up people.
//   ?theme=<id>  ?scene=main|ask|switch
import React from 'react';
import { createRoot } from 'react-dom/client';
import axios from 'axios';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/theme-light-kit.css';
import '../src/styles/theme-light.css';
import '../src/styles/profile-v3.css';
import '../src/styles/friends-activity.css';
import * as engine from '../src/theme/engine';
import * as themes from '../src/theme/themes';
import { StatusLine } from '../src/components/StatusLine';
import { ProfileActivityRow } from '../src/components/profile/ProfileActivityRow';
import { FriendsActivityPanel } from '../src/components/FriendsActivityPanel';
import { ParticipantRowShell, ParticipantTileShell } from '../src/components/call/ParticipantCard';
import { ProximityNotice, TooFarMark } from '../src/miniapps/abilities/proximity/ui';
import { proximity } from '../src/miniapps/abilities/proximity/controller';
import { askMember } from '../src/miniapps/abilities/status/ask';
import { AbilityAskHost } from '../src/miniapps/abilities/status/askHost';

axios.defaults.adapter = async (config: any) => ({ data: {}, status: 200, statusText: 'OK', headers: {}, config });
const q = new URLSearchParams(location.search);
engine.applyTheme(themes.resolveTheme((q.get('theme') ?? 'dark') as never));
document.documentElement.dataset.theme = q.get('theme') ?? 'dark';

const detail = { details: 'Racing at Spa', state: 'P3, lap 4 of 10', partySize: 3, partyMax: 16, start: Date.now() - 754_000, end: null, app: 'cl.racecontrol', join: 'A'.repeat(30) };
const entry = (current_game: string, d: any) => ({ status: 'online', custom_status_text: null, custom_status_emoji: null, custom_status_expires_at: null, current_game, current_game_detail: d, on_mobile: false }) as any;
const people = [['Mira', entry('Race Control', detail)], ['Jonas with a rather long name', entry('A very long application name for testing', { ...detail, app: 'xx.longname' })], ['Tove', entry('Hollow Knight', null)]] as const;
const acts = [{ kind: 'playing', title: 'Race Control', source: 'game', rich: detail, join: { userId: 'u1', token: 't', appId: 'cl.racecontrol', app: 'Race Control', blob: detail.join } }] as any;

const scene = q.get('scene') ?? 'main';
if (scene === 'ask') void askMember({ key: 'a', appId: 'cl.racecontrol', app: 'Race Control', title: 'Let Race Control change how loud you hear people?', body: "While it is on, Race Control turns people in your call down, on this device only. It hears nothing and can't make anybody louder than you set. This is for comfort, not secrecy: the sound still reaches your device.", yes: 'Turn on' });
proximity.setCall({ key: 'c1', oneToOne: false, people: ['u1', 'u2'] });
proximity.start({ owner: {}, installId: 'i1', serverId: 's1', appId: 'cl.racecontrol', app: q.get('long') ? 'A very long application name for testing' : 'Race Control' });
setInterval(() => proximity.set((proximity.holder() as any)?.owner, {}), 1000);

const card: React.CSSProperties = { background: 'var(--cl-deep)', border: '1px solid var(--cl-border)', borderRadius: 14, padding: 10, minWidth: 0 };
const H = ({ children }: any) => <h3 style={{ margin: '0 0 8px', fontSize: 12, color: 'var(--cl-muted)' }}>{children}</h3>;

function App() {
    return (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, padding: 14, alignItems: 'flex-start', fontFamily: 'var(--cl-font-body)' }}>
            <section style={{ ...card, width: 220 }} data-shot="members">
                <H>Member list</H>
                {people.map(([n, e]) => <div key={n} style={{ padding: '6px 0', minWidth: 0 }}><div style={{ fontSize: 14, fontWeight: 700 }} className="truncate">{n}</div><StatusLine entry={e} className="text-[11px] text-cl-muted" /></div>)}
            </section>
            <section style={{ ...card, width: 320 }} data-shot="profile">
                <H>Profile card</H>
                <ProfileActivityRow activities={acts} variant="full" />
                <div style={{ height: 10 }} />
                <ProfileActivityRow activities={acts} variant="compact" />
            </section>
            <section style={{ width: 340 }} data-shot="friends">
                <H>Friends activity</H>
                <FriendsActivityPanel token="t" friends={[{ user_id: 'u1', username: 'Mira' }]} blockedIds={new Set()} loading={false}
                    friendStatuses={{ u1: entry('Race Control', detail) }} presence={{ u1: true }} entries={[]} voiceParticipants={{}} huddleCalls={{}} channels={[]} servers={[]} localCallSession={null} onOpenProfile={() => {}} now={Date.now()} />
            </section>
            <section style={{ ...card, width: 260 }} data-shot="call">
                <H>In a call, proximity on</H>
                <ParticipantRowShell userId="u1" displayName="Mira" avatarId={null} token="t" speaking={false} silenced={false} />
                <ParticipantRowShell userId="u2" displayName="Jonas with a rather long name" avatarId={null} token="t" speaking={false} silenced badges={<TooFarMark compact />} />
                <div style={{ display: 'flex', gap: 10, justifyContent: 'center', padding: '10px 0' }}>
                    <ParticipantTileShell userId="u1" displayName="Mira" avatarId={null} token="t" compact={false} speaking={false} dimmed={false} />
                    <ParticipantTileShell userId="u2" displayName="Jonas" avatarId={null} token="t" compact={false} speaking={false} dimmed><TooFarMark compact /></ParticipantTileShell>
                </div>
                <ProximityNotice />
            </section>
            <AbilityAskHost />
        </div>
    );
}
createRoot(document.getElementById('root')!).render(<App />);
