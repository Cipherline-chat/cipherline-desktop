import { describe, it, expect } from 'vitest';
import { resolve } from 'node:path';
import { readEn } from '../../test-support/enSource';

// Source-level guards (the repo's wiring-test style) for the channel
// create / edit / delete / drag fixes. They pin the SHAPE that fixed the bugs
// so a refactor cannot quietly put the old behaviour back.
const read = (rel: string) => readEn(resolve(__dirname, rel));

describe('ServerChannelList drag end', () => {
    const src = read('./ServerChannelList.tsx');

    // Sub-categories + dividers (2026-11-16) replaced planChannelDrop with
    // planLayoutDrop. The bug planChannelDrop fixed (a cross-container move
    // already applied by onDragOver, then swallowed by "released over itself")
    // cannot recur: nothing is relocated while dragging, and the drop is
    // planned from the layout captured at drag START.
    it('plans every list-item drop from the drag-start layout, never relocating mid-drag', () => {
        // decideLayoutDrop = planLayoutDrop that also tells a refused drop (a
        // sub-category outside a category) from a no-op, same inputs.
        expect(src).toContain('decideLayoutDrop(startOrder, dragId, dropId, dropPlace(active, over, pointerYRef.current), topLevelIds, dragStartCallsRef.current, dragStartShownRef.current)');
        expect(src).toContain('dragStartOrderRef.current = layoutOrderFromTree(whole);');
        const onDragOver = src.slice(src.indexOf('function onDragOver'), src.indexOf('function restoreBackup'));
        expect(onDragOver).not.toContain('setLocalChannels');
        // Layout-aware successor of channelCollisionDetection (layoutDrop.ts):
        // the sentinel still wins when the pointer is inside it.
        // A dragged category may also land beside an uncategorized top-level item.
        expect(src).toContain('collisionDetection={collisionDetection}');
        expect(src).toContain('makeLayoutCollisionDetection(id => topLeaves.has(id))');
    });

    it('saves through the layout endpoint and rolls back with a toast on refusal', () => {
        expect(src).toContain('/channel-layout`, layoutPatchBody(plan)');
        expect(src).toContain("Couldn't move that. It's back where it was.");
    });
});

describe('optimistic channel CRUD', () => {
    const dialog = read('./ChannelSettingsDialog.tsx');
    const list = read('./ServerChannelList.tsx');
    const dash = read('../Dashboard.tsx');

    it('only goes optimistic when no permission overrides ride along', () => {
        expect(dialog.match(/if \(optimism && !permsDirty\)/g)?.length).toBe(2); // create + edit
    });

    it('mints the channel key only after the server created the channel', () => {
        const create = dialog.slice(dialog.indexOf('if (optimism && !permsDirty)'));
        expect(create.indexOf('request.then')).toBeGreaterThan(-1);
        expect(create.indexOf('onCreated?.(created)')).toBeGreaterThan(create.indexOf('request.then'));
    });

    it('rolls back with a toast on refusal', () => {
        expect(dialog).toContain('optimism.dropPending(tempId)');
        expect(dialog).toContain('optimism.patch(ch.channel_id, prev)');
        expect(list).toContain("Couldn't delete #");
    });

    it('does not refetch the list itself on a local mutation: it waits for the echo', () => {
        expect(dash).toContain('onChannelsChanged={() => expectChannelsEcho(srv.server_id)}');
        expect(dash).not.toMatch(/onChannelsChanged=\{\(\) => \{\s*loadChannels\(srv\.server_id\)/);
    });
});
