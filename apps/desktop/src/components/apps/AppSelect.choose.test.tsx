// @vitest-environment jsdom
/** A menu that takes several picks sends them from inside the menu (bot platform report B9). */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppMessageBody } from './AppMessageBody';
import type { RenderBody } from '../../utils/apps/appMessageModel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const select = {
    kind: 'select', selectType: 3, customId: 's', min: 1, max: 2, disabled: false, placeholder: 'Pick some',
    options: [{ value: 'a', label: 'Apples', isDefault: false }, { value: 'b', label: 'Pears', isDefault: false }],
};
const body = { v2: false, content: '', embeds: [], components: [{ kind: 'row', children: [select] }], images: [], files: [], dropped: 0 } as unknown as RenderBody;

let root: Root | null = null;
const click = async (el: Element) => { await act(async () => { (el as HTMLElement).click(); }); };
const find = (sel: string, text: string) => [...document.querySelectorAll(sel)].find((e) => e.textContent?.trim() === text)!;
afterEach(async () => { await act(async () => root?.unmount()); document.body.innerHTML = ''; });

const draw = async (onSelect: (s: unknown, v: string[]) => void) => {
    const host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => { root!.render(<AppMessageBody body={body} handlers={{ onSelect, onButton: () => {} }} />); });
};

describe('multi-pick menu', () => {
    it('has Choose inside the open menu and sends from there', async () => {
        const onSelect = vi.fn();
        await draw(onSelect);
        await click(document.querySelector('.mk-pill')!);
        await click(find('[role="option"]', 'Apples'));
        await click(find('.mk-menu-foot button', 'Choose'));
        expect(onSelect).toHaveBeenCalledWith(expect.anything(), ['a']);
    });

    it('closed without Choose, the picks go back, so nothing looks sent', async () => {
        const onSelect = vi.fn();
        await draw(onSelect);
        await click(document.querySelector('.mk-pill')!);
        await click(find('[role="option"]', 'Apples'));
        await click(document.querySelector('.mk-pill')!);
        expect(document.querySelector('.mk-pill-text')!.textContent).toBe('Pick some');
        expect(onSelect).not.toHaveBeenCalled();
    });
});
