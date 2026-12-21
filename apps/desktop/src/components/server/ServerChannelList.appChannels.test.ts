/**
 * Installed apps (kind 'app') appear in the channel list beside text channels (apps v1, owner run 2026-12-12: the
 * list filtered to kind === 'text', so an installed app never showed). Pinned at the source, plus the tree behaviour.
 */
import { describe, it, expect } from 'vitest';
import { resolve } from 'node:path';
import { readEn } from '../../test-support/enSource';
import { buildChannelTree } from './channelTree';

const src = readEn(resolve(__dirname, 'ServerChannelList.tsx'));

describe('ServerChannelList: app channels', () => {
    it('the tree is fed text channels and app channels, nothing else', () => {
        expect(src).toContain("filter(c => c.kind === 'text' || isAppChannel(c))");
    });
    it('an app row is drawn by AppChannelRow, which opens the app itself (click), never as a selected channel', () => {
        expect(src).toMatch(/isAppChannel\(ch\)\) return appRunsOnDesktop\(.{0,80}\) \? <AppChannelRow /);
        const row = src.slice(src.indexOf('<AppChannelRow '), src.indexOf('/>', src.indexOf('<AppChannelRow ')));
        expect(row).not.toContain('onSelectChannel');
    });
    it('with an app open, a click on a channel puts its chat beside it and never closes the app (owner 2026-12-13)', () => {
        expect(src).toContain('onClick={() => { onSelectChannel(ch); if (stageHere) miniappsStore.showCompanion(server.server_id); }}');
        expect(src).not.toContain('miniappsStore.closeStage()');
    });
    it('the app row menu has no unread, notification, edit or delete entries', () => {
        const a = src.indexOf('const buildChannelMenu');
        const body = src.slice(a, src.indexOf('const hasUnread', a));
        expect(body).toContain('if (isAppChannel(ch))');
        expect(body).not.toContain('Edit Channel');
        expect(body).not.toContain('Mark as Read');
    });
    it('buildChannelTree places an app channel with the text channels', () => {
        const mk = (id: string, kind: string, position: number) => ({ channel_id: id, server_id: 's', kind, name: id, position, parent_category_id: null }) as never;
        const tree = buildChannelTree([mk('t1', 'text', 1000), mk('a1', 'app', 2000)], [], []);
        expect(tree.top.length).toBe(2);
        expect(JSON.stringify(tree.top)).toContain('a1');
    });
});
