// @vitest-environment jsdom
/** "Enter runs" holds when the command's first option is a drop-down (bot platform report L50). */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommandForm } from './CommandComposer';
import type { CommandEntry } from '../../utils/apps/commandModel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView ??= () => {};

const entry = (required: boolean) => ({
    app: { id: 'a', name: 'Try', icon: null, verified: false }, command: { id: 'c', name: 'try menus' }, path: ['menus'],
    fullName: 'try menus', description: '',
    options: [{ name: 'kind', type: 3, required, choices: [{ name: 'Apples', value: 'a' }, { name: 'Pears', value: 'b' }] }],
}) as unknown as CommandEntry;

let root: Root | null = null;
afterEach(async () => { await act(async () => root?.unmount()); document.body.innerHTML = ''; });

const draw = async (required: boolean, onRun: (data: Record<string, unknown>) => void) => {
    const host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => {
        root!.render(<CommandForm entry={entry(required)} serverId={null} channelId="dm1" initial={{}} lists={{ members: [], roles: [], channels: [] }} onClose={() => {}} onRun={onRun} />);
    });
};
const press = async (key: string) => {
    await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });
};
const trigger = () => document.querySelector('button[aria-haspopup="listbox"]')!;

describe('command box whose first option is a drop-down', () => {
    it('takes focus and runs on Enter', async () => {
        const onRun = vi.fn();
        await draw(false, onRun);
        expect(document.activeElement).toBe(trigger());
        await press('Enter');
        expect(onRun).toHaveBeenCalledTimes(1);
    });

    it('lets Enter pick in the open menu, then runs on the next Enter', async () => {
        const onRun = vi.fn();
        await draw(false, onRun);
        await press('ArrowDown');
        await press('ArrowDown');
        await press('ArrowDown');
        await press('Enter');
        // ClSelect flashes the picked row before it closes.
        await act(async () => { await new Promise((r) => setTimeout(r, 250)); });
        expect(onRun).not.toHaveBeenCalled();
        expect(trigger().getAttribute('aria-expanded')).toBe('false');
        await press('Enter');
        expect(onRun).toHaveBeenCalledTimes(1);
    });

    it('opens the menu on Enter while a required option is still empty', async () => {
        const onRun = vi.fn();
        await draw(true, onRun);
        await press('Enter');
        expect(onRun).not.toHaveBeenCalled();
        expect(trigger().getAttribute('aria-expanded')).toBe('true');
    });
});
