/* eslint-disable -- visual harness, not shipped */
import { createRoot } from 'react-dom/client';
import '../src/utils/clPhysics';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/theme-light-kit.css';
import '../src/styles/layout-drift.css';
import '../src/styles/night-dive.css';
import '../src/styles/theme-light.css';
import '../src/styles/theme-midnight.css';
import '../src/styles/theme-contrast.css';
import '../src/styles/dialog-server.css';
import '../src/styles/modstate.css';
import { loadWebFonts } from '../src/utils/webFonts';
import * as engine from '../src/theme/engine';
import React from 'react';
import { Hash, Phone, Home as HomeIcon, Plus, Clock, Hourglass } from 'lucide-react';
import { ClModal } from '../src/components/cl';
import { DialogHeader, DialogBody, DialogFooter } from '../src/components/dialog/DialogFrame';
import { ClButton } from '../src/components/ClButton';
import {
    ComposerStateBar, LockdownBanner, RemovedServerPage, RulesGateCard, RulesGateLine, SlowmodeHint, BlockedHint, TimelineNotices, SendRing, JoinStateCard, JoinPowCard,
} from '../src/components/modstate/MemberStateViews';
import { ModStateHint, ModStateBar, ModStateStatusPill, ModStatePage, ModStateRules, ModStateButton } from '../src/components/modstate/ModState';
import { FromYourServers } from '../src/components/modstate/FromYourServers';
import { memberStateStore, EMPTY_STATE, reduceActioned, reduceWarned, reduceMyMessagesRemoved, setNotices } from '../src/utils/modState/memberStateStore';
import { joinView } from '../src/utils/modState/joinStates';
import * as copy from '../src/utils/modState/copy';
import { Send, Plus as PlusIcon, Smile } from 'lucide-react';

/**
 * Member-experience QA harness: the REAL ModState family in an app-like frame. ?s=<scene>&theme=dark|light.
 * Scenes: timeout, timeout-start, timeout-end, hold, quarantine, warned, kicked, banned, banned-perm, banned-noappeal, home, join-young,
 * join-banned, join-email, join-pow, join-refused, join-paused, join-full, invites-paused, invites-mods, rules-gate, rules-changed, update,
 * paused, slowmode, blocked, ratelimit, removed, waiting, denied, friend-pause, lockdown.
 */
loadWebFonts();
const q = new URLSearchParams(location.search);
const s = q.get('s') ?? 'timeout';
const theme = q.get('theme') ?? 'dark';
void (engine as any).setThemePreference?.(theme, {});
document.documentElement.setAttribute('data-theme', theme);
(window as any).electronAPI = { platform: 'windows' };

const NOW = Date.now();
const MIN = 60_000, DAY = 86_400_000;
const SERVER = 'Game night';
const SID = '11111111-2222-3333-4444-555555555555';
const noop = () => undefined;

const RULES = [
    { title: 'Be kind', detail: 'No harassment, slurs or personal attacks.' },
    { title: 'No spam or self-promo', detail: 'Ask a mod before sharing invite links or ads.' },
    { title: 'Keep it safe for work', detail: 'Nothing graphic outside #after-dark.' },
    { title: 'Use the right channel', detail: 'Looking-for-group posts go in #lfg.' },
];

function Msg({ who, text, ago }: { who: string; text: React.ReactNode; ago: number }) {
    const t = new Date(NOW - ago * MIN).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return (
        <div style={{ display: 'flex', gap: 12, padding: '6px 0' }}>
            <span style={{ width: 36, height: 36, borderRadius: 12, background: 'var(--cl-surface)', display: 'grid', placeItems: 'center', fontWeight: 800, color: 'var(--cl-muted)', flex: 'none' }}>{who.slice(0, 1)}</span>
            <div><div><b style={{ color: 'var(--cl-text)' }}>{who}</b> <span style={{ color: 'var(--cl-faint)', fontSize: 11.5 }}>{t}</span></div><div style={{ color: 'var(--cl-text)', fontSize: 14 }}>{text}</div></div>
        </div>
    );
}
const BASE = [<Msg key="1" who="Jun" text="anyone up for ranked tonight?" ago={14} />, <Msg key="2" who="Tomas" text="after 9 maybe" ago={12} />, <Msg key="3" who="Hana" text="I can do 9:30, bringing snacks for the stream" ago={9} />];

function LiveComposer({ text = '', tail }: { text?: string; tail?: React.ReactNode }) {
    return (
        <div style={{ padding: '0 8px 8px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 52, padding: '8px 12px', borderRadius: 16, background: 'var(--cl-surface)', border: '1px solid var(--cl-border)', color: text ? 'var(--cl-text)' : 'var(--cl-faint)' }}>
                <PlusIcon size={18} /><span style={{ flex: 1, fontSize: 14 }}>{text || 'Message #general'}</span><Smile size={18} />{tail ?? <span style={{ width: 30, height: 30, borderRadius: 10, background: 'var(--cl-lume)', color: 'var(--cl-on-lume)', display: 'grid', placeItems: 'center' }}><Send size={15} /></span>}
            </div>
        </div>
    );
}

/** The real composer pill's measurements (ChatPane .cl-composer: radius 26, 6px padding, 1.5px edge, 34px send), for side-by-side height. */
function RealComposer() {
    return (
        <div style={{ padding: '0 8px 8px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, borderRadius: 26, padding: '6px 6px 6px 8px', background: 'var(--cl-composer-bg, var(--cl-surface))', border: '1.5px solid var(--cl-composer-edge, var(--cl-border))', boxShadow: 'var(--cl-shadow-composer)', color: 'var(--cl-faint)' }} data-testid="real-composer">
                <span style={{ width: 34, height: 34, display: 'grid', placeItems: 'center' }}><PlusIcon size={18} /></span>
                <span style={{ flex: 1, fontSize: 14, lineHeight: '22px', padding: '6px 4px' }}>Message #general</span>
                <Smile size={18} />
                <span className="cl-send-btn" style={{ width: 34, height: 34 }}><Send size={17} /></span>
            </div>
        </div>
    );
}
function LongRulesLine() {
    React.useEffect(() => {
        const h = document.querySelector('[data-testid="ms-rules-gate-line"] .ms-rulesline__msg > span');
        if (h) h.textContent = 'Stimme den Regeln dieses Servers zu, damit du hier Nachrichten schreiben kannst. Die Regeln findest du im Serverleitfaden.';
        const b = document.querySelector('[data-testid="ms-rules-gate-line"] button');
        if (b) { const t = [...b.childNodes].reverse().find(n => n.nodeType === 3 || (n as Element).tagName === 'SPAN'); if (t) t.textContent = 'Regeln im Serverleitfaden lesen'; }
    }, []);
    return <RulesGateLine changed={false} onOpen={noop} />;
}

function Rail({ pip, gone, wait }: { pip?: boolean; gone?: boolean; wait?: boolean }) {
    const tile = (txt: React.ReactNode, extra: React.CSSProperties = {}, cls = '') => <span className={cls} style={{ position: 'relative', width: 46, height: 46, borderRadius: 16, background: 'var(--cl-surface)', display: 'grid', placeItems: 'center', fontWeight: 800, color: 'var(--cl-text)', ...extra }}>{txt}</span>;
    return (
        <nav aria-label="Servers" style={{ width: 70, background: 'var(--cl-abyss)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, paddingTop: 12, flex: 'none' }}>
            {tile(<HomeIcon size={20} />)}
            {wait ? tile(<Hourglass size={18} />, {}, 'ms-rail-wait') : tile(<>GN{pip && <span className="ms-pip"><Clock size={11} strokeWidth={2.6} /></span>}</>, {}, gone ? 'ms-rail-gone' : '')}
            {tile('FR')}{tile('DV')}{tile(<Plus size={18} />)}
        </nav>
    );
}

function ChannelList() {
    const ch = (n: string, on = false) => <div style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '6px 12px', borderRadius: 10, background: on ? 'var(--cl-surface)' : 'transparent', color: on ? 'var(--cl-text)' : 'var(--cl-muted)', fontWeight: 700, fontSize: 14 }}><Hash size={15} />{n}</div>;
    return (
        <aside style={{ width: 232, flex: 'none', background: 'var(--cl-deep)', borderRight: '1px solid var(--cl-border)', padding: '10px 8px', display: 'grid', gap: 2, alignContent: 'start' }}>
            <div style={{ fontFamily: 'var(--cl-font-display)', fontSize: 16, color: 'var(--cl-text)', padding: '8px 12px' }}>{SERVER}</div>
            {ch('general', true)}{ch('announcements')}{ch('memes')}{ch('lfg')}
            <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: '.08em', color: 'var(--cl-faint)', padding: '12px 12px 4px' }}>VOICE</div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '6px 12px', color: 'var(--cl-muted)', fontWeight: 700, fontSize: 14 }}><Phone size={15} />Late Night</div>
        </aside>
    );
}

function Frame({ banner, msgs, bottom, rail, side = true }: { banner?: React.ReactNode; msgs?: React.ReactNode; bottom: React.ReactNode; rail?: React.ComponentProps<typeof Rail>; side?: boolean }) {
    return (
        <div style={{ position: 'fixed', inset: 0, display: 'flex', background: 'var(--cl-abyss)', color: 'var(--cl-text)', fontFamily: 'var(--cl-font-body)' }}>
            <Rail {...rail} />
            {side && <ChannelList />}
            <section style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', background: 'linear-gradient(180deg, var(--cl-deep) 0%, var(--cl-abyss) 100%)' }}>
                <div style={{ height: 54, borderBottom: '1px solid var(--cl-border)', display: 'flex', alignItems: 'center', gap: 10, padding: '0 16px', background: 'var(--cl-deep)' }}>
                    <Hash size={18} /> <b style={{ fontFamily: 'var(--cl-font-display)', fontWeight: 500, fontSize: 15 }}>general</b>
                </div>
                {banner}
                <div style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: '14px 16px', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' }}>{msgs ?? BASE}</div>
                {bottom}
            </section>
            <aside style={{ width: 232, flex: 'none', background: 'var(--cl-deep)', borderLeft: '1px solid var(--cl-border)', padding: 12 }} className="harness-members">
                <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: '.08em', color: 'var(--cl-faint)', padding: '4px 8px' }}>ONLINE, 10</div>
                {['Elena', 'Okoye', 'Kenji', 'Priya', 'Jun', 'Tomas', 'Hana', 'Wren (you)'].map(n => <div key={n} style={{ padding: '5px 8px', color: 'var(--cl-muted)', fontWeight: 700, fontSize: 13.5 }}>{n}</div>)}
            </aside>
        </div>
    );
}

const ctx = { serverName: SERVER, now: NOW };
const actioned = (over: any) => ({ serverId: SID, action: 'timeout' as const, reasonPublic: null, expiresAt: NOW + 38 * MIN + 12_000, caseNumber: 58, automatic: false, ...over });
const timeoutState = { kind: 'timeout' as const, until: NOW + 38 * MIN + 12_000, reasonPublic: 'Posting invite links again after a warning', caseNumber: 58, appealable: false };

function Modal({ view, children, actions, title = 'You’re invited', sub = 'Tomas invited you to a server.' }: { view?: any; children?: React.ReactNode; actions: React.ReactNode; title?: string; sub?: string }) {
    return (
        <ClModal open onClose={noop} width={420} label={title} cardClassName="dlg-card dlg-card--srv">
            <DialogHeader title={title} subtitle={sub} />
            <DialogBody>
                <div className="ms-jcard">
                    <div className="ms-jserver"><span className="ms-page__tile" style={{ width: 48, height: 48 }}>GN</span><div><b>{SERVER}</b><span style={{ fontSize: 12.5, color: 'var(--cl-faint)', fontWeight: 700 }}>183 members</span></div></div>
                    {view ? <JoinStateCard view={view} /> : children}
                </div>
            </DialogBody>
            <DialogFooter>{actions}</DialogFooter>
        </ClModal>
    );
}
const closeBtn = <ClButton type="button" variant="ghost" size="sm">Close</ClButton>;

function Scene(): React.ReactElement {
    switch (s) {
        case 'timeout': {
            memberStateStore.update(() => reduceActioned(EMPTY_STATE, actioned({ reasonPublic: timeoutState.reasonPublic }), ctx));
            const notices = memberStateStore.get().timeline;
            return <Frame rail={{ pip: true }} bottom={<><TimelineNotices notices={notices} onDismiss={noop} onRules={noop} />
                <ComposerStateBar state={{ kind: 'timeout', ...timeoutState } as any} channelName="general" totalMs={60 * MIN} actions={{ onRules: noop }} /></>} />;
        }
        case 'timeout-bar':
            return <Frame rail={{ pip: true }} bottom={<ComposerStateBar state={{ kind: 'timeout', ...timeoutState } as any} channelName="general" totalMs={60 * MIN} actions={{ onRules: noop }} />} />;
        case 'timeout-end': {
            const st = reduceActioned(reduceActioned(EMPTY_STATE, actioned({}), ctx), actioned({ action: 'untimeout', expiresAt: null }), { serverName: SERVER, now: NOW - 60_000 });
            return <Frame bottom={<><TimelineNotices notices={st.timeline} onDismiss={noop} /><LiveComposer /></>} />;
        }
        case 'hold': {
            const st = reduceActioned(EMPTY_STATE, actioned({ action: 'hold', expiresAt: null }), ctx);
            return <Frame rail={{ pip: true }} bottom={<><TimelineNotices notices={st.timeline} onDismiss={noop} onRules={noop} /><ComposerStateBar state={{ kind: 'hold', hold: 'hold', until: null }} channelName="general" actions={{ onRules: noop }} /></>} />;
        }
        case 'quarantine':
            return <Frame banner={<LockdownBanner serverName={SERVER} until={NOW + 29 * MIN} now={NOW} />} bottom={<ComposerStateBar state={{ kind: 'hold', hold: 'quarantine', until: NOW + 29 * MIN }} channelName="general" actions={{ onRules: noop }} />} />;
        case 'lockdown':
            return <Frame banner={<LockdownBanner serverName={SERVER} until={NOW + 29 * MIN} now={NOW} />} bottom={<LiveComposer tail={<span className="ms ms-listen" style={{ marginRight: 6 }}>30 s</span>} />} />;
        case 'warned': {
            const st = reduceWarned(EMPTY_STATE, { serverId: SID, caseNumber: 57, reasonPublic: 'Invite links to other servers in #general', expiresAt: NOW + 30 * DAY, warnsOpen: 2, next: { remaining: 1, action: 'timeout', count: 3, withinDays: 30 } }, ctx);
            return <Frame bottom={<><TimelineNotices notices={st.timeline} onDismiss={noop} onRules={noop} /><LiveComposer /></>} />;
        }
        case 'kicked':
            return <div style={{ position: 'fixed', inset: 0, display: 'flex' }}><Rail gone /><RemovedServerPage info={{ serverId: SID, serverName: SERVER, action: 'kick', reasonPublic: 'Posting invite links after two warnings', expiresAt: null, caseNumber: 60, at: NOW - MIN }} onHome={noop} now={NOW} /></div>;
        case 'banned':
            return <div style={{ position: 'fixed', inset: 0, display: 'flex' }}><Rail gone /><RemovedServerPage info={{ serverId: SID, serverName: SERVER, action: 'ban', reasonPublic: 'Posting invite links after two warnings', expiresAt: NOW + 7 * DAY, caseNumber: 61, at: NOW - 41 * MIN }} onHome={noop} now={NOW} /></div>;
        case 'banned-perm':
            return <div style={{ position: 'fixed', inset: 0, display: 'flex' }}><Rail gone /><RemovedServerPage info={{ serverId: SID, serverName: SERVER, action: 'ban', reasonPublic: null, expiresAt: null, caseNumber: 61, at: NOW - 41 * MIN }} onHome={noop} now={NOW} /></div>;
        case 'home': {
            const mk = (id: string, kind: any, over: any = {}) => ({ id: `aaaaaaaa-bbbb-cccc-dddd-00000000000${id}`, serverId: SID, serverName: SERVER, kind, reasonPublic: null, expiresAt: null, caseNumber: null, appealable: false, createdAt: NOW - 41 * MIN, ...over });
            memberStateStore.update(() => setNotices(EMPTY_STATE, [
                mk('1', 'ban', { reasonPublic: 'Posting invite links after two warnings', expiresAt: NOW + 7 * DAY, caseNumber: 61 }),
                mk('2', 'kick', { serverName: 'Retro Dungeon', createdAt: NOW - 3 * DAY }),
                mk('3', 'warn', { serverName: 'Friday Raids', reasonPublic: 'Spoilers outside #spoilers', expiresAt: NOW + 20 * DAY, createdAt: NOW - 4 * DAY }),
                mk('4', 'timeout', { serverName: 'Dev Lounge', expiresAt: NOW - 5 * DAY, createdAt: NOW - 5 * DAY - 40 * MIN }),
                mk('5', 'unban', { serverName: 'Dev Lounge', createdAt: NOW - 6 * DAY }),
            ] as any));
            return (
                <div style={{ position: 'fixed', inset: 0, display: 'flex', background: 'var(--cl-abyss)' }}>
                    <Rail />
                    <div style={{ flex: 1, minWidth: 0, overflow: 'auto', padding: 24 }}>
                        <div style={{ maxWidth: 720, margin: '0 auto' }}>
                            <h1 style={{ fontFamily: 'var(--cl-font-display)', fontSize: 22, fontWeight: 500, color: 'var(--cl-text)', margin: '0 0 16px' }}>Good evening, Wren.</h1>
                            <FromYourServers token={null} now={NOW} />
                        </div>
                    </div>
                </div>
            );
        }
        case 'join-young': return <Modal view={joinView({ code: 'JOIN_ACCOUNT_TOO_NEW', data: { qualifies_at: new Date(NOW + 6 * DAY + 18 * 3_600_000).toISOString() } }, SERVER, NOW)} actions={<><ClButton type="button" variant="ghost" size="sm">Close</ClButton><ClButton type="button" size="sm">Remind me then</ClButton></>} />;
        case 'join-banned': return <Modal view={joinView({ code: 'BANNED', data: { banned_until: new Date(NOW + 7 * DAY).toISOString() } }, SERVER, NOW)} actions={closeBtn} />;
        case 'join-email': return <Modal view={joinView({ code: 'JOIN_EMAIL_UNVERIFIED' }, SERVER, NOW)} actions={<><ClButton type="button" variant="ghost" size="sm">Close</ClButton><ClButton type="button" size="sm">I’ve verified it</ClButton></>} />;
        case 'join-pow': return <Modal actions={<ClButton type="button" variant="ghost" size="sm">Cancel</ClButton>}><JoinPowCard slow={q.get('slow') === '1'} /></Modal>;
        case 'join-refused': return <Modal view={joinView({ code: 'JOIN_CHECK_FAILED' }, SERVER, NOW)} actions={<ClButton type="button" size="sm">Close</ClButton>} />;
        case 'join-paused': return <Modal view={joinView({ code: 'JOIN_PAUSED' }, SERVER, NOW)} actions={<><ClButton type="button" variant="ghost" size="sm">Close</ClButton><ClButton type="button" size="sm">Remind me in an hour</ClButton></>} />;
        case 'join-full': return <Modal view={joinView({ code: 'JOIN_QUEUE_FULL' }, SERVER, NOW)} actions={<ClButton type="button" size="sm">Close</ClButton>} />;
        case 'invites-paused': return <Modal title="Invite people to Game night" sub="Send a link to a friend." view={joinView({ code: 'INVITES_PAUSED', data: { until: new Date(NOW + 29 * MIN).toISOString() } }, SERVER, NOW)} actions={<ClButton type="button" size="sm">Close</ClButton>} />;
        case 'invites-mods': return <Modal title="Invite people to Game night" sub="Send a link to a friend." view={joinView({ code: 'INVITES_MODS_ONLY' }, SERVER, NOW)} actions={<ClButton type="button" size="sm">Close</ClButton>} />;
        case 'waiting':
            return (
                <div style={{ position: 'fixed', inset: 0, display: 'flex' }}><Rail wait />
                    <ModStatePage tone="info" icon={<Hourglass size={24} />} serverName={SERVER} title={copy.waitingTitle} lead={copy.waitingLead(SERVER)}
                        status={<ModStateStatusPill>{copy.waitingStatus('2 min ago')}</ModStateStatusPill>}
                        extra={<div><div style={{ fontSize: 12, fontWeight: 800, letterSpacing: '.08em', color: 'var(--cl-faint)', margin: '4px 0 8px' }}>WHILE YOU WAIT: THE RULES</div><ModStateRules rules={RULES} /></div>}
                        actions={<ModStateButton>Cancel my request</ModStateButton>} foot={copy.WAITING_FOOT} /></div>
            );
        case 'denied':
            return <div style={{ position: 'fixed', inset: 0, display: 'flex' }}><Rail /><RemovedServerPage info={{ serverId: SID, serverName: SERVER, action: 'kick', reasonPublic: null, expiresAt: null, caseNumber: null, at: NOW }} onHome={noop} now={NOW} /></div>;
        // The rules wait in the message box's place (RulesGateLine). -long swaps in a German-length sentence to prove wrapping.
        case 'rules-line': return <Frame bottom={<RulesGateLine changed={false} onOpen={() => { (window as any).__opened = ((window as any).__opened ?? 0) + 1; }} />} />;
        case 'rules-line-changed': return <Frame bottom={<RulesGateLine changed onOpen={noop} />} />;
        case 'rules-line-long': return <Frame bottom={<LongRulesLine />} />;
        case 'rules-line-compare': return <Frame bottom={<><RulesGateLine changed={false} onOpen={noop} /><RealComposer /></>} />;
        case 'rules-gate': return <Frame bottom={<RulesGateCard serverName={SERVER} rules={RULES} changed={false} busy={false} error={null} onAccept={noop} />} />;
        case 'rules-changed': return <Frame bottom={<RulesGateCard serverName={SERVER} rules={RULES} changed busy={false} error={null} onAccept={noop} />} />;
        case 'update': return <Frame bottom={<ComposerStateBar state={{ kind: 'update' }} channelName="general" actions={{ onUpdate: noop }} />} />;
        case 'paused': return <Frame bottom={<ComposerStateBar state={{ kind: 'paused', until: NOW + 22 * MIN, note: 'Cooling down after a heated thread.' }} channelName="general" actions={{ onRules: noop }} />} />;
        case 'slowmode': return <Frame msgs={[...BASE, <Msg key="4" who="Wren (you)" text="gg everyone" ago={0.2} />]} bottom={<><SlowmodeHint channelName="general" leftMs={12_000} /><LiveComposer text="same time tomorrow?" tail={<SendRing leftMs={12_000} totalMs={30_000} />} /></>} />;
        case 'blocked': return <Frame bottom={<><BlockedHint text="Invite links to other servers aren’t allowed in #general. “We had a spam wave. Ask a mod if you want to share a server.”" onWhy={noop} /><LiveComposer text="join my server instead, way better lobbies discord.gg/xq9-lobby" tail={<span style={{ width: 30, height: 30, borderRadius: 10, background: 'var(--cl-surface)', color: 'var(--cl-faint)', display: 'grid', placeItems: 'center' }}><Send size={15} /></span>} /></>} />;
        case 'ratelimit': return <Frame bottom={<><div style={{ position: 'fixed', right: 24, bottom: 96 }}><div className="ms" role="status" style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '10px 14px', borderRadius: 14, background: 'var(--cl-deep)', border: '1.5px solid var(--t-line)', color: 'var(--cl-text)', fontWeight: 700 }}><Clock size={18} style={{ color: 'var(--t-text)' }} />{copy.rateLimited('8 s')}</div></div><LiveComposer /></>} />;
        case 'removed': {
            const st = reduceMyMessagesRemoved(EMPTY_STATE, { serverId: SID, serverName: SERVER, channelId: 'c', channelName: 'general', count: 3 }, NOW);
            return <Frame bottom={<><TimelineNotices notices={st.timeline} onDismiss={noop} /><LiveComposer /></>} />;
        }
        case 'friend-pause':
            return <Modal title="Add a friend" sub="Send a request by username." actions={<><ClButton type="button" variant="ghost" size="sm">Cancel</ClButton><ClButton type="button" size="sm" disabled>Send request</ClButton></>}>
                <ModStateHint icon={<Clock size={16} />}><b>You can send Kenji a request on {new Date(NOW + 2 * DAY).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}.</b><div className="ms-hint__tail">New members of Game night wait 3 days before sending friend requests there. Requests Kenji sends you still come through.</div></ModStateHint>
            </Modal>;
        default: return <div style={{ padding: 20 }}>unknown scene {s}</div>;
    }
}

createRoot(document.getElementById('root')!).render(<Scene />);
