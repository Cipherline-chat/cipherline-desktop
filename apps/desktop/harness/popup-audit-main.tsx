/* eslint-disable -- visual harness, not shipped */
import { createRoot } from 'react-dom/client';
import '../src/utils/clPhysics';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/theme-light-kit.css';
import '../src/styles/settings-descent.css';
import '../src/styles/layout-drift.css';
import '../src/styles/night-dive.css';
import '../src/styles/theme-light.css';
import '../src/styles/theme-midnight.css';
import '../src/styles/theme-contrast.css';
import { loadWebFonts } from '../src/utils/webFonts';
import * as engine from '../src/theme/engine';
import { applyLanguage } from '../src/i18n/load';
import React from 'react';
import axios from 'axios';
import { UseDialog } from '../src/components/server/community/messages/CardBuilder';
import { ScheduleDialog } from '../src/components/server/community/messages/ScheduleDialog';
import { MoveDialog } from '../src/components/server/community/messages/ScheduledList';
import { NewScheduledDialog } from '../src/components/server/community/messages/NewScheduledDialog';
import { CardRoleMenuDialog } from '../src/components/server/community/CardRoleMenuDialog';
import { OnboardingFlow } from '../src/components/server/community/OnboardingFlow';
import { CardStyleDialog } from '../src/components/messageCard/CardStyleDialog';
import { blankCard } from '../src/components/messageCard/infoCardModel';

/**
 * Popup audit harness (2026-12-08): each dialog the automation / moderation updates added, open, over an app-like backdrop.
 *   ?d=post|pin|pin-err|schedule|schedule-weekly|move|rolemenu|rolemenu-gone|onboarding|newsched|style  &theme=dark|light  &lang=en|de|pseudo  &long=1
 */
loadWebFonts();
const q = new URLSearchParams(location.search);
const d = q.get('d') ?? 'post';
const theme = q.get('theme') ?? 'dark';
const lang = q.get('lang') ?? 'en';
const LONG = q.get('long') === '1';
void (engine as any).setThemePreference?.(theme, {});
document.documentElement.setAttribute('data-theme', theme);
(window as any).electronAPI = { platform: 'windows' };

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SID = uid(1);
const CHANNELS = [
    { channel_id: uid(31), name: LONG ? 'announcements-and-very-important-news-for-everybody-here' : 'announcements', kind: 'text' },
    { channel_id: uid(32), name: 'general', kind: 'text' }, { channel_id: uid(33), name: 'roles', kind: 'text' },
] as any;
const server = { server_id: SID, name: LONG ? 'The Extraordinarily Long-Named Cartographers of Westmarch' : 'Game night' };
const MENU = {
    id: uid(401), my_claim_role_id: null,
    options: [{ id: 'c0', role_id: uid(50), held_by_me: true }, { id: 'c1', role_id: uid(51), held_by_me: false }, { id: 'c2', role_id: uid(52), held_by_me: false }, { id: 'c3', role_id: uid(53), held_by_me: false }],
    menu: { name: 'Games you play', channel_id: uid(33), mode: 'multi', blocked_role_ids: [], also_remove_role_ids: [], paused: false,
        options: [{ id: 'c0', role_id: uid(50), label: 'Chess', emoji: '♟️' }, { id: 'c1', role_id: uid(51), label: 'Go', emoji: '⚫' }, { id: 'c2', role_id: uid(52), label: LONG ? 'Shogi and other extraordinarily long-named board games' : 'Shogi', emoji: '' }, { id: 'c3', role_id: uid(53), label: 'Backgammon', emoji: '🎲' }] },
};
axios.defaults.adapter = async (config: any) => {
    const url = String(config.url);
    const ok = (data: any) => ({ data, status: 200, statusText: 'OK', headers: {}, config });
    await new Promise(r => setTimeout(r, 30));
    if (/role-menus$/.test(url)) return ok({ pending_migration: false, menus: d === 'rolemenu-gone' ? [] : [MENU] });
    return ok({});
};
const draft = { ...blankCard(), title: 'Server rules', body: 'Be kind. No spam.' } as any;
const ONB = {
    enabled: true, version: 1, answered: false, questions: [
        { id: 'q1', title: 'What do you play?', multiple: true, required: true, options: [{ id: 'o1', label: 'Chess' }, { id: 'o2', label: 'Go' }, { id: 'o3', label: LONG ? 'Shogi and other extraordinarily long-named board games' : 'Shogi' }] },
        { id: 'q2', title: 'How did you find us?', multiple: false, required: false, options: [{ id: 'o4', label: 'A friend' }, { id: 'o5', label: 'Search' }, { id: 'o6', label: 'Somewhere else' }] },
    ],
};
const noop = () => {};

const Backdrop: React.FC = () => (
    <div style={{ display: 'flex', height: '100vh', fontFamily: 'Nunito, sans-serif', color: 'var(--cl-text)', background: 'var(--cl-deep)' }}>
        <div style={{ width: 72, flex: 'none', background: 'var(--cl-abyss)' }} />
        <div style={{ width: 240, flex: 'none', background: 'var(--cl-sink)' }} />
        <div style={{ flex: 1, padding: 24 }}><div style={{ height: 28, width: 260, borderRadius: 8, background: 'var(--cl-surface)' }} /></div>
    </div>
);

const Scene: React.FC = () => {
    const [moveItem] = React.useState<any>({ id: uid(9), kind: 'once', channel_id: uid(31), next: new Date(Date.now() + 86_400_000), label: 'One-time message' });
    return (
        <>
            <Backdrop />
            {(d === 'post' || d === 'pin') && <UseDialog use={d as any} onClose={noop} server={server} token="t" userId={uid(2)} deviceId="dev-1" channels={CHANNELS} draft={draft} />}
            {d.startsWith('schedule') && <ScheduleDialog open onClose={noop} server={server} token="t" userId={uid(2)} deviceId="dev-1" channels={CHANNELS} draft={draft} onScheduled={noop} />}
            {d === 'move' && <MoveDialog item={moveItem} onClose={noop} ctx={{ token: 't', userId: uid(2), deviceId: 'dev-1' }} serverId={SID} onDone={noop} />}
            {d.startsWith('rolemenu') && <CardRoleMenuDialog serverId={SID} menuId={MENU.id} token="t" onClose={noop} roleName={() => undefined} />}
            {d === 'onboarding' && <OnboardingFlow serverName={server.name} onboarding={ONB as any} busy={false} error={null} onSubmit={noop} onLater={noop} />}
            {d === 'newsched' && <NewScheduledDialog server={server} token="t" userId={uid(2)} channels={CHANNELS} onClose={noop} />}
            {d === 'style' && <CardStyleDialog open initial={null} title="Style this card" applyLabel="Use this look" previewName="Server rules" previewText={'Server rules\n\nBe kind. No spam.'} onApply={noop} onClose={noop} />}
        </>
    );
};

(async () => {
    if (lang !== 'en') { try { await applyLanguage(lang === 'pseudo' ? 'en-XA' : lang); } catch (e) { console.warn('lang', e); } }
    createRoot(document.getElementById('root')!).render(<Scene />);
    (window as any).__ready = true;
})();
