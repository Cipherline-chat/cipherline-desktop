/**
 * When an animated server icon or banner in an invite may move (owner 2026-12-24): only while the invite is on screen,
 * and never with reduced motion. utils/animatedImage does the rest (Cipherline in front, Animated images = Never), and
 * "On hover" leaves the icon still until the pointer is on it.
 */
import { useEffect, useState, type RefObject } from 'react';
import { useImageMode } from '../../utils/a11y/motionPrefs';
import { usePrefersReducedMotion } from '../../hooks/usePrefersReducedMotion';

export function useInviteMotion(ref: RefObject<Element | null>): { animate: boolean; still: boolean } {
    const [onScreen, setOnScreen] = useState(() => typeof IntersectionObserver === 'undefined');
    useEffect(() => {
        const el = ref.current;
        if (!el || typeof IntersectionObserver === 'undefined') return;
        const io = new IntersectionObserver(entries => setOnScreen(entries.some(e => e.isIntersecting)));
        io.observe(el);
        return () => io.disconnect();
    }, [ref]);
    const reduced = usePrefersReducedMotion();
    const mode = useImageMode('avatar');
    const still = reduced || !onScreen;
    return { animate: !still && mode === 'always', still };
}
