import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check } from 'lucide-react';
import { useEscape } from '../../hooks/useEscape';
import { useDismissOnOutsideClick } from '../../hooks/useDismissOnOutsideClick';
import { computeMenuPlacement, type MenuPlacement } from './anchoredPlacement';
import { nextMenuIndex } from './menuNav';
import '../../styles/mod-kit.css';

/**
 * Anchored menu / popover. The ONE place menu placement lives (docs/design/moderation-ux/SPEC.md 2.2):
 * portaled to <body> so no scroll container clips it, below the trigger with a 6 px gap, left-aligned by
 * default and END-aligned for triggers in the right half of a row, flips above when it does not fit,
 * clamps 8 px inside the window and scrolls internally. Keyboard: arrows / Home / End move, Esc closes and
 * returns focus to the trigger, Tab closes.
 *
 * Content is anything; rows that should take part in arrow navigation are `ClMenuItem`s (they carry
 * `data-mk-item`). `ClSelect` keeps its own (already portaled) menu; this is for filter lists, action menus
 * and small popovers.
 */
interface ClMenuProps {
    open: boolean;
    onClose: () => void;
    /** The trigger. The menu is positioned against it and focus returns to it on close. */
    anchorRef: React.RefObject<HTMLElement | null>;
    align?: 'start' | 'end';
    /** `menu` (actions) or `listbox` (a choice). Sets the container role. */
    role?: 'menu' | 'listbox' | 'dialog';
    label: string;
    /** Focus the first item on open (keyboard-opened menus); the search field takes over when it autofocuses. */
    focusFirst?: boolean;
    contentWidth?: number;
    maxWidth?: number;
    className?: string;
    children: React.ReactNode;
}

export const ClMenu: React.FC<ClMenuProps> = ({
    open, onClose, anchorRef, align = 'start', role = 'menu', label, focusFirst, contentWidth, maxWidth, className, children,
}) => {
    const menuRef = useRef<HTMLDivElement>(null);
    const [place, setPlace] = useState<MenuPlacement | null>(null);
    const [z, setZ] = useState(9999);

    const measure = useCallback(() => {
        const a = anchorRef.current;
        const m = menuRef.current;
        if (!a || !m) return;
        const r = a.getBoundingClientRect();
        // scrollHeight ignores the inline max-height cap, so the natural height is always known.
        const next = computeMenuPlacement(
            r, m.scrollHeight + 2, { width: window.innerWidth, height: window.innerHeight },
            { align, contentWidth, maxWidth },
        );
        setPlace(prev => (prev && prev.left === next.left && prev.top === next.top && prev.bottom === next.bottom
            && prev.maxHeight === next.maxHeight && prev.openUp === next.openUp && prev.width === next.width ? prev : next));
        // Above whatever modal is open (modals pick their own z-index; see ClSelect).
        let maxZ = 9999;
        document.querySelectorAll<HTMLElement>('.mod.open').forEach(el => {
            const v = parseInt(getComputedStyle(el).zIndex, 10);
            if (!Number.isNaN(v) && v > maxZ) maxZ = v;
        });
        setZ(maxZ + 1);
    }, [anchorRef, align, contentWidth, maxWidth]);

    useLayoutEffect(() => { if (open) measure(); }, [open, measure, children]);

    useEffect(() => {
        if (!open) return;
        window.addEventListener('resize', measure);
        window.addEventListener('scroll', measure, true);
        const ro = typeof ResizeObserver !== 'undefined' && menuRef.current ? new ResizeObserver(measure) : null;
        if (ro && menuRef.current) ro.observe(menuRef.current);
        return () => { window.removeEventListener('resize', measure); window.removeEventListener('scroll', measure, true); ro?.disconnect(); };
    }, [open, measure]);

    const inside = useCallback((t: Node) => !!(menuRef.current?.contains(t) || anchorRef.current?.contains(t)), [anchorRef]);
    useDismissOnOutsideClick(inside, open, onClose);

    const items = (): HTMLElement[] =>
        menuRef.current ? [...menuRef.current.querySelectorAll<HTMLElement>('[data-mk-item]:not([disabled])')] : [];

    useEscape(() => { onClose(); anchorRef.current?.focus({ preventScroll: true }); }, open);

    // Focus: first item for a keyboard open; on close, back to the trigger if focus was inside the menu.
    const wasOpen = useRef(false);
    useEffect(() => {
        if (open) {
            wasOpen.current = true;
            if (focusFirst) requestAnimationFrame(() => items()[0]?.focus({ preventScroll: true }));
            return;
        }
        if (wasOpen.current) {
            wasOpen.current = false;
            const active = document.activeElement;
            if (!active || active === document.body || menuRef.current?.contains(active)) anchorRef.current?.focus({ preventScroll: true });
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps -- items() reads the live DOM
    }, [open]);

    const onKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === 'Tab') { onClose(); return; }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
            const list = items();
            if (!list.length) return;
            // A text field keeps Home/End for itself; the arrows still leave it.
            if ((e.key === 'Home' || e.key === 'End') && (e.target as HTMLElement).tagName === 'INPUT') return;
            e.preventDefault();
            const cur = list.indexOf(document.activeElement as HTMLElement);
            const next = list[nextMenuIndex(cur, e.key, list.length)];
            next?.focus({ preventScroll: true });
            next?.scrollIntoView?.({ block: 'nearest' }); // bring it into view inside the scrolling menu
        }
    };

    if (!open) return null;
    return createPortal(
        <div
            ref={menuRef}
            role={role}
            aria-label={label}
            className={['mk-menu', className].filter(Boolean).join(' ')}
            data-open-up={place?.openUp ? 'true' : undefined}
            onKeyDown={onKeyDown}
            style={{
                position: 'fixed',
                zIndex: z,
                left: place?.left ?? -9999,
                ...(place?.openUp ? { bottom: place.bottom } : { top: place?.top ?? -9999 }),
                width: place?.width,
                maxHeight: place?.maxHeight,
                visibility: place ? 'visible' : 'hidden',
            }}
        >
            {children}
        </div>,
        document.body,
    );
};

interface ClMenuItemProps {
    children: React.ReactNode;
    onSelect: () => void;
    /** Pressed / chosen state. `check` picks the mark: a trailing tick (single) or a leading box (multi). */
    checked?: boolean;
    check?: 'tick' | 'box';
    danger?: boolean;
    disabled?: boolean;
    icon?: React.ReactNode;
    description?: React.ReactNode;
    trailing?: React.ReactNode;
    /** Menu semantics: `menuitem` (default), `option` (listbox), `menuitemcheckbox`. */
    role?: 'menuitem' | 'option' | 'menuitemcheckbox';
    title?: string;
}

export const ClMenuItem: React.FC<ClMenuItemProps> = ({
    children, onSelect, checked, check = 'tick', danger, disabled, icon, description, trailing, role = 'menuitem', title,
}) => (
    <button
        type="button"
        role={role}
        aria-checked={role === 'menuitem' ? undefined : !!checked}
        aria-selected={role === 'option' ? !!checked : undefined}
        data-mk-item=""
        disabled={disabled}
        title={title}
        className={['mk-item', danger ? 'is-danger' : '', checked ? 'is-on' : ''].filter(Boolean).join(' ')}
        onClick={onSelect}
    >
        {check === 'box' && <span className={`mk-box${checked ? ' on' : ''}`} aria-hidden="true">{checked && <Check size={11} strokeWidth={3.2} />}</span>}
        {icon && <span className="mk-item-ico" aria-hidden="true">{icon}</span>}
        <span className="mk-item-body">
            <span className="mk-item-label">{children}</span>
            {description && <span className="mk-item-desc">{description}</span>}
        </span>
        {trailing != null && <span className="mk-item-trail">{trailing}</span>}
        {check === 'tick' && checked && <Check size={14} strokeWidth={2.8} className="mk-tick" aria-hidden="true" />}
    </button>
);

export const ClMenuSeparator: React.FC = () => <div className="mk-sep" role="separator" />;
export const ClMenuLabel: React.FC<{ children: React.ReactNode }> = ({ children }) => <div className="mk-menu-label" role="presentation">{children}</div>;
