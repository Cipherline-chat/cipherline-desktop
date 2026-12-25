/** A card about a website with no picture of it (contract §27): a drawn tile with the site's name, never an empty hole. */
import React from 'react';
import { Globe } from 'lucide-react';
import '../ui/miniapps.css';

export const PageStandIn: React.FC<{ site: string }> = ({ site }) => (
    <div className="mapp-page-standin">
        <span className="mapp-page-standin-mark"><Globe size={24} aria-hidden="true" /></span>
        <span className="mapp-page-standin-site" title={site}>{site}</span>
    </div>
);
