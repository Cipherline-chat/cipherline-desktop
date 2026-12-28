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
        expect(src).toContain('const tree = useMemo(() => splitLayout(whole).text, [whole]);'); // callsSplit.test.ts pins what that keeps
    });
    it('an app row is drawn by AppChannelRow, which opens the app itself (click), never as a selected channel', () => {
        expect(src).toMatch(/if \(isAppChannel\(ch\)\) \{\s*return \([\s\S]{0,600}<AppChannelRow/);
        // Desktop, phone or both: an app that does not run here keeps its row (the row says so).
        expect(src).not.toContain('appRunsOnDesktop');
        const row = src.slice(src.indexOf('<AppChannelRow '), src.indexOf('/>', src.indexOf('<AppChannelRow ')));
        expect(row).not.toContain('onSelectChannel');
    });
    it('with an app open, a click on a channel puts its chat beside it and never closes the app (owner 2026-12-13)', () => {
        const open = src.slice(src.indexOf('const openChannel = '), src.indexOf('const renderChannelRow'));
        for (const does of ['onSelectChannel(ch);', 'rememberChannel(server.server_id, ch.channel_id);', 'if (stageHere) miniappsStore.showCompanion(server.server_id);']) expect(open).toContain(does);
        expect(src).toContain('onClick={() => openChannel(ch)}');
        expect(src).not.toContain('miniappsStore.closeStage()');
    });
    it('the app row menu has the unread and mute entries of a channel (§25.4) and no edit or delete ones', () => {
        const a = src.indexOf('const buildChannelMenu');
        const body = src.slice(a, src.indexOf('const hasUnread', a));
        expect(body).toContain('if (isAppChannel(ch))');
        expect(body).not.toContain('Edit Channel');
        const app = body.slice(0, body.indexOf('const hasUnread') < 0 ? body.length : body.indexOf('const hasUnread'));
        expect(app).toContain('Mark as Read');
        expect(app).toContain('buildMuteItems');
        expect(app).not.toContain('Delete Channel');
    });
    it('buildChannelTree places an app channel with the text channels', () => {
        const mk = (id: string, kind: string, position: number) => ({ channel_id: id, server_id: 's', kind, name: id, position, parent_category_id: null }) as never;
        const tree = buildChannelTree([mk('t1', 'text', 1000), mk('a1', 'app', 2000)], [], []);
        expect(tree.top.length).toBe(2);
        expect(JSON.stringify(tree.top)).toContain('a1');
    });
});
