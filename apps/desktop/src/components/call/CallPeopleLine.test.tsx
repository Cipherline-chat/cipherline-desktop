// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Participant } from 'livekit-client';

/** The line of people without a camera: everybody named, the talking and the muted ones marked, the menu of the row. */
const muted = new Set<string>();
const audio = vi.fn();
vi.mock('../EncryptedAvatar', () => ({ EncryptedAvatar: () => null }));
vi.mock('../../hooks/useParticipantAudio', () => ({ useParticipantAudio: audio }));
vi.mock('./BotVoice', () => ({ useBotCard: () => null, BotPopoverMenu: () => null }));
vi.mock('./PopoverMenu', () => ({
    calcPopoverPos: () => ({ top: 1, left: 2 }),
    PopoverMenu: (p: { userId: string; displayName: string; popoverRef: React.Ref<HTMLDivElement> }) => <div data-testid="menu" ref={p.popoverRef}>{`${p.userId} ${p.displayName}`}</div>,
}));
vi.mock('./VideoTile', () => ({
    usePersistentVolume: () => [1, () => {}],
    usePersistentNsEnabled: () => [false, () => {}],
    useParticipantMetadata: (p: Participant) => (p.identity === 'deaf' ? { deafened: true } : null),
    useIsMicMuted: (p: Participant) => muted.has(p.identity),
}));
import { setCallParticipantSpeaking, clearCallSpeaking } from '../../utils/callSpeakingStore';
import { FACE_STEP_PX, NAMED_STEP_PX } from '../../utils/peopleInLine';

let Line: typeof import('./CallPeopleLine').CallPeopleLine;
let width = 400;
beforeAll(async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    window.matchMedia ??= (() => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as unknown as typeof window.matchMedia;
    globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => width });
    Line = (await import('./CallPeopleLine')).CallPeopleLine;
});
const person = (identity: string) => ({ identity, name: identity.toUpperCase(), getTrackPublication: () => undefined }) as unknown as Participant;
const none = new Set<string>();
let root: Root, host: HTMLElement;
const draw = async (ids: string[], more: Partial<React.ComponentProps<typeof Line>> = {}) => {
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => root.render(
        <Line people={ids.map(person)} promote={l => l} localIdentity="me" token="t" alone={false} localMutedParticipantIds={new Set(['quiet'])} onToggleLocalMute={() => {}}
            hiddenVideoIds={none} hiddenScreenShareIds={none} onHideVideoChange={() => {}} onHideScreenShareChange={() => {}} {...more} />,
    ));
};
const labels = () => [...host.querySelectorAll('button')].map(b => b.getAttribute('aria-label'));
afterEach(async () => { await act(async () => root.unmount()); host.remove(); clearCallSpeaking(); muted.clear(); width = 400; });

describe('CallPeopleLine', () => {
    it('names everybody, with what they are: you, muted, deafened, muted for you', async () => {
        muted.add('b');
        await draw(['me', 'a', 'b', 'deaf', 'quiet']);
        expect(labels()).toEqual(['ME (you)', 'A', 'B, muted', 'DEAF, deafened', 'QUIET, muted for you']);
        expect([...host.querySelectorAll('button')].map(b => b.title)).toEqual(labels());
        expect(host.querySelectorAll('.cl-peopleline-mark')).toHaveLength(3);
    });
    it('rings who talks, and nobody who is muted', async () => {
        muted.add('b');
        await draw(['me', 'a', 'b']);
        await act(async () => { setCallParticipantSpeaking('a', true); setCallParticipantSpeaking('b', true); });
        expect([...host.querySelectorAll('.cl-peopleline-face')].map(f => f.hasAttribute('data-talks'))).toEqual([false, true, false]);
        await act(async () => setCallParticipantSpeaking('a', false));
        expect(host.querySelector('[data-talks]')).toBeNull();
    });
    it('puts who does not fit behind "+N", names them there, and rings it while one of them talks', async () => {
        width = 3 * FACE_STEP_PX;
        await draw(['me', 'a', 'b', 'c']);
        const more = host.querySelector<HTMLElement>('.cl-peopleline-more')!;
        expect(more.textContent).toBe('+2');
        expect(more.getAttribute('aria-label')).toBe('2 more in the call: B, C');
        await act(async () => setCallParticipantSpeaking('c', true));
        expect(more.querySelector('[data-talks]')).not.toBeNull();
    });
    it('opens the menu of the person clicked, and closes it with the others', async () => {
        await draw(['me', 'a']);
        await act(async () => host.querySelectorAll('button')[1].click());
        expect(document.querySelector('[data-testid=menu]')?.textContent).toBe('a A');
        await act(async () => { window.dispatchEvent(new Event('close-all-popovers')); });
        expect(document.querySelector('[data-testid=menu]')).toBeNull();
    });
    it('writes the names under the pictures when it has the room to itself and they all fit', async () => {
        width = 3 * NAMED_STEP_PX;
        await draw(['me', 'a', 'b'], { alone: true });
        expect([...host.querySelectorAll('.cl-peopleline-name')].map(n => n.textContent)).toEqual(['ME', 'A', 'B']);
    });
    it('never touches anybody\'s sound: the cards and rows of the usual list own that', async () => {
        await draw(['me', 'a']);
        expect(audio).not.toHaveBeenCalled();
    });
    it('is nothing when everybody is on camera', async () => {
        await draw([]);
        expect(host.innerHTML).toBe('');
    });
});
