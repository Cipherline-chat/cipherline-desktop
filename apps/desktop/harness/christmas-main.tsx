/* eslint-disable -- visual harness, not shipped */
import { createRoot } from 'react-dom/client';
import React, { useEffect, useState } from 'react';
import axios from 'axios';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/settings-descent.css';
import '../src/styles/brand-fonts.css';
import { ClButton, ClModal } from '../src/components/cl';
import { DialogBody, DialogFooter, DialogHeader } from '../src/components/dialog/DialogFrame';
import { ChristmasDialog } from '../src/components/christmas/ChristmasDialog';
import { ChristmasHost } from '../src/components/christmas/ChristmasHost';
import { spotlightOwner } from '../src/utils/spotlight';
import { ProfilePopoutCard } from '../src/components/profile/ProfilePopoutCard';
import { buildProfileCardData } from '../src/components/profile/buildProfileCardData';
import { AvatarDecoration } from '../src/components/ProfileCosmetics';
import { Keys } from '../src/components/mascot/Keys';

/**
 * Month One in isolation, over a stand-in home screen. ?scene=
 *   dialog   the dialog itself (opens after ?delay ms, default 400)       ?prev=<effect id> ?fail=403|500
 *   host     the real ChristmasHost deciding when to open: ?now=<ISO> (fakes Date.now), ?other=<ms> keeps a
 *            "What's new" stand-in open that long first, ?claimed=1 has /auth/me say it was claimed elsewhere
 * window.__mo1: { claimCalls, patchCalls, meCalls, openedAt, otherClosedAt, seek(ms, rootSelector?) }
 */
const q = new URLSearchParams(location.search);
if (q.get('now')) { const off = Date.parse(q.get('now')!) - Date.now(); const real = Date.now.bind(Date); Date.now = () => real() + off; }
const w = window as any;
w.__mo1 = {
    claimCalls: 0, patchCalls: [] as unknown[], meCalls: 0, openedAt: null as number | null, otherClosedAt: null as number | null,
    seek(ms: number, root?: string) {
        const scope = root ? document.querySelector(root) : null;
        for (const a of document.getAnimations()) {
            const t = (a.effect as KeyframeEffect | null)?.target as Element | null;
            if (scope && !(t && scope.contains(t))) continue;
            a.pause(); a.currentTime = ms;
        }
    },
};
new MutationObserver(() => { if (!w.__mo1.openedAt && document.querySelector('.xmas-card')) w.__mo1.openedAt = Date.now(); }).observe(document.body, { childList: true, subtree: true });

const profile = {
    user_id: 'me', username: 'Robin', discriminator: 4127, avatar_url: 'x', banner_url: 'x', last_seen_at: null,
    bio: 'Synth nerd, rally sim addict, here since week one.', is_pro: false, level: 6, achievement_count: 14, high_five_count: 3,
    profile_theme: null, avatar_decoration: 'lume-ring', profile_effect: q.get('prev') ?? 'bubbles', time_zone: 'America/Chicago',
    badges: [{ badge_id: 'b1', icon: 'sparkles', color: 'teal', label: 'Early member', sort_order: 0 }],
    showcase: { blocks: [], top_achievements: [] }, interests: ['music', 'gaming'], links: [],
};
const ok = (config: any, data: unknown) => Promise.resolve({ data, status: 200, statusText: 'OK', headers: {}, config });
const fail = (status: number, data: unknown) => Promise.reject(Object.assign(new Error(`Request failed with status code ${status}`), { isAxiosError: true, response: { status, data } }));
axios.defaults.adapter = (cfg: any) => {
    const url = String(cfg.url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/v1/, '').replace(/^\/api/, '');
    const method = String(cfg.method).toLowerCase();
    if (/\/auth\/users\/me$/.test(url)) return ok(cfg, profile);
    if (/\/auth\/me$/.test(url)) { w.__mo1.meCalls++; return ok(cfg, { user_id: 'me', cosmetic_claims: q.get('claimed') ? ['christmas-2026'] : ['halloween-2026'] }); }
    if (/\/auth\/cosmetics\/claim$/.test(url) && method === 'post') {
        w.__mo1.claimCalls++;
        if (q.get('fail')) return fail(Number(q.get('fail')), { message: ['That event is not running.'] });
        return new Promise(r => setTimeout(r, 350)).then(() => ok(cfg, { cosmetic_claims: ['halloween-2026', 'christmas-2026'] }));
    }
    if (/\/auth\/profile$/.test(url) && method === 'patch') { w.__mo1.patchCalls.push(JSON.parse(cfg.data)); return ok(cfg, {}); }
    return ok(cfg, {});
};

/** A stand-in home screen: rail, channel list, chat. Just enough to read as the app behind a dialog. */
const Home: React.FC = () => (
    <div style={{ position: 'fixed', inset: 0, display: 'flex', background: '#0B0F1E', color: '#F4F7FF', fontFamily: 'Nunito, sans-serif' }}>
        <div style={{ width: 72, background: '#080B17', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, paddingTop: 12 }}>
            {['#25E0C8', '#5E8EE0', '#FF8FB1', '#FFC94D'].map(c => <div key={c} style={{ width: 46, height: 46, borderRadius: 16, background: c, opacity: .8 }} />)}
        </div>
        <div style={{ width: 236, background: '#10162A', padding: 14, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontWeight: 800, fontSize: 15, marginBottom: 8 }}>Night Owls</div>
            {['general', 'music', 'rally-sims', 'memes', 'voice-lounge'].map(c => <div key={c} style={{ color: '#A7B3D4', fontSize: 14 }}># {c}</div>)}
        </div>
        <div style={{ flex: 1, padding: '20px 28px', display: 'flex', flexDirection: 'column', gap: 18 }}>
            <div style={{ fontWeight: 800, fontSize: 16 }}># general</div>
            {[['kenji', 'anyone up for a stage run tonight?'], ['zara', 'merry christmas everyone 🎄'], ['Robin', 'merry christmas!!']].map(([n, t]) => (
                <div key={t} style={{ display: 'flex', gap: 12 }}>
                    <div style={{ width: 38, height: 38, borderRadius: '50%', background: '#243056' }} />
                    <div><div style={{ fontWeight: 800, fontSize: 14 }}>{n}</div><div style={{ color: '#C9D2EC', fontSize: 14 }}>{t}</div></div>
                </div>
            ))}
        </div>
    </div>
);

const OtherPopup: React.FC<{ ms: number }> = ({ ms }) => {
    const [open, setOpen] = useState(true);
    useEffect(() => { const t = setTimeout(() => { setOpen(false); w.__mo1.otherClosedAt = Date.now(); }, ms); return () => clearTimeout(t); }, [ms]);
    if (!open) return null;
    return (
        <ClModal open onClose={() => setOpen(false)} width={460} label="What's new" cardClassName="dlg-card other-popup">
            <DialogHeader title="What’s new in 0.1.9" subtitle="Stand-in for another pop-up" />
            <DialogBody><div style={{ padding: '8px 0 16px', color: '#A7B3D4' }}>Month One must wait until this closes.</div></DialogBody>
            <DialogFooter><ClButton size="sm" onClick={() => setOpen(false)}>Got it</ClButton></DialogFooter>
        </ClModal>
    );
};

/** Every new piece on a real profile card (?scene=gallery), and the hats close up (?scene=decos). */
const Card: React.FC<{ name: string; deco: string | null; effect: string | null; theme?: any }> = ({ name, deco, effect, theme }) => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'center' }}>
        <div style={{ width: 300, height: 404, borderRadius: 18, overflow: 'hidden' }}>
            <ProfilePopoutCard userId="me" token="t" isSelf className="ppo--panel mo1-ppo" label={name} enter={false} actionsInert
                data={{ ...buildProfileCardData(profile as any, { isOwn: true, anniversary: 0, myInterests: null, mostPlayed: [], verified: false }), decoration: deco, effect, decorationOptions: {}, effectOptions: {}, ...(theme ? { theme } : {}) }}
                avatarId="x" bannerId="x" loading={false} brief />
        </div>
        <div style={{ color: '#F4F7FF', fontWeight: 800, fontFamily: 'Nunito, sans-serif' }}>{name}</div>
    </div>
);
const Gallery: React.FC = () => (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 24, padding: 24, justifyContent: 'center' }}>
        <Card name="Santa’s sleigh + Santa hat" deco="santa-hat" effect="santa-sleigh" />
        <Card name="Wrapping paper + Holly wreath" deco="holly-wreath" effect="wrapping-paper" />
        <Card name="First snow + Holiday lights" deco="holiday-lights" effect="first-snow" />
    </div>
);
const Decos: React.FC = () => (
    <div style={{ display: 'flex', gap: 90, padding: '70px 60px', justifyContent: 'center', color: '#F4F7FF', fontFamily: 'Nunito, sans-serif', fontWeight: 800 }}>
        {[['santa-hat', 'Santa hat'], ['holiday-lights', 'Holiday lights'], ['holly-wreath', 'Holly wreath']].map(([id, n]) => (
            <div key={id} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 46 }}>
                <AvatarDecoration decoration={id} block className="xmas-deco-demo"><div style={{ width: 150, height: 150, borderRadius: '50%', background: 'linear-gradient(135deg,#5E8EE0,#243056)' }} /></AvatarDecoration>
                {n}
            </div>
        ))}
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 46 }}>
            <Keys size={170} costume="santa" interactive={false} waveOnMount={false} idleSway={false} />
            Keys on Christmas
        </div>
    </div>
);

const App: React.FC = () => {
    const scene = q.get('scene') ?? 'dialog';
    const [open, setOpen] = useState(false);
    const [claims, setClaims] = useState<string[]>(['halloween-2026']);
    useEffect(() => { if (scene === 'dialog') { const t = setTimeout(() => setOpen(true), Number(q.get('delay') ?? 400)); return () => clearTimeout(t); } }, [scene]);
    w.__mo1.spotlight = () => spotlightOwner();
    if (scene === 'gallery') return <Gallery />;
    if (scene === 'decos') return <Decos />;
    return (
        <>
            <Home />
            {scene === 'dialog' && open && (
                <ChristmasDialog userId="me" token="t" previousEffect={q.get('prev') ?? 'bubbles'} previousDecoration="lume-ring"
                    onClaimed={() => setClaims(c => [...c, 'christmas-2026'])} onLater={() => setOpen(false)} onClose={() => setOpen(false)} />
            )}
            {scene === 'host' && (
                <>
                    {q.get('other') && <OtherPopup ms={Number(q.get('other'))} />}
                    <ChristmasHost userId="me" token="t" claims={claims} currentEffect="bubbles" currentDecoration="lume-ring" enabled freshAccount={q.get('fresh') === '1'}
                        refreshProfile={async () => { setClaims(c => [...c, 'christmas-2026']); }} />
                </>
            )}
        </>
    );
};
createRoot(document.getElementById('root')!).render(<App />);
