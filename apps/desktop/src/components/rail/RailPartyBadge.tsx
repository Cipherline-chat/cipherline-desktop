import React from 'react';
import { Gamepad2 } from 'lucide-react';

/**
 * "Somebody is playing in here": the game controller on a server, folder or folder-popover icon. Same size as the live-call
 * speaker, in its own colour, on the BOTTOM-LEFT corner: top-left is the call, top-right the unread count, bottom-right
 * lockdown and timeout.
 */
export const RailPartyBadge: React.FC<{ label?: string; ring?: string }> = ({ label, ring = 'var(--cl-abyss)' }) => (
    <span
        {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
        data-testid="rail-party-badge"
        className="absolute -bottom-0.5 -left-1 z-10 pointer-events-none flex items-center justify-center rounded-full"
        style={{ width: 16, height: 16, background: 'var(--cl-party)', color: 'var(--cl-on-party)', boxShadow: `0 0 0 2px ${ring}` }}
    >
        <Gamepad2 size={11} strokeWidth={2.5} aria-hidden />
    </span>
);
