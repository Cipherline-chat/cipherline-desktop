/* eslint-disable -- visual harness, not shipped */
import { createRoot } from 'react-dom/client';
import '../src/utils/clPhysics';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/theme-light-kit.css';
import '../src/styles/settings-descent.css';
import '../src/styles/layout-drift.css';
import '../src/styles/night-dive.css';
import '../src/styles/theme-light.css';
import '../src/styles/theme-midnight.css';
import '../src/styles/theme-contrast.css';
import { loadWebFonts } from '../src/utils/webFonts';
import * as engine from '../src/theme/engine';
import React from 'react';
import axios from 'axios';
import type { EmbedImage } from '@cipherline/shared';
import { InfoCardView } from '../src/components/messageCard/InfoCardView';
import { CardBuilder } from '../src/components/server/community/messages/CardBuilder';
import { blankCard } from '../src/components/messageCard/infoCardModel';
import { ExplicitViewContext } from '../src/components/explicit/ExplicitContext';
import { encryptBlob, exportKeyToBase64, generateAesGcmKey } from '../src/utils/crypto';

/**
 * Card images + card role-menu buttons. The REAL components over an app-like backdrop. Only the network, the encrypted store and the NSFW MODEL are
 * stand-ins (mod-closeout-cards-stubs.ts); the picture is a real image, really AES-GCM encrypted in this page and really decrypted by useEmbedThumb.
 *   ?d=img     &s=ok|loading|failed|sizes|tiny|long|none|bad   &v=clear|explicit|pending|fail   &forced=1
 *   ?d=menu    &s=button|open|atmax|paused|permanent|gone|failed|dm
 *   ?d=builder &s=img|plain
 *   &theme=dark|light
 */
loadWebFonts();
const q = new URLSearchParams(location.search);
const d = q.get('d') ?? 'img';
const s = q.get('s') ?? 'ok';
const theme = q.get('theme') ?? 'dark';
const forced = q.get('forced') === '1';
void (engine as any).setThemePreference?.(theme, {});
document.documentElement.setAttribute('data-theme', theme);

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SID = uid(1), ME = uid(2), MID = uid(60), MID_OTHER = uid(61);
const R = [uid(21), uid(22), uid(23), uid(24)];
const CH = uid(31);

(window as any).__enc = {};
(window as any).electronAPI = { platform: 'windows' };

/** A calm illustration (sky, sun, hills), re-encoded to webp, then encrypted exactly like an attachment. Returns the card's picture reference. */
async function makePicture(id: string, w: number, h: number, hue: number, mode: 'ok' | 'hang' | 'gone' = 'ok'): Promise<EmbedImage> {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d')!;
    const sky = g.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, `hsl(${hue} 70% 62%)`); sky.addColorStop(1, `hsl(${(hue + 40) % 360} 80% 82%)`);
    g.fillStyle = sky; g.fillRect(0, 0, w, h);
    g.fillStyle = `hsl(${(hue + 160) % 360} 90% 90%)`; g.beginPath(); g.arc(w * 0.74, h * 0.28, Math.min(w, h) * 0.12, 0, 7); g.fill();
    for (let k = 0; k < 3; k++) {
        g.fillStyle = `hsl(${(hue + 200 + k * 18) % 360} 45% ${38 - k * 8}%)`;
        g.beginPath(); g.moveTo(0, h);
        for (let x = 0; x <= w; x += w / 16) g.lineTo(x, h * (0.62 + k * 0.1) - Math.sin(x / w * 6 + k * 2) * h * 0.08);
        g.lineTo(w, h); g.fill();
    }
    const plain: Blob = await new Promise(r => c.toBlob(b => r(b!), 'image/webp', 0.8));
    const key = await generateAesGcmKey();
    const { encryptedBlob, ivB64 } = await encryptBlob(plain, key);
    (window as any).__enc[id] = mode === 'hang' ? 'hang' : mode === 'gone' ? undefined : encryptedBlob;
    return { mime: 'image/webp', width: w, height: h, attachment_id: id, file_key_b64: await exportKeyToBase64(key), file_nonce_b64: ivB64, byte_size: plain.size };
}

const LONGBODY = 'Welcome to the Extraordinarily Long-Named Cartographers of Westmarch. Please read the rules before posting, keep each topic in its own channel, and be kind to everyone, including the people who disagree with you about where the borders of the Western Marches should be drawn on the shared map.';
const card = (over: any = {}) => ({ type: 'card', card: { title: 'Game night is on', body: 'Saturday at 8pm. Bring snacks and a friend.', ...over }, fallback_text: over.title ?? 'Game night is on' });
const LINK = { kind: 'link', label: 'Read the rules', url: 'https://example.com/rules' };
const ROLE = (label = 'Pick your roles', menu_id = MID) => ({ kind: 'role_menu', label, menu_id });

// ── Role menus (the member read + the claim) ──
const rm = (over: any = {}, held: string[] = [], claim: string | null = null) => ({
    id: MID, my_claim_role_id: claim,
    menu: { name: 'Game pings', mode: 'multi', channel_id: CH, blocked_role_ids: [], also_remove_role_ids: [], paused: false, options: [
        { id: 'a', role_id: R[0], label: 'Raid night', emoji: '⚔' }, { id: 'b', role_id: R[1], label: 'Movie club' }, { id: 'c', role_id: R[2], label: 'Board games', emoji: '♟' }, { id: 'd', role_id: R[3], label: 'Late night gamers' },
    ], ...over },
    options: R.map((r, i) => ({ id: 'abcd'[i], role_id: r, held_by_me: held.includes(r), ...(over.limit && i === 3 ? { remaining: 0 } : {}) })),
});
const menuFor = () => {
    if (s === 'atmax') return rm({ max_picks: 1 }, [R[0]]);
    if (s === 'paused') return rm({ paused: true });
    if (s === 'permanent') return rm({ mode: 'permanent' }, [R[1]], R[1]);
    if (s === 'unique') return rm({ mode: 'unique' }, [R[2]]);
    if (s === 'gone') return { ...rm(), id: MID_OTHER };
    if (s === 'limit') return rm({ limit: true });
    return rm({}, [R[0]]);
};
(axios as any).defaults.adapter = async (config: any) => {
    const url = String(config.url).replace(/^.*\/v1/, '');
    const m = String(config.method).toLowerCase();
    const ok = (data: any) => ({ data, status: 200, statusText: 'OK', headers: {}, config });
    ((window as any).__http ||= []).push([m, url, config.data ?? null]);
    await wait(80);
    if (/\/role-menus$/.test(url) && m === 'get') {
        if (s === 'failed') throw Object.assign(new Error('Request failed 500'), { isAxiosError: true, response: { status: 500, data: {}, headers: {} } });
        return ok({ pending_migration: false, menus: [menuFor()] });
    }
    if (/\/role-menus\/[^/]+\/select$/.test(url) && m === 'post') {
        const body = JSON.parse(config.data);
        if (s === 'full') throw Object.assign(new Error('409'), { isAxiosError: true, response: { status: 409, data: { code: 'MENU_FULL' }, headers: {} } });
        return ok({ added: body.role_ids });
    }
    return ok({});
};

const Backdrop: React.FC<{ children?: React.ReactNode }> = ({ children }) => (
    <div style={{ display: 'flex', height: '100vh', fontFamily: 'Nunito, sans-serif', color: 'var(--cl-text)', background: 'var(--cl-deep)' }}>
        <div style={{ width: 72, flex: 'none', background: 'var(--cl-abyss)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, paddingTop: 14 }}>
            {[0, 1, 2].map(i => <div key={i} style={{ width: 46, height: 46, borderRadius: i === 0 ? 16 : 23, background: i === 0 ? 'var(--cl-lume)' : 'var(--cl-border)' }} />)}
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>{children}</div>
    </div>
);
const Panel: React.FC<{ children: React.ReactNode; max?: number }> = ({ children, max = 760 }) => (
    <div style={{ position: 'absolute', inset: 0, left: 72, overflow: 'auto', display: 'flex', justifyContent: 'center', padding: '20px 16px' }}>
        <div data-testid="panel" style={{ width: '100%', maxWidth: max, minWidth: 0 }}>{children}</div>
    </div>
);
const Bubble: React.FC<{ who: string; children: React.ReactNode }> = ({ who, children }) => (
    <div style={{ padding: '6px 16px', display: 'flex', gap: 10 }}>
        <div style={{ width: 36, height: 36, borderRadius: 18, background: 'var(--cl-border)', flex: 'none' }} />
        <div style={{ minWidth: 0 }}><b style={{ fontSize: 14 }}>{who}</b><div style={{ marginTop: 2 }}>{children}</div></div>
    </div>
);

const Scene: React.FC = () => {
    const [pics, setPics] = React.useState<Record<string, EmbedImage> | null>(null);
    React.useEffect(() => {
        (async () => {
            const p: Record<string, EmbedImage> = {};
            p.ok = await makePicture(uid(70), 640, 360, 205);
            p.wide = await makePicture(uid(71), 1600, 400, 20);
            p.tall = await makePicture(uid(72), 300, 900, 130);
            p.tiny = await makePicture(uid(73), 64, 64, 300);
            p.hang = await makePicture(uid(74), 640, 360, 205, 'hang');
            p.gone = await makePicture(uid(75), 640, 360, 205, 'gone');
            setPics(p);
        })();
    }, []);
    if (!pics) return null;
    const view = { scope: 'server' as const, selfUserId: ME, ...(forced ? { serverForcesBlur: () => true } : {}) };
    const host = { serverId: SID, token: 't' };

    let body: React.ReactNode;
    if (d === 'builder') {
        body = <Panel max={1000}><CardBuilder server={{ server_id: SID, name: 'Game night' }} token="t" userId={ME} channels={[{ channel_id: CH, name: 'general', kind: 'text' }]} initial={null}
            startDraft={{ ...blankCard(), title: 'Game night is on', body: 'Saturday at 8pm. Bring snacks and a friend.', ...(s === 'img' ? { image: pics.ok } : {}) }} onSave={() => true} onClose={() => undefined} /></Panel>;
    } else if (d === 'menu') {
        const c = card({ buttons: [LINK, ROLE(), ROLE('Another menu', MID_OTHER)] });
        body = (
            <Backdrop><Panel max={820}><Bubble who="Moderator Mia"><div data-testid="cards-col" style={{ display: 'grid', gap: 10, minWidth: 0 }}>
                <InfoCardView content={c} server={s === 'dm' ? undefined : host} testId="card-menu" />
            </div></Bubble></Panel></Backdrop>
        );
    } else {
        const sized = (title: string, pic: EmbedImage, extra: any = {}) => <InfoCardView key={title} content={card({ title, image: pic, ...extra })} server={host} testId={'card-' + title.replace(/\W+/g, '-').toLowerCase()} />;
        let cards: React.ReactNode;
        if (s === 'sizes') cards = <>{sized('Wide banner picture', pics.wide, { body: '' })}{sized('Tall picture', pics.tall)}{sized('Tiny picture', pics.tiny, { buttons: [LINK] })}</>;
        else if (s === 'tiny') cards = sized('Tiny picture', pics.tiny, { buttons: [LINK] });
        else if (s === 'long') cards = sized('The Extraordinarily Long-Named Cartographers of Westmarch Welcome Post', pics.ok, { body: LONGBODY, color: '#a78bfa', buttons: [LINK, ROLE('Pick roles, there are many to choose')] });
        else if (s === 'loading') cards = sized('Picture is still loading', pics.hang, { buttons: [LINK, ROLE()] });
        else if (s === 'failed') cards = sized('Picture could not be loaded', pics.gone, { buttons: [LINK, ROLE()] });
        else if (s === 'none') cards = <InfoCardView content={card({ buttons: [LINK, ROLE()] })} server={host} testId="card-none" />;
        else if (s === 'bad') cards = <InfoCardView content={{ ...card({ buttons: [LINK] }), card: { title: 'Oversized picture', body: '', image: { ...pics.ok, byte_size: 9_999_999 } } }} server={host} testId="card-bad" />;
        else cards = sized('Game night is on', pics.ok, { buttons: [LINK, ROLE()], color: '#4f8cff' });
        body = <Backdrop><Panel max={820}><Bubble who="Moderator Mia"><div data-testid="cards-col" style={{ display: 'grid', gap: 10, minWidth: 0 }}>{cards}</div></Bubble>
            <Bubble who="Ada">Thanks Mia, see you all Saturday!</Bubble></Panel></Backdrop>;
    }
    return <ExplicitViewContext.Provider value={view}>{body}</ExplicitViewContext.Provider>;
};

createRoot(document.getElementById('root')!).render(<Scene />);
