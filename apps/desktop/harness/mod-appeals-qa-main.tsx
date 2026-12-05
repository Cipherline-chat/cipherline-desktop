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
import '../src/styles/mod-inbox.css';
import { loadWebFonts } from '../src/utils/webFonts';
import * as engine from '../src/theme/engine';
import React from 'react';
import { Hash, Phone, Home as HomeIcon, Plus, Mic, MicOff, Video, VideoOff, MonitorUp, PhoneOff } from 'lucide-react';
import { ClModal } from '../src/components/cl';
import { AppealSheetView } from '../src/components/modstate/AppealSheet';
import { ListeningOnlyPill } from '../src/components/modstate/ListeningOnly';
import { RailGhostTiles, WaitingRoomPage } from '../src/components/modstate/WaitingRoom';
import { RemovedServerPage, ComposerStateBar } from '../src/components/modstate/MemberStateViews';
import { FromYourServers } from '../src/components/modstate/FromYourServers';
import { memberStateStore, EMPTY_STATE, setNotices } from '../src/utils/modState/memberStateStore';
import { waitingStore } from '../src/utils/modState/waitingStore';
import { appealViewOf, type AppealView } from '../src/utils/modAppeals/appealView';
import { FilterRail, ListRow } from '../src/components/modinbox/ModInboxParts';
import { AppealPaneView } from '../src/components/modinbox/AppealPane';
import { appealItem, countItems, type InboxItem } from '../src/components/modinbox/modInboxModel';
import type { AppealRow } from '../src/utils/modAppeals/appealApi';

/**
 * Appeals + member leftovers QA harness: the REAL components in an app-like frame. ?s=<scene>&theme=dark|light. Scenes:
 *   appeal-compose, appeal-compose-long, appeal-compose-fail, appeal-after-rejected, appeal-pending, appeal-accepted, appeal-rejected,
 *   appeal-rejected-lost, appeal-off, appeal-ended, appeal-notready, appeal-error, appeal-loading,
 *   banned-appeal, timeout-appeal, home-appeals, listening-only, waiting-room, removed-rail,
 *   inbox-appeal, inbox-appeal-answered, inbox-appeal-nokey, inbox-appeal-mismatch, inbox-appeal-syncing, inbox-appeal-nopermission, inbox-appeal-confirm
 */
loadWebFonts();
const q = new URLSearchParams(location.search);
const s = q.get('s') ?? 'appeal-compose';
const theme = q.get('theme') ?? 'dark';
void (engine as any).setThemePreference?.(theme, {});
document.documentElement.setAttribute('data-theme', theme);
(window as any).electronAPI = { platform: 'windows' };

const NOW = Date.now();
const MIN = 60_000, DAY = 86_400_000;
const SERVER = 'Game night';
const SID = '11111111-2222-3333-4444-555555555555';
const UID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const noop = () => undefined;

function Rail({ children }: { children?: React.ReactNode }) {
    const tile = (txt: React.ReactNode) => <span style={{ position: 'relative', width: 46, height: 46, borderRadius: 16, background: 'var(--cl-surface)', display: 'grid', placeItems: 'center', fontWeight: 800, color: 'var(--cl-text)' }}>{txt}</span>;
    return (
        <nav aria-label="Servers" style={{ width: 70, background: 'var(--cl-abyss)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, paddingTop: 12, flex: 'none' }}>
            {tile(<HomeIcon size={20} />)}{tile('FR')}{tile('DV')}{children}{tile(<Plus size={18} />)}
        </nav>
    );
}

const ctxBase = {
    caseNumber: 7, action: 'ban', appealsEnabled: true, eligible: true, appealable: true, state: 'none' as const, nextAt: null as number | null,
    inbox: { channelId: SID, epoch: 1, inboxPubB64: 'A'.repeat(43) + '=' }, inboxProblem: null as any, appeal: null as any,
};
const sheetProps = { serverName: SERVER, now: NOW, text: '', onText: noop, busy: false, failMsg: null as string | null, reply: { text: null as string | null, lost: false }, onSend: noop, onClose: noop };
const LONG = 'I was banned after I replied to a spam bot that was pretending to be a mod, and I pasted its invite link to warn people. I understand the rule now and I will not do it again. '.repeat(4);
const unbroken = 'a'.repeat(120);

function Sheet({ view, over = {} }: { view: AppealView; over?: Record<string, unknown> }) {
    return (
        <>
            <div style={{ position: 'fixed', inset: 0, background: 'var(--cl-abyss)' }} />
            <ClModal open onClose={noop} width={520} label="Appeal"><AppealSheetView {...sheetProps} view={view} {...(over as any)} /></ClModal>
        </>
    );
}

// ---- the mod inbox pieces
const row = (o: Partial<AppealRow> = {}): AppealRow => ({
    id: 'a1', caseNumber: 12, status: 'pending', createdAt: NOW - 14 * MIN, decidedAt: null, targetUserId: UID, targetName: 'robin', caseAction: 'ban',
    caseReason: 'Posting invite links after two warnings', caseStatus: 'open', epoch: 1, envelope: { eph_pub_b64: 'e', nonce_b64: 'n', ciphertext_b64: 'c' }, reply: null, ...o,
});
const names = { channel: () => null, member: () => null };
function Inbox({ pane, selectedRow = row() }: { pane: React.ReactNode; selectedRow?: AppealRow }) {
    const items: InboxItem[] = [
        appealItem(selectedRow, names),
        appealItem(row({ id: 'a2', caseNumber: 9, targetName: 'Okoye', caseAction: 'timeout', createdAt: NOW - 3 * 3_600_000 }), names),
        appealItem(row({ id: 'a3', caseNumber: 4, targetName: 'A very long member name that keeps going and going', createdAt: NOW - 2 * DAY }), names),
    ];
    const counts = countItems(items, 0);
    return (
        <div style={{ position: 'fixed', inset: 0, display: 'flex', background: 'var(--cl-abyss)' }}>
            <Rail />
            <section className="mi" aria-label="Mod inbox" style={{ flex: 1, minWidth: 0 }}>
                <FilterRail filter="appeal" counts={counts} onFilter={noop} onClose={noop} showJoin showAppeals />
                <div className="mi-list-col">
                    <ul className="mi-list" role="listbox" aria-label="Inbox items">
                        {items.map((it, i) => <ListRow key={it.key} item={it} selected={i === 0} onSelect={noop} token={null} avatarOf={() => null} now={NOW} />)}
                    </ul>
                </div>
                <div className="mi-detail-col" style={{ display: 'contents' }}>
                    <div className="mi-detail" aria-label="Details">
                        <header className="mi-d-head">
                            <span className="mi-av is-lg" aria-hidden="true"><span>RO</span></span>
                            <div className="mi-d-head-text"><h3 className="mi-d-title">{items[0].title}</h3><p className="mi-d-meta">{items[0].sub} · 14m ago</p></div>
                        </header>
                        <div className="mi-d-scroll"><div className="mi-d-inner">{pane}</div></div>
                    </div>
                </div>
            </section>
        </div>
    );
}
const paneBase = { row: row(), box: { state: 'ready' as const, retry: noop }, opened: null as any, reply: '', onReply: noop, busy: null as any, err: null as string | null, canAccept: true, confirm: false, onConfirm: noop, onDecide: noop };
const opened = (text: string, answered: string | null = null) => ({ ok: true as const, text, sentAt: new Date(NOW - 14 * MIN).toISOString(), replyKeyB64: 'k', answered });

function Scene(): React.ReactElement {
    switch (s) {
        case 'appeal-compose': return <Sheet view={{ kind: 'compose', afterRejected: false }} />;
        case 'appeal-compose-long': return <Sheet view={{ kind: 'compose', afterRejected: false }} over={{ text: LONG + unbroken }} />;
        case 'appeal-compose-fail': return <Sheet view={{ kind: 'compose', afterRejected: false }} over={{ text: 'I would like you to look again, please.', failMsg: 'That was a lot at once. Wait a little and try again.' }} />;
        case 'appeal-after-rejected': return <Sheet view={{ kind: 'compose', afterRejected: true }} />;
        case 'appeal-pending': return <Sheet view={{ kind: 'pending', sentAt: NOW - 20 * MIN }} />;
        case 'appeal-accepted': return <Sheet view={{ kind: 'accepted' }} over={{ reply: { text: 'Thanks for explaining. We lifted it, welcome back. Please skip links from now on.', lost: false } }} />;
        case 'appeal-rejected': return <Sheet view={{ kind: 'rejected', nextAt: NOW + 23 * DAY }} over={{ reply: { text: 'We looked again and the ban stands for now.', lost: false } }} />;
        case 'appeal-rejected-lost': return <Sheet view={{ kind: 'rejected', nextAt: NOW + 23 * DAY }} over={{ reply: { text: null, lost: true } }} />;
        case 'appeal-off': return <Sheet view={{ kind: 'unavailable', why: 'off' }} />;
        case 'appeal-ended': return <Sheet view={{ kind: 'unavailable', why: 'ended' }} />;
        case 'appeal-notready': return <Sheet view={{ kind: 'unavailable', why: 'not_ready' }} />;
        case 'appeal-error': return <Sheet view={{ kind: 'error' }} />;
        case 'appeal-loading': return <Sheet view={appealViewOf(null, false)} />;

        case 'banned-appeal':
            return <div style={{ position: 'fixed', inset: 0, display: 'flex' }}><Rail /><RemovedServerPage info={{ serverId: SID, serverName: SERVER, action: 'ban', reasonPublic: 'Posting invite links after two warnings', expiresAt: null, caseNumber: 61, appealable: true, at: NOW - 41 * MIN }} onHome={noop} now={NOW} /></div>;
        case 'timeout-appeal':
            return (
                <div style={{ position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', background: 'var(--cl-abyss)' }}>
                    <ComposerStateBar state={{ kind: 'timeout', until: NOW + 38 * MIN, reasonPublic: 'Spam', caseNumber: 58, appealable: true } as any} channelName="general" totalMs={60 * MIN} actions={{ onRules: noop }} serverId={SID} serverName={SERVER} />
                </div>
            );
        case 'home-appeals': {
            const mk = (id: string, kind: any, over: any = {}) => ({ id: `aaaaaaaa-bbbb-cccc-dddd-00000000000${id}`, serverId: SID, serverName: SERVER, kind, reasonPublic: null, expiresAt: null, caseNumber: null, appealable: false, createdAt: NOW - 41 * MIN, ...over });
            memberStateStore.update(() => setNotices(EMPTY_STATE, [
                mk('1', 'ban', { reasonPublic: 'Posting invite links after two warnings', caseNumber: 61, appealable: true }),
                mk('2', 'appeal_ok', { serverName: 'Dev Lounge', caseNumber: 3, createdAt: NOW - 2 * DAY }),
                mk('3', 'appeal_no', { serverName: 'Friday Raids', caseNumber: 8, createdAt: NOW - 3 * DAY }),
                mk('4', 'timeout', { serverName: 'Retro Dungeon', expiresAt: NOW + 20 * MIN, caseNumber: 12, appealable: true, createdAt: NOW - 20 * MIN }),
            ] as any));
            return (
                <div style={{ position: 'fixed', inset: 0, display: 'flex', background: 'var(--cl-abyss)' }}><Rail />
                    <div style={{ flex: 1, minWidth: 0, overflow: 'auto', padding: 24 }}><div style={{ maxWidth: 720, margin: '0 auto' }}><FromYourServers token={null} now={NOW} /></div></div>
                </div>
            );
        }
        case 'listening-only': {
            const btn = (icon: React.ReactNode, off = false) => <span style={{ width: 44, height: 44, borderRadius: 14, background: 'var(--cl-surface)', display: 'grid', placeItems: 'center', color: off ? 'var(--cl-faint)' : 'var(--cl-text)', opacity: off ? 0.55 : 1 }}>{icon}</span>;
            return (
                <div style={{ position: 'fixed', inset: 0, display: 'flex', background: 'var(--cl-abyss)' }}><Rail />
                    <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-end', gap: 12, paddingBottom: 28 }}>
                        <div style={{ color: 'var(--cl-muted)', fontWeight: 700, display: 'flex', gap: 8, alignItems: 'center' }}><Phone size={16} /> Late Night · 4 in call</div>
                        <ListeningOnlyPill until={NOW + 38 * MIN} />
                        <div style={{ display: 'flex', gap: 10 }}>{btn(<MicOff size={18} />, true)}{btn(<VideoOff size={18} />, true)}{btn(<MonitorUp size={18} />, true)}{btn(<PhoneOff size={18} />)}</div>
                    </div>
                </div>
            );
        }
        case 'waiting-room': {
            waitingStore.set([{ id: 'w1', serverId: SID, serverName: SERVER, since: NOW - 22 * MIN }]);
            return (
                <div style={{ position: 'fixed', inset: 0, display: 'flex' }}>
                    <Rail><RailGhostTiles memberServerIds={new Set()} activeServerId={SID} onOpen={noop} /></Rail>
                    <WaitingRoomPage entry={waitingStore.get()[0]} onHome={noop} onWithdraw={noop} now={NOW} />
                </div>
            );
        }
        case 'removed-rail': {
            memberStateStore.update(() => ({ ...EMPTY_STATE, removed: { [SID]: { serverId: SID, serverName: SERVER, action: 'kick', reasonPublic: 'Posting invite links after two warnings', expiresAt: null, caseNumber: 60, appealable: false, at: NOW - MIN } } } as any));
            return (
                <div style={{ position: 'fixed', inset: 0, display: 'flex' }}>
                    <Rail><RailGhostTiles memberServerIds={new Set()} activeServerId={SID} onOpen={noop} /></Rail>
                    <RemovedServerPage info={memberStateStore.get().removed[SID]} onHome={noop} now={NOW} />
                </div>
            );
        }

        case 'inbox-appeal': return <Inbox pane={<AppealPaneView {...paneBase} opened={opened('I was banned after I replied to a spam bot that was pretending to be a mod and pasted its link to warn others. I get why it looked bad, and I will not do it again.')} />} />;
        case 'inbox-appeal-long': return <Inbox pane={<AppealPaneView {...paneBase} reply={LONG.slice(0, 300)} opened={opened(LONG + unbroken)} />} />;
        case 'inbox-appeal-answered': return <Inbox selectedRow={row({ status: 'accepted', decidedAt: NOW - 3 * MIN, reply: { nonce_b64: 'n', ct_b64: 'c' } })} pane={<AppealPaneView {...paneBase} row={row({ status: 'accepted', decidedAt: NOW - 3 * MIN })} opened={opened('Please reconsider.', 'Thanks for explaining. Welcome back.')} />} />;
        case 'inbox-appeal-nokey': return <Inbox pane={<AppealPaneView {...paneBase} opened={{ ok: false, why: 'no_key' }} />} />;
        case 'inbox-appeal-cannot': return <Inbox pane={<AppealPaneView {...paneBase} opened={{ ok: false, why: 'cannot_open' }} />} />;
        case 'inbox-appeal-mismatch': return <Inbox pane={<AppealPaneView {...paneBase} box={{ state: 'mismatch', retry: noop }} />} />;
        case 'inbox-appeal-syncing': return <Inbox pane={<AppealPaneView {...paneBase} box={{ state: 'syncing', retry: noop }} />} />;
        case 'inbox-appeal-nopermission': return <Inbox pane={<AppealPaneView {...paneBase} canAccept={false} reply="Thanks, we will have a moderator with the ban permission look at it." opened={opened('Please reconsider.')} />} />;
        case 'inbox-appeal-error': return <Inbox pane={<AppealPaneView {...paneBase} err="Couldn’t save that. Nothing changed. Try again." opened={opened('Please reconsider.')} />} />;
        case 'inbox-appeal-confirm': return <Inbox pane={<AppealPaneView {...paneBase} confirm opened={opened('Please reconsider.')} />} />;
        default: return <div style={{ padding: 20 }}>unknown scene {s}</div>;
    }
}

createRoot(document.getElementById('root')!).render(<Scene />);
