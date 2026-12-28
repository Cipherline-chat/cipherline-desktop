/**
 * The calls side's layout and its drags (a Calls channel, a divider, a Calls
 * category), for the right panel and the channel list's Calls block.
 *
 * Holds the server's rows, optimistic until the next answer, and hands out the
 * groups to draw. Where things may go and what is written is decided by the
 * pure callsSplit.ts; dragging a PERSON between calls is not here (moveDrag.ts).
 */
import { useCallback, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import type { CategoryInfo, ChannelInfo, DividerInfo } from '../../hooks/useServers';
import { apiUrl } from '../../utils/apiPath';
import { buildChannelTree } from './channelTree';
import {
    CALLS_CATEGORY_PREFIX, CALLS_CHANNEL_PREFIX, callsDropSpot, callsLeafKey, planCallsCategoryMove, planCallsMove, previewCallsMove, splitLayout,
    type CallsDropSpot, type CallsGroup, type CallsMovePlan, type CallsRows,
} from './callsSplit';
import { callMoveQuestion } from './callMoveCheck';
import { CALLS_TOP_END_ID } from './callsDividers';
import type { useCallsDividers } from './useCallsDividers';
import * as i18n from '../../i18n';

/** Rows that follow the props, and hold what a write just changed until the next answer. */
function useLocalRows<T>(fromProps: T) {
    const [local, setLocal] = useState(fromProps);
    const [synced, setSynced] = useState(fromProps);
    if (fromProps !== synced) { setSynced(fromProps); setLocal(fromProps); }
    return [local, setLocal] as const;
}

export function useCallsReorder(o: {
    serverId: string;
    token: string | null;
    channels: ChannelInfo[];
    categories: CategoryInfo[];
    dividers: ReturnType<typeof useCallsDividers>;
    canManage: boolean;
    onApplyChannels?: (update: (list: ChannelInfo[]) => ChannelInfo[]) => void;
    onApplyDividers?: (update: (list: DividerInfo[]) => DividerInfo[]) => void;
    onChanged?: () => void;
    toast: { push: (t: { kind: 'error'; message: string }) => void };
}) {
    const { serverId, token, dividers, canManage, onApplyChannels, onApplyDividers, onChanged, toast } = o;
    const [channels, setChannels] = useLocalRows(o.channels);
    const [categories, setCategories] = useLocalRows(o.categories);
    const { dividers: dividerRows, setLocal: setDividers } = dividers;
    const rows = useMemo<CallsRows>(() => ({ channels, categories, dividers: dividerRows }), [channels, categories, dividerRows]);
    const stored = useMemo(() => splitLayout(buildChannelTree(rows.channels, rows.categories, rows.dividers)).calls, [rows]);

    const [activeId, setActiveId] = useState<string | null>(null);
    const [overId, setOverId] = useState<string | null>(null);
    const [spot, setSpot] = useState<CallsDropSpot | null>(null);
    const groups = useMemo<CallsGroup[]>(() => (activeId && spot ? previewCallsMove(stored, activeId, spot) : stored), [stored, activeId, spot]);

    /** A call that goes to another category follows that category's permissions: asked first when it opens or closes it for somebody. */
    const [moveAsk, setMoveAsk] = useState<{ title: string; lines: string[]; confirm: () => void; cancel: () => void } | null>(null);
    const asking = useRef(0);

    const show = useCallback((r: CallsRows) => { setChannels(r.channels); setCategories(r.categories); setDividers(r.dividers); }, [setChannels, setCategories, setDividers]);
    const auth = useMemo(() => ({ headers: { Authorization: `Bearer ${token}` } }), [token]);
    const failed = useCallback((before: CallsRows) => {
        show(before);
        toast.push({ kind: 'error', message: i18n.t('Couldn\'t move that. It\'s back where it was.') });
    }, [show, toast]);

    const send = useCallback((plan: CallsMovePlan, before: CallsRows) => {
        axios.patch(apiUrl`/servers/${serverId}/channel-layout`, { containers: plan.containers }, auth)
            .then(() => {
                // Keep the parent's rows (and cache) in step until the echo lands.
                const ch = new Map(plan.rows.channels.map(c => [c.channel_id, c])), dv = new Map(plan.rows.dividers.map(d => [d.divider_id, d]));
                onApplyChannels?.(list => list.map(c => { const m = ch.get(c.channel_id); return m ? { ...c, parent_category_id: m.parent_category_id, position: m.position } : c; }));
                onApplyDividers?.(list => list.map(d => { const m = dv.get(d.divider_id); return m ? { ...d, parent_category_id: m.parent_category_id, position: m.position, list_kind: m.list_kind } : d; }));
                onChanged?.();
            })
            .catch(() => failed(before));
    }, [serverId, auth, onApplyChannels, onApplyDividers, onChanged, failed]);

    const start = useCallback((id: string) => { setActiveId(id); setOverId(null); setSpot(null); }, []);
    const stop = useCallback(() => { setActiveId(null); setOverId(null); setSpot(null); }, []);

    /** The row's spot for what is under the pointer. Over itself, it is where it is shown: the end of the group it moved to. */
    const spotFor = (id: string, over: string): CallsDropSpot | null => (over === id ? spot && { ...spot, over: null } : callsDropSpot(stored, id, over, CALLS_TOP_END_ID));

    const over = (id: string, target: string | null) => {
        setOverId(target);
        if (!canManage || id.startsWith(CALLS_CATEGORY_PREFIX)) return;
        // Between two targets the row stays where it was shown last.
        if (target !== null) setSpot(spotFor(id, target));
    };

    const drop = (id: string, target: string | null) => {
        const to = target === null || !canManage ? null : id.startsWith(CALLS_CATEGORY_PREFIX) ? null : spotFor(id, target);
        stop();
        if (target === null || !canManage) return;
        const before = rows;

        if (id.startsWith(CALLS_CATEGORY_PREFIX)) {
            const onto = target.startsWith(CALLS_CATEGORY_PREFIX) ? target.slice(CALLS_CATEGORY_PREFIX.length)
                : stored.find(g => g.items.some(i => callsLeafKey(i) === target))?.container;
            const plan = onto ? planCallsCategoryMove(rows, id.slice(CALLS_CATEGORY_PREFIX.length), onto) : null;
            if (!plan) return;
            setCategories(plan.categories);
            axios.patch(apiUrl`/servers/${serverId}/categories/reorder`, { category_ids: plan.category_ids }, auth)
                .then(() => onChanged?.())
                .catch(() => failed(before));
            return;
        }

        if (!to) return;
        const container = stored.find(g => g.key === to.group)?.container ?? null;
        const plan = planCallsMove(rows, id, container, to.over);
        if (!plan) return;
        show(plan.rows);
        const call = id.startsWith(CALLS_CHANNEL_PREFIX) ? before.channels.find(c => `${CALLS_CHANNEL_PREFIX}${c.channel_id}` === id) : undefined;
        if (!call || !token || (call.parent_category_id ?? null) === container) { send(plan, before); return; }
        const turn = ++asking.current;
        void callMoveQuestion({ serverId, token, ch: call, to: container, categories: before.categories }).then(q => {
            if (!q || turn !== asking.current) { send(plan, before); return; }
            setMoveAsk({ ...q, confirm: () => { setMoveAsk(null); send(plan, before); }, cancel: () => { setMoveAsk(null); show(before); } });
        });
    };

    /** The line that shows where the dragged row lands, on the row `key` of `keys`. */
    const dropLine = (key: string, keys: readonly string[]): 'top' | 'bottom' | null => {
        if (!activeId || overId !== key || activeId === key) return null;
        const from = keys.indexOf(activeId), at = keys.indexOf(key);
        if (at < 0) return null;
        return from === -1 || from < at ? 'bottom' : 'top';
    };

    return { rows, groups, activeId, overId, dropLine, start, over, drop, cancel: stop, moveAsk };
}
