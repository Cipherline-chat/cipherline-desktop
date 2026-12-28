/**
 * The shared look of Server settings → Apps and bots (Apps, Bots, Webhooks): a heading with a count and the page's
 * buttons, one panel of rows, and an empty state that says what to do next.
 */
import React from 'react';
import './apps.css';

export const SectionHead: React.FC<{ title: string; count?: number; note?: React.ReactNode; children?: React.ReactNode }> = ({ title, count, note, children }) => (
    <div className="ab-head">
        <div className="ab-head-text">
            <h3 className="ab-head-title">{title}{count !== undefined && count > 0 && <span className="ab-count">{count}</span>}</h3>
            {note && <p className="ab-head-note">{note}</p>}
        </div>
        {children && <div className="ab-head-actions">{children}</div>}
    </div>
);

export const EmptyState: React.FC<{ icon: React.ReactNode; title: string; children?: React.ReactNode }> = ({ icon, title, children }) => (
    <div className="app-settings-empty ab-empty">
        <span className="ab-empty-ic" aria-hidden="true">{icon}</span>
        <div className="ab-empty-title">{title}</div>
        {children && <div className="ab-empty-text">{children}</div>}
    </div>
);
