import React, { useEffect, useState } from 'react';
import { formatCallClock } from '../utils/callStatus';

const elapsedSeconds = (startMs: number) =>
    Number.isFinite(startMs) ? Math.max(0, Math.floor((Date.now() - startMs) / 1000)) : 0;

/**
 * The running clock on an active call's history line. It owns its 1 s interval,
 * so a tick re-renders this span only, not the chat pane around it.
 */
export const LiveCallDuration: React.FC<{ startMs: number }> = ({ startMs }) => {
    const [, setTick] = useState(0);
    useEffect(() => {
        const id = setInterval(() => setTick(t => t + 1), 1000);
        return () => clearInterval(id);
    }, []);
    return <span className="font-mono tabular-nums">{formatCallClock(elapsedSeconds(startMs))}</span>;
};
