/* eslint-disable -- visual harness, not shipped */
// "About me" with text below a blank line: the small profile card and the editing field. ?old=1 draws both as they were before 2026-12-25.
import { createRoot } from 'react-dom/client';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/settings-descent.css';
import '../src/styles/profile-settings.css';
import React from 'react';
import { ProfilePopoutCard } from '../src/components/profile/ProfilePopoutCard';
import { buildProfileCardData } from '../src/components/profile/buildProfileCardData';
import { ClTextarea } from '../src/components/cl/ClInput';
const old = new URLSearchParams(location.search).get('old') === '1';
const TEXTS: Record<string, string> = {
    short: 'Just me.',
    blank: 'Late-night builder.\n\nMostly Minecraft and synths.\nDMs open, reply slow.',
    full: 'a'.repeat(3) + ' long line without a break that fills the whole room, then some more of it.\n\nSecond part under it.\nThird line.\nFourth line.\nLast line is here!',
    breaks: 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight',
};
if (old) { const s = document.createElement('style'); s.textContent = '.ppo-bio{-webkit-line-clamp:3 !important}'; document.head.append(s); }
const box: React.CSSProperties = old ? { width: '100%', height: 84, resize: 'none' } : { width: '100%', minHeight: 84, maxHeight: 220, fieldSizing: 'content', resize: 'none' } as React.CSSProperties;
const App = () => (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 18, padding: 18, fontFamily: 'Nunito, sans-serif', color: '#F4F7FF' }}>
        {Object.entries(TEXTS).map(([k, bio]) => {
            const data = buildProfileCardData({ user_id: 'u', username: 'nightowl', discriminator: 42, bio } as any, { isOwn: false, anniversary: 0, myInterests: [], mostPlayed: [], verified: false } as any);
            return (
                <section key={k} data-case={k} style={{ width: 300 }}>
                    <ProfilePopoutCard {...({ userId: 'u', token: '', isSelf: false, className: 'ppo--panel', label: 'profile', enter: false, data, avatarId: null, bannerId: null,
                        avatarSrc: null, bannerSrc: null, activities: [], mutuals: null, onOpenFull: () => {}, brief: true } as any)} />
                    <div className="cl-fld ps-rel" style={{ margin: '14px 0 0' }}>
                        <label>About me</label><span className="ps-count ps-count--corner">{bio.length} / 160</span>
                        <ClTextarea defaultValue={bio} maxLength={160} style={box} />
                    </div>
                    <div data-after style={{ font: '12px Nunito', color: '#A7B3D4', marginTop: 8 }}>Show my local time</div>
                </section>
            );
        })}
    </div>
);
createRoot(document.getElementById('root')!).render(<App />);
