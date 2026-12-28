// @vitest-environment jsdom
/** An installed bot that Cipherline runs says so (docs/plans/apps/hosting.md §4): list card and profile data. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

vi.hoisted(() => {
    if (typeof window !== 'undefined' && !window.matchMedia) {
        (window as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined });
    }
});

import { InstalledAppCard } from './ServerAppsTab';
import { isHostedByCipherline, parseServerBots } from '../../utils/apps/serverBots';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOTE = 'Runs on Cipherline: what you send it can be read there.';
const app = { application_id: 'a1', bot_user_id: 'u1', name: 'Helper', verified: false, installed_at: '2026-12-26T00:00:00.000Z', quarantined: false };

afterEach(() => { document.body.innerHTML = ''; });

function card(extra: Record<string, unknown>): string {
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    act(() => { root.render(React.createElement(InstalledAppCard, { app: { ...app, ...extra }, serverId: 's1', token: null, onChanged: () => undefined })); });
    const text = host.textContent ?? '';
    act(() => { root.unmount(); });
    return text;
}

describe('hosted bot note', () => {
    it('shows on an installed bot Cipherline runs, to a member without manage rights too', () => {
        expect(card({ hosted_by_cipherline: true })).toContain(NOTE);
        expect(card({ application: { hosted_by_cipherline: true } })).toContain(NOTE);
    });

    it('is absent for a self-hosted bot and for an older server that sends no field', () => {
        for (const extra of [{}, { hosted_by_cipherline: false }, { hosted_by_cipherline: 'true' }]) expect(card(extra)).not.toContain(NOTE);
    });

    it('is kept by the server bot list the profile card reads', () => {
        const bots = parseServerBots([{ ...app, hosted_by_cipherline: true }, { ...app, application_id: 'a2', bot_user_id: 'u2' }]);
        expect(bots.get('u1')?.hosted).toBe(true);
        expect(bots.get('u2')?.hosted).toBe(false);
        expect(isHostedByCipherline(null)).toBe(false);
    });
});
