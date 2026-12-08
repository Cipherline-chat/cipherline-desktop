import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { UnsavedChangesDialog } from '../components/primitives/UnsavedChangesDialog';
import { t } from '../i18n';

/**
 * ONE "you have unsaved changes" guard for every settings shell (Settings, Server Settings, the channel settings dialog).
 *
 * The shell owns a small registry of dirty SOURCES. Any pane, however deep, reports into it with `useUnsavedReport(dirty, { save })`
 * through `UnsavedChangesContext` (no prop drilling); the older prop style (`onDirtyChange` -> `setDirty`, `useReportDirty`) still works
 * and counts as one more source. The shell routes every way out - Escape, a click on the veil, the X, switching to another pane or tab,
 * navigating away - through `guard(action)`:
 *   - nothing dirty: the action runs at once;
 *   - something dirty: "You have unsaved changes" with Keep editing (focused, so Enter / Escape never lose work), Discard, and Save when
 *     exactly one dirty source can save itself in one step. Save runs it and only then continues; a failed save keeps the person editing.
 *
 * Render `dialog` once inside the shell (it portals to document.body) and wrap the panes in
 * `<UnsavedChangesContext.Provider value={guard.context}>`. While the dialog is open `confirmOpen` is true so the shell's own Escape
 * handling can step aside.
 */

export interface UnsavedSource {
    dirty: boolean;
    /** Save this source's edits in one step. Resolve false (or throw) when it did not save: the person keeps editing. */
    save?: () => Promise<boolean | void> | boolean | void;
    /** What is unsaved, in a few words ("Rules", "This automation"), listed in the prompt. */
    label?: string;
}

export interface UnsavedChangesApi {
    report: (key: string, source: UnsavedSource | null) => void;
    /** Run `action` now, or after the person chose Discard / Save. */
    guard: (action: () => void) => void;
}

export const UnsavedChangesContext = createContext<UnsavedChangesApi | null>(null);

const LEGACY_KEY = 'shell';

export function useUnsavedChangesGuard(what = 'Your changes') {
    const [sources, setSources] = useState<ReadonlyMap<string, UnsavedSource>>(() => new Map());
    const sourcesRef = useRef(sources);
    sourcesRef.current = sources;
    const [pending, setPending] = useState<{ action: () => void } | null>(null);
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);

    const report = useCallback((key: string, source: UnsavedSource | null) => {
        setSources(prev => {
            const cur = prev.get(key);
            if (!source || !source.dirty) {
                if (!cur) return prev;
                const next = new Map(prev); next.delete(key); return next;
            }
            if (cur && cur.dirty === source.dirty && cur.save === source.save && cur.label === source.label) return prev;
            const next = new Map(prev); next.set(key, source); return next;
        });
    }, []);
    /** The older single-flag API: one more source. */
    const setDirty = useCallback((dirty: boolean) => report(LEGACY_KEY, dirty ? { dirty: true } : null), [report]);

    const dirtyList = [...sources.values()].filter(s => s.dirty);
    const dirty = dirtyList.length > 0;

    const guard = useCallback((action: () => void) => {
        const list = [...sourcesRef.current.values()].filter(s => s.dirty);
        if (list.length === 0) { action(); return; }
        setSaveError(null);
        setPending({ action });
    }, []);

    const context = useMemo<UnsavedChangesApi>(() => ({ report, guard }), [report, guard]);

    const saveOne = dirtyList.length === 1 && dirtyList[0].save ? dirtyList[0] : null;
    const finish = (action: () => void) => { setSources(new Map()); setPending(null); action(); };
    const onSave = saveOne ? async () => {
        if (!pending || saving) return;
        setSaving(true); setSaveError(null);
        let ok = false;
        try { ok = (await saveOne.save!()) !== false; } catch { ok = false; }
        setSaving(false);
        if (ok) finish(pending.action);
        else setSaveError(t('That did not save. Your edits are still here.'));
    } : undefined;

    const labels = dirtyList.map(s => s.label).filter((l): l is string => !!l);
    const dialog = pending ? createPortal(
        <UnsavedChangesDialog
            what={what}
            labels={labels}
            saving={saving}
            error={saveError}
            onKeep={() => { if (!saving) setPending(null); }}
            onDiscard={() => finish(pending.action)}
            onSave={onSave}
        />,
        document.body,
    ) : null;

    return { dirty, setDirty, report, guard, context, confirmOpen: pending !== null, dialog };
}

/**
 * Pane-side, context style: report this pane's dirty flag (and how to save it) to the nearest settings shell. A no-op outside one.
 * Clears itself on unmount, so a pane that goes away never leaves a stale flag.
 */
export function useUnsavedReport(dirty: boolean, opts: { save?: UnsavedSource['save']; label?: string } = {}) {
    const ctx = useContext(UnsavedChangesContext);
    const key = useId();
    const saveRef = useRef(opts.save);
    useEffect(() => { saveRef.current = opts.save; });
    // A stable save wrapper, so a new closure every render does not churn the registry.
    const hasSave = !!opts.save;
    const save = useMemo(() => (hasSave ? () => saveRef.current?.() : undefined), [hasSave]);
    useEffect(() => { ctx?.report(key, dirty ? { dirty: true, save, label: opts.label } : null); }, [ctx, key, dirty, save, opts.label]);
    useEffect(() => () => { ctx?.report(key, null); }, [ctx, key]);
}

/** The guard of the nearest settings shell (to route an in-pane "leave" through it), or a pass-through outside one. */
export function useUnsavedGuardAction(): (action: () => void) => void {
    const ctx = useContext(UnsavedChangesContext);
    return ctx ? ctx.guard : runNow;
}
const runNow = (action: () => void) => action();

/**
 * Pane-side, prop style: pushes a computed dirty flag to the parent whenever it changes, and clears it on unmount so a pane that goes
 * away (after a confirmed discard, or a save that closes it) never leaves a stale flag.
 */
export function useReportDirty(dirty: boolean, onDirtyChange?: (dirty: boolean) => void) {
    const cb = useRef(onDirtyChange);
    useEffect(() => { cb.current = onDirtyChange; });
    useEffect(() => { cb.current?.(dirty); }, [dirty]);
    useEffect(() => () => { cb.current?.(false); }, []);
}

