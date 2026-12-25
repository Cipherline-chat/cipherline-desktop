import React, { useState } from 'react';
import type { DriveBackupProgress } from '../services/driveBackup';
import { restoreBar } from '../utils/restoreProgress';
import '../styles/restore-progress.css';
import { t } from '../i18n';

/** The loading bar shown while a backup restores. Mount it only while restoring, so it starts at 0. */
export const RestoreProgressBar: React.FC<{ progress: DriveBackupProgress | null; source: 'drive' | 'local'; label?: string }> = ({ progress, source, label }) => {
    const [high, setHigh] = useState(0);
    const bar = restoreBar(progress, source, high);
    // Derived during render: the bar never goes backwards between phases.
    if (bar.pct > high) setHigh(bar.pct);
    return (
        <div className="rsp">
            <div className="rsp-row" aria-live="polite">
                <span>{label || t('Restoring…')}</span>
                <span className="rsp-pct">{bar.pct}%</span>
            </div>
            <div className={`rsp-track${bar.measured ? '' : ' rsp-track--busy'}`} role="progressbar" aria-label={t('Restore progress')}
                aria-valuemin={0} aria-valuemax={100} aria-valuenow={bar.pct}>
                <i style={{ width: `${bar.pct}%` }} />
            </div>
        </div>
    );
};

export default RestoreProgressBar;
