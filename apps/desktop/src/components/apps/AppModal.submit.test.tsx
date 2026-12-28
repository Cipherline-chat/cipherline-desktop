// @vitest-environment jsdom
/** Bot platform report B1: a form must never sit on Submit with no reason, and must always stop saying "Sending". */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const invoke = vi.fn();
const closeModal = vi.fn();
vi.mock('../../utils/apps/appsClient', () => ({ invoke: (...a: unknown[]) => invoke(...a), closeModal: () => closeModal(), recordFailure: vi.fn() }));
vi.mock('./useApps', () => ({ usePickerDirectory: () => null }));
vi.mock('./AppEntityPicker', () => ({ AppEntityPicker: ({ id }: { id: string }) => <button type="button" id={id}>pick</button> }));

let AppModal: typeof import('./AppModal').AppModal;
beforeAll(async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    window.matchMedia ??= (() => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as unknown as typeof window.matchMedia;
    globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
    HTMLElement.prototype.scrollIntoView ??= () => {};
    AppModal = (await import('./AppModal')).AppModal;
});

const text = (id: string, label: string, value: string) => ({ type: 18, label, component: { type: 4, custom_id: id, style: 1, value } });
const req = (menuRequired: boolean) => ({
    guildId: 's', channelId: 'c', appId: 'a', appName: 'Bench', messageId: null,
    modal: { custom_id: 'm', title: 'Try form', components: [
        text('one', 'Name', 'x'),
        { type: 18, label: 'Colour', component: { type: 3, custom_id: 'colour', required: menuRequired, options: [{ label: 'Red', value: 'r' }] } },
    ] },
}) as unknown as import('../../utils/apps/appsClient').ModalRequest;

let root: Root | null = null;
const draw = async (required: boolean) => {
    const host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => { root!.render(<AppModal req={req(required)} />); });
    // The dialog focuses its first field a frame after opening; let that happen before anyone presses anything.
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
};
const button = () => [...document.querySelectorAll('button')].find((b) => /^(Submit|Sending…)$/.test(b.textContent ?? ''))!;
const press = async () => act(async () => { button().click(); });
afterEach(async () => { await act(async () => root?.unmount()); document.body.innerHTML = ''; invoke.mockReset(); closeModal.mockReset(); vi.useRealTimers(); });

describe('a bot form on Submit', () => {
    it('sends a complete form', async () => {
        invoke.mockResolvedValue({ ok: true });
        await draw(false);
        await press();
        expect(invoke).toHaveBeenCalledTimes(1);
        expect(closeModal).toHaveBeenCalled();
    });

    it('with a menu left empty: keeps Submit usable, names the field and moves to it', async () => {
        await draw(true);
        await press();
        expect(invoke).not.toHaveBeenCalled();
        expect(button().disabled).toBe(false);
        expect(document.querySelector('[data-testid="app-modal-missing"]')?.textContent).toContain('Colour');
        expect(document.activeElement?.closest('[data-field="colour"]')).toBeTruthy();
    });

    it('stops saying Sending when the send throws', async () => {
        invoke.mockRejectedValue(new Error('boom'));
        await draw(false);
        await press();
        expect(button().textContent).toBe('Submit');
        expect(document.body.textContent).toContain('Something went wrong talking to Bench.');
    });

    it('stops saying Sending when nothing comes back in time', async () => {
        invoke.mockReturnValue(new Promise(() => {}));
        await draw(false);
        vi.useFakeTimers();
        await press();
        expect(button().textContent).toBe('Sending…');
        await act(async () => { await vi.advanceTimersByTimeAsync(31_000); });
        expect(button().textContent).toBe('Submit');
        expect(document.body.textContent).toContain('did not respond');
    });
});
