// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { StagePlacement } from '../stage';

/** The chat window in the right-hand panel: its divider for mouse and keyboard, and what is remembered. */
const kept = new Map<string, string>();
const target = vi.fn();
vi.mock('../../utils/secureLocalStore', () => ({ default: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); } } }));
vi.mock('./MiniappChannelView', () => ({ AppStage: () => null, setCompanionTarget: target, useStageIn: () => ({ installId: 'i1', serverId: 's1' }) }));
import { ABOVE_MIN_CALL_PX, PANEL_CHAT_KEY, PANEL_CHAT_MIN_PX, PANEL_CHAT_STEP_PX } from '../panelChat';

const PANEL = 800;
let Chat: typeof import('./MiniappRightPanel').MiniappPanelChat;
beforeAll(async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => PANEL });
    HTMLElement.prototype.setPointerCapture = () => {};
    Chat = (await import('./MiniappRightPanel')).MiniappPanelChat;
});
let root: Root, panel: HTMLElement;
const draw = (pane4: StagePlacement['pane4'] = 'chat', call = true) => act(async () => root.render(<Chat token="t" activeServerId="s1" pane4={pane4} call={call} />));
beforeEach(() => { kept.clear(); panel = document.body.appendChild(document.createElement('aside')); root = createRoot(panel); });
afterEach(async () => { await act(async () => root.unmount()); panel.remove(); });
const sep = () => panel.querySelector<HTMLElement>('[role=separator]')!;
const high = () => parseInt(panel.style.getPropertyValue('--cl-panel-chat'), 10);
const pointer = (type: string, y: number) => act(async () => { const e = new MouseEvent(type, { bubbles: true, button: 0, clientY: y }); Object.defineProperty(e, 'pointerId', { value: 1 }); sep().dispatchEvent(e); });
const press = (key: string) => act(async () => { sep().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });

describe('MiniappPanelChat', () => {
    it('is only there while the chat stands beside an app, and leaves the panel as it was', async () => {
        await draw('members');
        expect(panel.querySelector('.mapp-panelchat')).toBeNull();
        await draw('chat');
        expect(panel.hasAttribute('data-panel-chat')).toBe(true);
        expect(high()).toBe(PANEL / 2);
        await draw('members');
        expect(panel.hasAttribute('data-panel-chat')).toBe(false);
        expect(panel.style.getPropertyValue('--cl-panel-chat')).toBe('');
    });
    it('follows the pointer, remembers where it was let go, as a share of the height', async () => {
        await draw();
        await pointer('pointerdown', 400); await pointer('pointermove', 320);
        expect(high()).toBe(480);
        expect(panel.hasAttribute('data-panel-chat-drag')).toBe(true);
        expect(kept.has(PANEL_CHAT_KEY)).toBe(false);
        await pointer('pointerup', 320);
        expect(JSON.parse(kept.get(PANEL_CHAT_KEY)!).call).toBe(0.6);
        expect(panel.hasAttribute('data-panel-chat-drag')).toBe(false);
        await pointer('pointermove', 100);
        expect(high()).toBe(480);
    });
    it('stops where the chat or the call would have too little', async () => {
        await draw();
        await pointer('pointerdown', 400); await pointer('pointermove', -900);
        expect(high()).toBe(PANEL - ABOVE_MIN_CALL_PX);
        await pointer('pointermove', 2000);
        expect(high()).toBe(PANEL_CHAT_MIN_PX);
    });
    it('a drag that is taken away puts it back', async () => {
        await draw();
        await pointer('pointerdown', 400); await pointer('pointermove', 300); await pointer('pointercancel', 300);
        expect(high()).toBe(400);
        expect(kept.has(PANEL_CHAT_KEY)).toBe(false);
    });
    it('moves with the arrow keys, says where it is, and a double click brings the usual height', async () => {
        await draw();
        await press('ArrowUp');
        expect(high()).toBe(400 + PANEL_CHAT_STEP_PX);
        expect(sep().getAttribute('aria-valuenow')).toBe('53');
        await press('ArrowDown'); await press('ArrowDown');
        expect(high()).toBe(400 - PANEL_CHAT_STEP_PX);
        await act(async () => { sep().dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
        expect(high()).toBe(400);
    });
    it('starts where it was left, with a height of its own for a panel without a call', async () => {
        kept.set(PANEL_CHAT_KEY, JSON.stringify({ call: 0.4, quiet: 0.8 }));
        await draw('chat', true); expect(high()).toBe(320);
        await draw('chat', false); expect(high()).toBe(640);
    });
    it('keeps the same card for the chat when a call begins or ends', async () => {
        await draw('chat', false);
        const card = panel.querySelector('#mapp-panelchat-card');
        await draw('chat', true);
        expect(panel.querySelector('#mapp-panelchat-card')).toBe(card);
        expect(target.mock.calls.filter(([el]) => el).length).toBe(target.mock.calls.filter(([el]) => !el).length + 1);
    });
});
