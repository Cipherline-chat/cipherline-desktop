import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle, Info, X } from 'lucide-react';
import { ClButton } from '../components/cl';
import { readToastPref, toastDurationMs } from '../utils/a11y/toastDuration';
import { TOAST_RESUME_MIN_MS, onToastHold, toastsHeld } from '../utils/toastHold';
import * as i18n from '../i18n';

export type ToastKind = 'error' | 'warning' | 'info' | 'success';

export interface ToastInput {
    kind?: ToastKind;
    title?: string;
    message: React.ReactNode;
    /** Override the 4.5s default. Set to 0 to disable auto-dismiss. */
    durationMs?: number;
    /** One optional button. Clicking it dismisses the toast, then runs `onClick`. */
    action?: { label: string; onClick: () => void };
    /** Replaces the kind's stock icon (e.g. the Egg hunter tier badge). */
    icon?: React.ReactNode;
    /** Dedupe key. A push whose key matches a toast that is still on screen
     *  REPLACES that toast in place (new text, restarted countdown) instead of
     *  stacking a second one. Use it for a notice that a recurring condition can
     *  re-raise (e.g. "noise suppression unavailable"). */
    key?: string;
}

interface Toast extends Required<Pick<ToastInput, 'message'>> {
    id: string;
    kind: ToastKind;
    title?: string;
    action?: ToastInput['action'];
    icon?: React.ReactNode;
}

/** One toast's auto-dismiss countdown (pausable: utils/toastHold.ts). */
interface ToastTimer { left: number; startedAt: number; handle: number | null }

interface ToastContextValue {
    push: (t: ToastInput) => void;
    dismiss: (id: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

const NOOP_TOAST: ToastContextValue = { push: () => {}, dismiss: () => {} };

/** Safe no-op hook when used outside the provider (lets a component render without
 *  forcing every test to wrap itself). */
// eslint-disable-next-line react-refresh/only-export-components -- co-located helper export; splitting the file would only affect dev Fast Refresh, not runtime behaviour
export function useToast(): ToastContextValue {
    const ctx = useContext(ToastContext);
    return ctx ?? NOOP_TOAST;
}

const KIND_STYLES: Record<ToastKind, { ring: string; bar: string; icon: React.JSX.Element }> = {
    error:   { ring: 'ring-cl-flash/30',   bar: 'bg-cl-flash',   icon: <AlertCircle   size={18} className="text-cl-flash-text" /> },
    warning: { ring: 'ring-cl-glow/30',    bar: 'bg-cl-glow',    icon: <AlertTriangle size={18} className="text-cl-glow-text" /> },
    info:    { ring: 'ring-cl-lume/30',    bar: 'bg-cl-lume',    icon: <Info          size={18} className="text-cl-lume-text" /> },
    success: { ring: 'ring-cl-ok/30',      bar: 'bg-cl-ok',      icon: <CheckCircle   size={18} className="text-cl-ok-text" /> },
};

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const [toasts, setToasts] = useState<Toast[]>([]);
    const [closing, setClosing] = useState<Set<string>>(new Set());

    const timers = useRef(new Map<string, ToastTimer>());
    /** Dedupe key -> id of the live toast carrying it (see ToastInput.key). */
    const keyed = useRef(new Map<string, string>());

    const dismiss = useCallback((id: string) => {
        const t = timers.current.get(id);
        if (t?.handle != null) window.clearTimeout(t.handle);
        timers.current.delete(id);
        for (const [k, v] of keyed.current) if (v === id) keyed.current.delete(k);
        setClosing(prev => {
            if (prev.has(id)) return prev;
            const next = new Set(prev);
            next.add(id);
            return next;
        });
        // Wait for the exit animation before unmounting.
        window.setTimeout(() => {
            setToasts(prev => prev.filter(t => t.id !== id));
            setClosing(prev => { const next = new Set(prev); next.delete(id); return next; });
        }, 180);
    }, []);

    const startTimer = useCallback((id: string, t: ToastTimer) => {
        t.startedAt = Date.now();
        t.handle = window.setTimeout(() => { t.handle = null; dismiss(id); }, Math.max(0, t.left));
    }, [dismiss]);

    const push = useCallback((input: ToastInput) => {
        const existing = input.key ? keyed.current.get(input.key) : undefined;
        const id = existing ?? ((typeof crypto !== 'undefined' && 'randomUUID' in crypto)
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
            ? (crypto as any).randomUUID()
            : `toast-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
        const toast: Toast = {
            id,
            kind: input.kind ?? 'info',
            title: input.title,
            message: input.message,
            action: input.action,
            icon: input.icon,
        };
        if (input.key) keyed.current.set(input.key, id);
        if (existing) {
            // Replace in place and restart its countdown.
            const old = timers.current.get(id);
            if (old?.handle != null) window.clearTimeout(old.handle);
            timers.current.delete(id);
            setToasts(prev => prev.some(t => t.id === id) ? prev.map(t => (t.id === id ? toast : t)) : [...prev, toast]);
        } else {
            setToasts(prev => [...prev, toast]);
        }
        // Settings > Accessibility > Toast duration (Normal / Long / Until I close them).
        const dur = toastDurationMs(input.durationMs ?? 4500, readToastPref());
        if (dur > 0) {
            const t: ToastTimer = { left: dur, startedAt: 0, handle: null };
            timers.current.set(id, t);
            if (!toastsHeld()) startTimer(id, t);
        }
    }, [startTimer]);

    // A full-screen layer over the stack (utils/toastHold.ts) pauses every
    // countdown; on release each toast gets at least TOAST_RESUME_MIN_MS back.
    useEffect(() => onToastHold((held) => {
        for (const [id, t] of timers.current) {
            if (held) {
                if (t.handle !== null) {
                    window.clearTimeout(t.handle);
                    t.handle = null;
                    t.left -= Date.now() - t.startedAt;
                }
            } else if (t.handle === null) {
                t.left = Math.max(t.left, TOAST_RESUME_MIN_MS);
                startTimer(id, t);
            }
        }
    }), [startTimer]);

    // Stable for the provider's lifetime (both callbacks are): showing or
    // closing a toast must not re-render the ~90 components that can raise one.
    const value = useMemo<ToastContextValue>(() => ({ push, dismiss }), [push, dismiss]);

    return (
        <ToastContext.Provider value={value}>
            {children}
            {/* Stack — fixed to the bottom-right, above every modal z-index AND the
                full-screen moments (z 50000, styles/moments.css), so an unlock or badge toast
                that lands during a dimming moment stays readable; still below the system
                surfaces (screen-share picker 99999, update prompt, lock).
                Individual toasts own their pointer events so nothing steals clicks
                from the rest of the UI. */}
            <div className="fixed bottom-4 right-4 z-[60000] flex flex-col gap-2 pointer-events-none max-w-sm" data-mini-avoid="">
                {toasts.map(t => {
                    const style = KIND_STYLES[t.kind];
                    const isClosing = closing.has(t.id);
                    return (
                        <div
                            key={t.id}
                            className={`pointer-events-auto relative flex items-start gap-3 pl-4 pr-3 py-3 bg-cl-deep border border-white/[0.08] ring-1 ${style.ring} rounded-xl shadow-2xl overflow-hidden ${isClosing ? 'fade-rise-exit' : 'fade-rise-enter'}`}
                        >
                            {/* Accent stripe on the left */}
                            <span className={`absolute left-0 top-0 bottom-0 w-[3px] ${style.bar}`} />
                            <span className="shrink-0 mt-0.5">{t.icon ?? style.icon}</span>
                            <div className="flex-1 min-w-0">
                                {t.title && (
                                    <p className="text-[13px] font-semibold text-white leading-tight m-0">{t.title}</p>
                                )}
                                <p className={`text-[12px] text-cl-muted leading-snug m-0 ${t.title ? 'mt-0.5' : ''} whitespace-pre-wrap break-words`}>
                                    {t.message}
                                </p>
                                {t.action && (
                                    <div className="mt-2">
                                        <ClButton
                                            size="sm"
                                            variant="ghost"
                                            onClick={() => {
                                                const run = t.action!.onClick;
                                                dismiss(t.id);
                                                try { run(); } catch { /* the action's own failure must not break the toast stack */ }
                                            }}
                                        >
                                            {t.action.label}
                                        </ClButton>
                                    </div>
                                )}
                            </div>
                            <ClButton
                                icon
                                size="sm"
                                variant="ghost"
                                onClick={() => dismiss(t.id)}
                                tooltip={i18n.t('Dismiss')}
                            >
                                <X size={14} />
                            </ClButton>
                        </div>
                    );
                })}
            </div>
        </ToastContext.Provider>
    );
};
