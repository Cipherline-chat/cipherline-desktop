/* eslint-disable -- harness, not shipped */
// Every brand mark large and at chip size, on dark and light: /harness/brand-marks.html
import { createRoot } from 'react-dom/client';
import React from 'react';
import { BrandMark } from '../src/components/embeds/brandMarks';
import { brandName, type BrandId } from '../src/components/embeds/brands';
import { BRAND_PATHS } from '../src/components/embeds/brandPaths';
const ALL = [...Object.keys(BRAND_PATHS), 'tenor'] as BrandId[];
const Strip = ({ bg, fg }: { bg: string; fg: string }) => (
    <div style={{ background: bg, color: fg, padding: 12, display: 'flex', flexWrap: 'wrap', gap: 14, font: '11px sans-serif' }}>
        {ALL.map((b) => (
            <div key={b} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, width: 80 }}>
                <BrandMark brand={b} size={48} />
                <BrandMark brand={b} size={16} />
                <span>{brandName(b)}</span>
            </div>
        ))}
    </div>
);
createRoot(document.getElementById('root')!).render(<div><Strip bg="#0e111c" fg="#e6e8ef" /><Strip bg="#ffffff" fg="#4a5060" /></div>);
