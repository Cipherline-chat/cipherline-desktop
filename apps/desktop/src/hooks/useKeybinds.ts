import secureLocalStore from '../utils/secureLocalStore';
import { readGlobalShortcutStatus, type GlobalShortcutStatus } from '../utils/globalShortcutNotice';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { holdComboAsKeybind, holdTokenLabel } from '../utils/holdKeys';
import { t } from '../i18n';

// ── Bindable actions ──────────────────────────────────────────────────────────

export type BindableAction =
    | 'toggle-mute'
    | 'toggle-deafen'
    | 'toggle-camera'
    | 'toggle-screenshare'
    | 'leave-call'
    | 'quick-screenshare'
    | 'lock-screen'
    | 'open-settings'
    | 'close-panel'
    | 'focus-chat-input'
    | 'toggle-gif-picker'
    | 'toggle-emoji-picker'
    | 'approve-annotation-request'
    | 'decline-annotation-request';

export type ActionCategory = 'controls' | 'annotation' | 'navigation';

export interface ActionMeta {
    id: BindableAction;
    label: string;
    category: ActionCategory;
    description: string;
    /** If true, this shortcut fires even when Cipherline is not focused (Electron globalShortcut). */
    global: boolean;
    /**
     * Only registered with the OS while the app says it is ARMED (see
     * buildGlobalShortcutMap). For a shortcut that is only meaningful for a
     * moment - answering a request to draw - so the combo is not taken from
     * every other app the rest of the time.
     */
    armedOnly?: boolean;
}

export const ACTIONS: ActionMeta[] = [
    // Controls — global shortcuts (work even when Cipherline is not focused)
    { id: 'toggle-mute',        get label() { return t('Mute / Unmute'); },            category: 'controls', get description() { return t('Toggle your microphone'); },                        global: true },
    { id: 'toggle-deafen',      get label() { return t('Deafen / Undeafen'); },       category: 'controls', get description() { return t('Toggle deafen (mutes audio from others)'); },       global: true },
    { id: 'toggle-camera',      get label() { return t('Camera On / Off'); },          category: 'controls', get description() { return t('Toggle your camera (during a call)'); },                          global: true },
    { id: 'toggle-screenshare', get label() { return t('Screen Share'); },             category: 'controls', get description() { return t('Open the screen share picker'); },                  global: true },
    { id: 'leave-call',         get label() { return t('Leave Call'); },               category: 'controls', get description() { return t('Leave the current call'); },                        global: true },
    { id: 'quick-screenshare',  get label() { return t('Quick Screen Share'); },       category: 'controls', get description() { return t('Share the active window with audio (default quality)'); }, global: true },
    { id: 'lock-screen',       get label() { return t('Lock Cipherline'); },          category: 'controls', get description() { return t('Instantly lock the app (requires your PIN to reopen)'); }, global: true },
    // Drawing requests — global, but only registered while someone is waiting on an answer
    { id: 'approve-annotation-request', get label() { return t('Allow drawing request'); },   category: 'annotation', get description() { return t('Allow the oldest waiting request to draw on your screen or video. Only works while someone is asking to draw on your share'); }, global: true, armedOnly: true },
    { id: 'decline-annotation-request', get label() { return t('Decline drawing request'); }, category: 'annotation', get description() { return t('Decline the oldest waiting request to draw. Only works while someone is asking to draw on your share'); }, global: true, armedOnly: true },
    // Navigation — local shortcuts (only when Cipherline is focused)
    { id: 'open-settings',      get label() { return t('Open Settings'); },            category: 'navigation', get description() { return t('Open the settings panel'); },                     global: false },
    { id: 'close-panel',        get label() { return t('Close / Go Back'); },          category: 'navigation', get description() { return t('Close the current modal or panel (Escape)'); },   global: false },
    { id: 'focus-chat-input',   get label() { return t('Focus Chat Input'); },         category: 'navigation', get description() { return t('Focus the message input box'); },                 global: false },
    { id: 'toggle-gif-picker',  get label() { return t('GIF Picker'); },               category: 'navigation', get description() { return t('Open or close the GIF picker'); },               global: false },
    { id: 'toggle-emoji-picker', get label() { return t('Emoji Picker'); },            category: 'navigation', get description() { return t('Open or close the emoji picker'); },             global: false },
];

export const ACTION_CATEGORIES: { id: ActionCategory; label: string; hint: string }[] = [
    { id: 'controls',   get label() { return t('Controls'); },   get hint() { return t('Work even when Cipherline is in the background'); } },
    { id: 'annotation', get label() { return t('Drawing requests'); }, get hint() { return t('Work even when Cipherline is in the background, but only while someone is asking to draw on your share. The keys are left alone the rest of the time.'); } },
    { id: 'navigation', get label() { return t('Navigation'); },  get hint() { return t('Only work when Cipherline is focused'); } },
];

/** Set of action IDs that should be registered as Electron global shortcuts. */
export const GLOBAL_ACTIONS = new Set<BindableAction>(
    ACTIONS.filter(a => a.global).map(a => a.id),
);

/** Global actions that are registered only while armed. */
export const ARMED_ONLY_ACTIONS = new Set<BindableAction>(
    ACTIONS.filter(a => a.global && a.armedOnly).map(a => a.id),
);

/** The two drawing-request actions, armed together while a request is waiting. */
export const ANNOTATION_REQUEST_ACTIONS: readonly BindableAction[] = ['approve-annotation-request', 'decline-annotation-request'];

// ── Key combo representation ──────────────────────────────────────────────────

/** A key combo is stored as a sorted, lowercase string like "ctrl+shift+m" */
export type KeyCombo = string;

export type KeybindMap = Partial<Record<BindableAction, KeyCombo>>;

const STORAGE_KEY = 'cipherline_keybinds';

const DEFAULT_KEYBINDS: KeybindMap = {
    'toggle-mute':        'ctrl+shift+m',
    'toggle-deafen':      'ctrl+shift+d',
    // Not Ctrl+Shift+V: as a GLOBAL shortcut it took "paste as plain text" away from every other app
    // while Cipherline ran (browsers, editors, terminals). See migrateCameraKeybind.
    'toggle-camera':      'ctrl+shift+f10',
    // Not Ctrl+Shift+S: as a GLOBAL shortcut it took "Save As" away from every
    // other app (and AMD's overlay) while Cipherline ran. See migrateKeybinds.
    'toggle-screenshare': 'ctrl+shift+f9',
    'leave-call':         'ctrl+shift+h',
    'quick-screenshare':  'ctrl+shift+q',
    'lock-screen':        'ctrl+shift+l',
    'open-settings':      'ctrl+,',
    'close-panel':        'escape',
    'focus-chat-input':   'ctrl+l',
    'toggle-gif-picker':  'ctrl+shift+g',
    'toggle-emoji-picker': 'ctrl+.',
    // Ctrl+Shift like every other global default (games rarely bind three-key
    // chords; plain letters and F-keys are exactly what they DO bind), Y for
    // "yes", and clear of the combos already taken above and of the usual
    // overlay hotkeys (Steam Shift+Tab, GeForce Alt+Z / Alt+F*, AMD
    // Ctrl+Shift+S/R/E/O/X, Xbox Game Bar Win+*). It is also only registered
    // while a request is actually waiting. Decline is unbound by default:
    // a second reserved chord costs more than letting a request lapse does.
    'approve-annotation-request': 'ctrl+shift+y',
};

// ── Utilities ─────────────────────────────────────────────────────────────────

/** Convert a raw KeyboardEvent into a normalised combo string. */
export function eventToCombo(e: KeyboardEvent): KeyCombo {
    const parts: string[] = [];
    if (e.ctrlKey || e.metaKey) parts.push('ctrl');
    if (e.altKey)              parts.push('alt');
    if (e.shiftKey)            parts.push('shift');

    // Normalise the actual key
    let key = e.key.toLowerCase();
    // Don't double-add modifier-only presses
    if (['control', 'meta', 'alt', 'shift'].includes(key)) return parts.join('+');
    // Normalise common aliases
    if (key === ' ') key = 'space';
    if (key === ',') key = ',';
    parts.push(key);
    return parts.join('+');
}

/** Pretty-print a combo for display. */
export function formatCombo(combo: KeyCombo): string {
    if (!combo) return t('None');
    return combo
        .split('+')
        .map(part => {
            switch (part) {
                case 'ctrl':  return navigator.platform.includes('Mac') ? '⌘' : 'Ctrl';
                case 'alt':   return navigator.platform.includes('Mac') ? '⌥' : 'Alt';
                case 'shift': return 'Shift';
                case 'escape': return 'Esc';
                case 'space': return 'Space';
                case 'arrowup': return '↑';
                case 'arrowdown': return '↓';
                case 'arrowleft': return '←';
                case 'arrowright': return '→';
                default: {
                    // Hold keys (push-to-talk) are stored by physical key / mouse button: "numpad1", "mouse4", "altright".
                    const hold = holdTokenLabel(part);
                    if (hold) return hold;
                    return part.length === 1 ? part.toUpperCase() : part.charAt(0).toUpperCase() + part.slice(1);
                }
            }
        })
        .join(' + ');
}

/**
 * Convert our internal combo string to an Electron accelerator string.
 * e.g. "ctrl+shift+m" → "CmdOrCtrl+Shift+M"
 */
export function comboToAccelerator(combo: KeyCombo): string {
    return combo
        .split('+')
        .map(part => {
            switch (part) {
                case 'ctrl':  return 'CmdOrCtrl';
                case 'alt':   return 'Alt';
                case 'shift': return 'Shift';
                case 'escape': return 'Escape';
                case 'space': return 'Space';
                case 'arrowup': return 'Up';
                case 'arrowdown': return 'Down';
                case 'arrowleft': return 'Left';
                case 'arrowright': return 'Right';
                case ',':     return ',';
                case '.':     return '.';
                default:      return part.toUpperCase();
            }
        })
        .join('+');
}

// ── Hook ──────────────────────────────────────────────────────────────────────

/** Explicitly unbound. Persisted as '' (not by deleting the key) so a cleared
 *  binding survives a restart instead of the default merging back in. */
export const UNBOUND: KeyCombo = '';

const KNOWN_ACTIONS = new Set<string>(ACTIONS.map(a => a.id));

/**
 * Saved binds over the defaults. A saved key - including an explicit UNBOUND -
 * always wins. A default only fills an action the user has never saved, and
 * never onto a combo the user already uses for something else: that is how a
 * newly added action's default (an existing user's first launch after it
 * ships) is kept from silently colliding with a combo they chose themselves.
 */
export function mergeKeybinds(saved: unknown, defaults: KeybindMap = DEFAULT_KEYBINDS): KeybindMap {
    const out: KeybindMap = {};
    const taken = new Set<string>();
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
        for (const [action, combo] of Object.entries(saved as Record<string, unknown>)) {
            if (!KNOWN_ACTIONS.has(action) || typeof combo !== 'string') continue;
            out[action as BindableAction] = combo;
            if (combo) taken.add(combo);
        }
    }
    for (const [action, combo] of Object.entries(defaults) as [BindableAction, KeyCombo | undefined][]) {
        if (action in out || !combo || taken.has(combo)) continue;
        out[action] = combo;
        taken.add(combo);
    }
    return out;
}

const MIGRATION_KEY = 'cipherline_keybinds_migrated_v1';
/** Exported for the backup vault, which carries the marker with the binds it describes (utils/crypto.ts). */
export const KEYBINDS_MIGRATION_KEY = MIGRATION_KEY;

/**
 * One-time fixes to SAVED binds. The whole map is persisted, so a changed
 * default never reaches an existing user on its own. v1: Screen Share's old
 * default Ctrl+Shift+S (a global shortcut that swallowed "Save As" in every
 * app) moves to the new default, unless that combo is already in use. Runs
 * once per account; a user who re-binds Ctrl+Shift+S afterwards keeps it.
 */
export function migrateKeybinds(saved: unknown, alreadyMigrated: boolean): unknown {
    if (alreadyMigrated || !saved || typeof saved !== 'object' || Array.isArray(saved)) return saved;
    const out = { ...(saved as Record<string, unknown>) };
    const next = DEFAULT_KEYBINDS['toggle-screenshare']!;
    if (out['toggle-screenshare'] === 'ctrl+shift+s') {
        const taken = Object.entries(out).some(([a, c]) => a !== 'toggle-screenshare' && c === next);
        out['toggle-screenshare'] = taken ? UNBOUND : next;
    }
    return out;
}

const CAMERA_MIGRATION_KEY = 'cipherline_keybinds_migrated_v2';
/** The camera's new default first, then fallbacks for a user who already uses it for something else. */
const CAMERA_MIGRATION_CANDIDATES: readonly string[] = ['ctrl+shift+f10', 'ctrl+shift+f11', 'ctrl+shift+f8', 'ctrl+alt+f10'];

/**
 * v2, the same fix for the camera: its old default Ctrl+Shift+V (a global shortcut that took "paste as
 * plain text" from every other app) moves to the new default, unless that combo is already in use.
 * Once per account; a user who re-binds Ctrl+Shift+V afterwards keeps it.
 */
export function migrateCameraKeybind(saved: unknown, alreadyMigrated: boolean): unknown {
    if (alreadyMigrated || !saved || typeof saved !== 'object' || Array.isArray(saved)) return saved;
    const out = { ...(saved as Record<string, unknown>) };
    if (out['toggle-camera'] === 'ctrl+shift+v') {
        // The new default, else the next free one of a short list: leaving the user with NO camera key
        // (and nothing saying so) is the worst outcome, so UNBOUND is only the last resort.
        const inUse = new Set(Object.entries(out).filter(([a]) => a !== 'toggle-camera').map(([, c]) => c));
        out['toggle-camera'] = CAMERA_MIGRATION_CANDIDATES.find(c => !inUse.has(c)) ?? UNBOUND;
    }
    return out;
}

/**
 * Global actions the user has NO combo for (cleared, or a migration that found the new default taken).
 * Armed-only actions are left out: unbound-until-armed is their normal state. For the diagnostic
 * report, so "the key does nothing" can be told from "there is no key".
 */
export function unboundGlobalActions(binds: KeybindMap): BindableAction[] {
    return ACTIONS.filter(a => a.global && !a.armedOnly && !binds[a.id]).map(a => a.id);
}

/** The saved (or default) binds as the keybinds hook would load them. */
export function readKeybindsSnapshot(): KeybindMap {
    return loadKeybinds();
}

function loadKeybinds(): KeybindMap {
    try {
        const raw = secureLocalStore.getItem(STORAGE_KEY);
        if (!raw) {
            // Nothing saved yet: the defaults ARE the current ones, so there is nothing to migrate. Mark it done, or the
            // first launch after the user saves a combo that happens to be an OLD default (Ctrl+Shift+V) rewrites it.
            try {
                secureLocalStore.setItem(MIGRATION_KEY, '1');
                secureLocalStore.setItem(CAMERA_MIGRATION_KEY, '1');
            } catch { /* best-effort */ }
            return { ...DEFAULT_KEYBINDS };
        }
        const migrated = secureLocalStore.getItem(MIGRATION_KEY) === '1';
        const cameraMigrated = secureLocalStore.getItem(CAMERA_MIGRATION_KEY) === '1';
        const merged = mergeKeybinds(migrateCameraKeybind(migrateKeybinds(JSON.parse(raw), migrated), cameraMigrated));
        if (!migrated) {
            try { secureLocalStore.setItem(MIGRATION_KEY, '1'); } catch { /* retried next launch; the fix is idempotent for the old default */ }
        }
        if (!cameraMigrated) {
            try { secureLocalStore.setItem(CAMERA_MIGRATION_KEY, '1'); } catch { /* retried next launch; idempotent for the old default */ }
        }
        return merged;
    } catch {
        return { ...DEFAULT_KEYBINDS };
    }
}

/**
 * The { accelerator: actionId } map handed to the main process. Every bound
 * global action, except that an `armedOnly` action is included only while it
 * is in `armed` - which is what registers it when the first request arrives
 * and unregisters it when none remain (the main process replaces its whole
 * registration set on every sync).
 */
export function buildGlobalShortcutMap(binds: KeybindMap, armed: ReadonlySet<BindableAction>): Record<string, string> {
    const map: Record<string, string> = {};
    for (const [action, combo] of Object.entries(binds) as [BindableAction, KeyCombo | undefined][]) {
        if (!combo || !GLOBAL_ACTIONS.has(action)) continue;
        if (ARMED_ONLY_ACTIONS.has(action) && !armed.has(action)) continue;
        map[comboToAccelerator(combo)] = action;
    }
    return map;
}

/**
 * Which drawing-request actions to arm. Nothing unless a request is waiting,
 * an action must actually be bound, and never a combo that is the user's
 * push-to-talk key: an OS-level registration would swallow that key before the
 * window's own push-to-talk listener ever saw it.
 */
export function armedAnnotationActions(
    binds: KeybindMap,
    pending: boolean,
    pushToTalkKey?: string | null,
): Set<BindableAction> {
    const out = new Set<BindableAction>();
    if (!pending) return out;
    // The push-to-talk key may be stored by physical key ("ctrl+shift+keyy"): compare in the keybinds' spelling.
    const ptt = pushToTalkKey ? holdComboAsKeybind(pushToTalkKey) : null;
    for (const action of ANNOTATION_REQUEST_ACTIONS) {
        const combo = binds[action];
        if (!combo) continue;
        if (ptt && combo === ptt) continue;
        out.add(action);
    }
    return out;
}

export interface UseKeybindsOptions {
    /** A drawing request is waiting on us (arms the drawing-request actions). */
    annotationRequestPending?: boolean;
    /** The push-to-talk combo while push-to-talk is on, else null. */
    pushToTalkKey?: string | null;
}

export function useKeybinds(opts: UseKeybindsOptions = {}) {
    const [binds, setBinds] = useState<KeybindMap>(loadKeybinds);
    const pending = !!opts.annotationRequestPending;
    const pttKey = opts.pushToTalkKey ?? null;
    const armed = useMemo(() => armedAnnotationActions(binds, pending, pttKey), [binds, pending, pttKey]);
    // Global-category actions whose OS-level registration failed (e.g.
    // unsupported under Wayland, or the combo is already grabbed by another
    // app). useGlobalKeybindListener falls back to a focused-window-only
    // local listener for these instead of going silent.
    const [failedGlobalActions, setFailedGlobalActions] = useState<Set<BindableAction>>(new Set());
    // How system-wide keys can reach us on this session (null until main answers).
    const [globalShortcutStatus, setGlobalShortcutStatus] = useState<GlobalShortcutStatus | null>(null);

    // Persist to localStorage
    useEffect(() => {
        try { secureLocalStore.setItem(STORAGE_KEY, JSON.stringify(binds)); } catch { /* persisting a UI preference is best-effort; a failed write must not break the UI */ }
    }, [binds]);

    // Sync global shortcuts to the Electron main process whenever binds change.
    // Sends a map of { accelerator: actionId } for all global-category actions.
    // Keyed on the armed set's CONTENT, so arming re-syncs exactly when what
    // is armed changes (first request arrives / last one goes), and only then.
    const armedKey = [...armed].sort().join(',');
    // Main answers syncs asynchronously (its KDE half awaits D-Bus), and arming
    // makes back-to-back syncs normal: only the latest reply may set state.
    const syncSeqRef = useRef(0);
    useEffect(() => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- window.electronAPI members are optional/version-dependent and not all declared on the typed bridge
        const api = (window as any).electronAPI;
        if (!api?.syncGlobalShortcuts) return;

        const armedNow = new Set((armedKey ? armedKey.split(',') : []) as BindableAction[]);
        const globalMap = buildGlobalShortcutMap(binds, armedNow);
        // Wayland portal: one stable set with the drawing-request pair always in,
        // so a draw request never re-asks the desktop (main uses it only there).
        const portalMap = buildGlobalShortcutMap(binds, armedAnnotationActions(binds, true, pttKey));
        const seq = ++syncSeqRef.current;
        api.syncGlobalShortcuts(globalMap, portalMap).then((result: { failed?: string[]; status?: unknown } | void) => {
            if (seq !== syncSeqRef.current) return;
            setGlobalShortcutStatus(readGlobalShortcutStatus(result && result.status));
            setFailedGlobalActions(new Set((result?.failed ?? []) as BindableAction[]));
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
        }).catch((e: any) => {
            if (seq !== syncSeqRef.current) return;
            console.warn('[keybinds] Failed to sync global shortcuts:', e);
            // Unknown state — assume every global action needs the local fallback.
            setFailedGlobalActions(new Set(Object.values(globalMap) as BindableAction[]));
        });
    }, [binds, armedKey, pttKey]);

    const setBind = useCallback((action: BindableAction, combo: KeyCombo | null) => {
        setBinds(prev => {
            const next = { ...prev };
            if (combo === null || combo === '') {
                next[action] = UNBOUND;
            } else {
                // Move the combo off any other action that currently uses it
                // (one combo, one action). That action is now explicitly
                // unbound, so its default cannot merge back onto the same
                // combo after a restart.
                for (const key of Object.keys(next) as BindableAction[]) {
                    if (key !== action && next[key] === combo) next[key] = UNBOUND;
                }
                next[action] = combo;
            }
            return next;
        });
    }, []);

    const resetAll = useCallback(() => {
        setBinds({ ...DEFAULT_KEYBINDS });
    }, []);

    const resetOne = useCallback((action: BindableAction) => {
        setBinds(prev => {
            const next = { ...prev };
            const combo = DEFAULT_KEYBINDS[action];
            if (!combo) { delete next[action]; return next; }
            // Same one-combo-one-action rule as setBind: the default may have
            // been reassigned to another action since.
            for (const key of Object.keys(next) as BindableAction[]) {
                if (key !== action && next[key] === combo) next[key] = UNBOUND;
            }
            next[action] = combo;
            return next;
        });
    }, []);

    /** Reverse lookup: combo → action */
    const comboToAction = useMemo(() => {
        const map = new Map<KeyCombo, BindableAction>();
        for (const [action, combo] of Object.entries(binds)) {
            if (combo) map.set(combo, action as BindableAction);
        }
        return map;
    }, [binds]);

    return useMemo(() => ({
        binds,
        setBind,
        resetAll,
        resetOne,
        comboToAction,
        defaults: DEFAULT_KEYBINDS,
        failedGlobalActions,
        globalShortcutStatus,
        /** Armed-only actions currently registered (see armedAnnotationActions). */
        armed,
    }), [binds, setBind, resetAll, resetOne, comboToAction, failedGlobalActions, globalShortcutStatus, armed]);
}

export type KeybindHook = ReturnType<typeof useKeybinds>;
