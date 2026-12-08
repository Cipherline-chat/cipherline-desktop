/**
 * "🎙 Voice message (0:12)" as one line with a mic icon, for every surface
 * that names a message instead of showing it (conversation list, reply
 * previews, pins, shared files). Text comes from the shared contract
 * (`voiceNoteLabel`).
 */
import React from 'react';
import { Mic } from 'lucide-react';
import { voiceNoteLabel } from '@cipherline/shared';
import '../../styles/voice-notes.css';

export const VoiceNoteLabel: React.FC<{
    durationMs?: number | null;
    /** Text before the label ("You: "). */
    prefix?: string;
    iconSize?: number;
    className?: string;
}> = ({ durationMs, prefix, iconSize = 13, className }) => (
    <span className={`vn-label${className ? ` ${className}` : ''}`} data-voice-label="">
        {prefix && <span className="vn-label-prefix">{prefix}</span>}
        <Mic size={iconSize} aria-hidden="true" />
        <span className="vn-label-text">{voiceNoteLabel(durationMs)}</span>
    </span>
);

export default VoiceNoteLabel;
