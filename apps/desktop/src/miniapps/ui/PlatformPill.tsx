/** Where an app runs, on its row in Server Settings and in the windows that add it. */
import React from 'react';
import { Monitor, Smartphone } from 'lucide-react';
import { platformLabel } from '../platforms';

export const PlatformPill: React.FC<{ platforms: readonly string[] }> = ({ platforms }) => {
    const Icon = platforms.includes('desktop') ? Monitor : Smartphone;
    return <span className="mapp-phone-pill"><Icon size={11} aria-hidden="true" /> {platformLabel(platforms)}</span>;
};
