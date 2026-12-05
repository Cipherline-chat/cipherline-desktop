// @vitest-environment jsdom
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
vi.mock('../contexts/AuthContext', async (orig) => ({ ...(await orig<any>()), useAuth: () => ({ token: 't', deviceId: 'd', user: { user_id: 'u', username: 'riley' }, userId: 'u' }) }));
vi.mock('../contexts/ToastContext', async (orig) => ({ ...(await orig<any>()), useToast: () => ({ push: () => {} }) }));
vi.mock('../contexts/SubscriptionContext', async (orig) => ({ ...(await orig<any>()), useSubscription: () => ({ isPaid: true, canPublishVideo: true, canCreateServer: true, maxUploadBytes: 1e9, isFreeTier: false, promptUpgrade: () => {} }) }));
vi.mock('../utils/secureLocalStore', async (orig) => {
  const o = await orig<any>(); const mem = new Map<string, string>();
  const fake = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); },
    isAccountReady: () => true, whenAccountReady: () => Promise.resolve(), subscribe: () => () => {}, keys: () => [...mem.keys()] };
  return { ...o, default: fake, secureLocalStore: fake };
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = ((q: string) => ({ matches: false, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
let ChatPane: any;
beforeAll(async () => { ({ default: ChatPane } = await import('./ChatPane')); }, 60000);

const axiosGet = vi.hoisted(() => vi.fn());
vi.mock('axios', async (orig) => { const o = await orig<any>(); const d = { ...o.default, get: axiosGet, post: vi.fn(async () => ({ data: {} })) }; return { ...o, default: d }; });
import { memberStateStore, setRestriction, type TimelineNotice } from '../utils/modState/memberStateStore';
import { setLockdownActive, setLockdownDetail, resetLockdownStoresForTests } from './server/lockdown/lockdownModStore';

/**
 * Moderation state that arrives while the member already has the channel OPEN (owner's UX round 2026-12-02, screen 28; found by the
 * screenshot tour of the merged build: #general paused while open, 31 s later the message box and the old "You can chat again" card were
 * still there, the paused bar showed only after switching channel and back).
 *
 * The REAL ChatPane, mounted like Dashboard mounts it. Dashboard keeps `activeChannel` (and so `channelPermissions`) as the object that
 * was clicked; what changes when a moderator pauses the channel is the row in the live `serverChannels` list. So every case below
 * passes STALE activeChannel / channelPermissions props and changes only `serverChannels`.
 */
const SEND = 1n << 17n; const VIEW = 1n << 16n;
const STALE = SEND | VIEW;
const row = (perms: bigint) => ({ channel_id: 'c1', server_id: 's1', kind: 'text' as const, name: 'general', topic: null, position: 0, parent_category_id: null, my_permissions: perms.toString() });
const OPENED = { ...row(STALE) };
const flush = async () => { for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve(); }); };
const q = (host: HTMLElement, id: string) => host.querySelector(`[data-testid="${id}"]`);
const endCard = (): TimelineNotice => ({ id: 'e1', serverId: 's1', serverName: 'S', kind: 'timeout_end', at: Date.now() - 1000, until: null, reasonPublic: null, caseNumber: null });

let host: HTMLDivElement; let root: ReturnType<typeof createRoot>;
const view = (listPerms: bigint) => React.createElement(ChatPane, {
  activeChat: { id: 'c1', title: '#general', type: 'channel' }, activeChannel: OPENED, channelPermissions: STALE,
  serverChannels: [row(listPerms)], messages: [], typingUsers: new Map(),
  retention: new Proxy({ policy: 'forever' }, { get: (t: any, k) => (k in t ? t[k] : () => {}) }),
  token: 't', myUserId: 'u', bundleReady: true,
});
const show = async (listPerms: bigint) => { await act(async () => { root.render(view(listPerms)); }); await flush(); };

beforeEach(() => {
  memberStateStore.reset(); resetLockdownStoresForTests();
  axiosGet.mockImplementation(async (url: string) => String(url).endsWith('/lock') ? { data: { locked: true, expires_at: null, reason: 'cool off' } } : { data: [] });
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('live moderation state in the OPEN channel', () => {
  it('a pause arrives: the message box becomes the paused bar and the old "You can chat again" card goes, with no channel switch', async () => {
    memberStateStore.update(s => ({ ...s, timeline: [endCard()] }));
    await show(STALE);
    expect(q(host, 'ms-bar-paused')).toBeNull();
    expect(q(host, 'ms-notice-timeout-end')).not.toBeNull();   // the old card is on screen before the pause
    await show(VIEW);                                           // the list refetch after server:permissions_changed: SEND_MESSAGES gone
    expect(q(host, 'ms-bar-paused')).not.toBeNull();
    expect(q(host, 'ms-notice-timeout-end')).toBeNull();
    expect(memberStateStore.get().timeline.some(n => n.kind === 'timeout_end')).toBe(false);
  }, 60000);

  it('the channel is reopened: the paused bar goes and the message box is back, with no channel switch', async () => {
    await show(VIEW);
    expect(q(host, 'ms-bar-paused')).not.toBeNull();
    await show(STALE);
    expect(q(host, 'ms-bar-paused')).toBeNull();
  }, 60000);

  it('a lockdown (only staff can chat) arrives: the lockdown bar replaces the message box', async () => {
    await show(STALE);
    expect(q(host, 'ms-bar-lockdown')).toBeNull();
    await act(async () => {
      setLockdownDetail('s1', { scope: { joins: true, chat: true }, staff_only: true });
      setLockdownActive('s1', null);
    });
    await flush();
    expect(q(host, 'ms-bar-lockdown')).not.toBeNull();
  }, 60000);

  it('a timeout arrives: the timeout bar replaces the message box and its in-chat card stays out (screen 25)', async () => {
    await show(STALE);
    expect(q(host, 'ms-bar-timeout')).toBeNull();
    const until = Date.now() + 600_000;
    await act(async () => {
      memberStateStore.update(s => ({
        ...setRestriction(s, 's1', { kind: 'timeout', until, reasonPublic: 'spam', caseNumber: 4, appealable: true }),
        timeline: [{ id: 't1', serverId: 's1', serverName: 'S', kind: 'timeout_start', at: Date.now(), until, reasonPublic: 'spam', caseNumber: 4 }],
      }));
    });
    await flush();
    expect(q(host, 'ms-bar-timeout')).not.toBeNull();
    expect(q(host, 'ms-notice-timeout')).toBeNull();
  }, 60000);
});
