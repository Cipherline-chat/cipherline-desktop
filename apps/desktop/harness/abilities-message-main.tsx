/* eslint-disable -- visual harness, not shipped */
// The real menu, windows and try pages over a fake chat. Made-up names. ?theme=light  ?try=message|scoped
import React from 'react';
import { createRoot } from 'react-dom/client';
import axios from 'axios';
import { Copy, CornerUpLeft, Flag, Pin, SmilePlus, Trash2, Save, Archive, Link as LinkIcon } from 'lucide-react';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/theme-light-kit.css';
import '../src/styles/theme-light.css';
import * as engine from '../src/theme/engine';
import * as themes from '../src/theme/themes';
import { ContextMenu, type ContextMenuItem } from '../src/components/primitives/ContextMenu';
import { appsMenuItem, type MessageApp } from '../src/miniapps/abilities/message/menu';
import { withBotRows } from '../src/components/apps/botContextMenu';
import { ClConfirm } from '../src/components/cl';
import { giveMessageToApp } from '../src/miniapps/abilities/message/give';
import { HandOverSheetHost } from '../src/miniapps/abilities/message/HandOverSheet';
import { RuleSheetHost } from '../src/miniapps/abilities/scoped/RuleSheet';
import { askRule } from '../src/miniapps/abilities/scoped/sheetState';
import { registerMentionsLinks } from '../src/miniapps/mentions/host';
import { proximityQuestion } from '../src/miniapps/abilities/proximity';
import { askMember } from '../src/miniapps/abilities/status/ask';
import { AbilityAskHost } from '../src/miniapps/abilities/status/askHost';
import { mountTry as tryMessage } from '../../../packages/miniapps-test-apps/abilities/src/try/message';
import { mountTry as tryScoped } from '../../../packages/miniapps-test-apps/abilities/src/try/scoped';

import abilityPage from '../../../packages/miniapps-test-apps/abilities/index.html?raw';

const q = new URLSearchParams(location.search);
// The try pages are drawn with the test app's own style sheet, as in its frame.
if (q.get('try')) document.head.insertAdjacentHTML('beforeend', /<style>[\s\S]*<\/style>/.exec(abilityPage)![0]);
axios.defaults.adapter = async (config: any) => ({ data: {}, status: 200, statusText: 'OK', headers: {}, config });

const apps: MessageApp[] = [
    { installId: 'i1', serverId: 's1', channelId: 'c1', appId: 'cl.abilitycheck', name: 'Ability Check', goesTo: ['check.example.com'], actions: [{ id: 'check.read', label: 'Show in Ability Check' }, { id: 'check.staff', label: 'Check as staff' }] },
    { installId: 'i2', serverId: 's1', channelId: 'c2', appId: 'cl.desk', name: 'Desk for the whole club', goesTo: [], actions: [{ id: 'ticket', label: 'Make a ticket from this message' }] },
];
const row = { id: '22222222-2222-4222-8222-222222222222', sender_user_id: 'u1', timestamp: Date.now(), content: q.get('file') ? { type: 'attachment', attachment_id: 'a', filename: 'the-very-long-name-of-the-spring-season-training-plan-final-final.pdf', byte_size: 482133, mime: 'application/pdf' } : { type: 'text', text: 'Bring the cones on Friday, and somebody has to unlock the shed before 5. https://example.com/a/very/long/link/that/does/not/break/anywhere/at/all/because/it/is/one/word' } };

// The server the apps belong to, with a long name; ?ask=proximity opens that question.
registerMentionsLinks({ findApp: () => ({ serverId: 's1', serverName: 'The Very Long Named Weekend Chess and Board Games Club', channelId: 'c1', appId: 'cl.abilitycheck', name: 'Ability Check' }) } as any);
if (q.get('ask') === 'proximity') {
    void askMember({ key: 'i1:call.proximity', appId: 'cl.abilitycheck', app: 'Island Map', title: 'Let Island Map change how loud you hear people?', body: proximityQuestion('Island Map', true), yes: 'Turn on' });
}

function give(app: MessageApp, action: string, label: string) {
    void giveMessageToApp(app, action, label, {
        token: 't', channelId: '11111111-1111-4111-8111-111111111111', rowNow: () => row as any, expiresAt: () => null, blocked: () => new Set(),
        author: () => ({ userId: null, name: 'Sam' }), writers: () => [], blobUrl: () => (q.get('file') ? 'blob:none' : null), notice: (w) => { (window as any).__notice = w; },
    });
}

const Chat: React.FC = () => {
    const [at, setAt] = React.useState<{ x: number; y: number } | null>(null);
    const [ask, setAsk] = React.useState<string | null>(null);
    const items: ContextMenuItem[] = [
        { icon: <SmilePlus />, label: 'Add reaction', onSelect: () => {} },
        { icon: <CornerUpLeft />, label: 'Reply', onSelect: () => {} },
        { divider: true },
        { icon: <Pin />, label: 'Pin', onSelect: () => {} },
        { icon: <Archive />, label: 'Save to server', onSelect: () => {} },
        { icon: <Save />, label: 'Save for me', onSelect: () => {} },
        { divider: true },
        { icon: <Copy />, label: 'Copy Text', onSelect: () => {} },
        { icon: <LinkIcon />, label: 'Copy message link', onSelect: () => {} },
        // ?bots=1: the bots' message commands under the mini apps' rows.
        withBotRows(appsMenuItem(apps, give), q.get('bots') ? [
            { label: 'Save for later', accessory: 'Helper', onSelect: () => setAsk('Helper') },
            { label: 'Translate this message to En…', accessory: 'A very long bot n…', onSelect: () => setAsk('A very long bot name') },
        ] : [])!,
        { divider: true },
        { icon: <Flag />, label: 'Report', onSelect: () => {} },
        { icon: <Trash2 />, label: 'Delete', onSelect: () => {}, danger: true },
    ];
    return (
        <div style={{ height: '100vh', color: 'var(--cl-t2, #A7B3D4)', font: '14px Nunito, sans-serif', padding: 16, boxSizing: 'border-box' }}
            onContextMenu={(e) => { e.preventDefault(); setAt({ x: e.clientX, y: e.clientY }); }}>
            <p>Sam: Bring the cones on Friday. (right-click anywhere)</p>
            <button id="rule" type="button" onClick={() => void askRule({ app: 'Ability Check', title: 'Ability Check list', serverId: 's1', roleIds: ['r0', 'r2'], userIds: ['u2'], isNew: false }, {})}>rule window</button>
            <ClConfirm open={!!ask} onClose={() => setAsk(null)} onConfirm={() => setAsk(null)} title={`Send this message to ${ask}?`} message="The bot will be able to read it." confirmLabel="Send" cancelLabel="Cancel" />
            {at && <ContextMenu anchor={at} items={items} onClose={() => setAt(null)} />}
        </div>
    );
};

/** A try page as the app frame shows it, with a stand-in client. */
const Try: React.FC<{ which: string }> = ({ which }) => {
    const ref = React.useRef<HTMLDivElement>(null);
    React.useEffect(() => {
        const root = ref.current!;
        const ons: Record<string, (p: unknown) => void> = {};
        const client: any = { on: (e: string, f: any) => { ons[e] = f; return () => {}; }, request: async (m: string) => (m === 'state.load' ? { events: [{ seq: 1, type: 'list.rule', body: { sv: 1, rule: 'rule-000001' }, author: 'me', client_event_id: 'e1' }, { seq: 2, type: 'list.add', body: { sv: 1, text: 'Cones and a very long item that has to wrap onto a second line of the list' }, author: 'me', client_event_id: 'e2', rules: ['rule-000001'] }], head_seq: 2 } : m === 'members.actions' ? [{ id: 'me', actions: ['manage'] }] : {}) };
        const api: any = { abilities: {
            message: { available: () => true, onPicked: (f: any) => { setTimeout(() => f({ id: 'h', action: 'check.read', message: { text: 'Bring the cones on Friday. https://example.com/a/very/long/link/that/does/not/break/anywhere/at/all', author: 'x', author_name: 'Sam', at_ms: Date.now(), link: 'l', attachments: [{ name: 'the-very-long-name-of-the-spring-season-training-plan.pdf', size: 482133, mime: 'application/pdf', h: 'h1' }] } }), 50); }, done: async () => {}, show: async () => {}, readAll: async () => new Uint8Array(3) },
            scoped: { available: () => true, rules: async () => [{ rule_id: 'rule-000001', summary: { roles: 2, people: 1 } }], mine: async () => ['rule-000001'], onChange: () => () => {}, pick: async () => null },
        } };
        return (which === 'message' ? tryMessage : tryScoped)(root, { client, api, ctx: { me: { actions: ['manage'] } } as any, mem: {}, sleep: async () => {} }) as any;
    }, [which]);
    return <div ref={ref} style={{ padding: 12, color: 'var(--cl-t1, #E8ECF8)', font: '14px Nunito, sans-serif', overflowWrap: 'anywhere' }} />;
};

createRoot(document.getElementById('root')!).render(
    q.get('try') ? <Try which={q.get('try')!} /> : <><Chat /><HandOverSheetHost /><AbilityAskHost /><RuleSheetHost token="t" /></>,
);
const theme = q.get('theme');
if (theme) engine.applyTheme(themes.resolveTheme(theme as never));
(window as any).__booted = true;
