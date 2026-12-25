/**
 * A drawing on its paper (contract §30), painted from the steps in the card by the same code the app draws with, so
 * fills and lines come out as the artist saw them. Painted when the card is near the screen; the paper is there first,
 * at the same size, so nothing in chat moves.
 */
import React, { useEffect, useRef } from 'react';
import { Sheet } from '../../../../../packages/miniapps-builtin/partynight/src/ink/sheet';
import { useNearViewport } from '../../hooks/useNearViewport';

/** Widest a card draws it, in CSS pixels. */
const WIDE = 420;

export const DrawingPicture: React.FC<{ ops: readonly string[]; label: string }> = ({ ops, label }) => {
    const box = useRef<HTMLDivElement>(null);
    const canvas = useRef<HTMLCanvasElement>(null);
    const near = useNearViewport(box);
    const steps = ops.join(' ');
    useEffect(() => {
        const el = canvas.current;
        if (!near || !el?.getContext('2d')) return;
        const sheet = new Sheet(el, Math.min(1, (WIDE * (window.devicePixelRatio || 1)) / 1024));
        sheet.set(steps.split(' '));
        return () => sheet.destroy();
    }, [near, steps]);
    return (
        <div ref={box} className="inv-drawing">
            <canvas ref={canvas} role="img" aria-label={label} />
        </div>
    );
};
