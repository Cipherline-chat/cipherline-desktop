/**
 * Stands in for src/contexts/ToastContext.tsx: the same `useToast().push`, drawn for a phone (bottom of the screen, tap to dismiss).
 * The computer's one is built from Tailwind classes and desktop-only timing settings.
 */
import React, { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';

export type ToastKind = 'error' | 'warning' | 'info' | 'success';
export interface ToastInput { kind?: ToastKind; message: React.ReactNode; durationMs?: number; key?: string }
interface ToastContextValue { push: (t: ToastInput) => void; dismiss: (id: string) => void }

const Context = createContext<ToastContextValue>({ push: () => {}, dismiss: () => {} });

// eslint-disable-next-line react-refresh/only-export-components -- the same pair the computer's module exports
export function useToast(): ToastContextValue {
    return useContext(Context);
}

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const [list, setList] = useState<Array<ToastInput & { id: string }>>([]);
    const seq = useRef(0);
    const dismiss = useCallback((id: string) => setList(l => l.filter(x => x.id !== id)), []);
    const push = useCallback((t: ToastInput) => {
        const id = t.key ?? `t${++seq.current}`;
        setList(l => [...l.filter(x => x.id !== id), { ...t, id }].slice(-3));
        const ms = t.durationMs ?? 5000;
        if (ms > 0) window.setTimeout(() => dismiss(id), ms);
    }, [dismiss]);
    const value = useMemo(() => ({ push, dismiss }), [push, dismiss]);
    return (
        <Context.Provider value={value}>
            {children}
            <div className="ph-toasts" aria-live="polite">
                {list.map(t => (
                    <button key={t.id} type="button" className={`ph-toast is-${t.kind ?? 'info'}`} role={t.kind === 'error' ? 'alert' : 'status'} onClick={() => dismiss(t.id)}>{t.message}</button>
                ))}
            </div>
        </Context.Provider>
    );
};
