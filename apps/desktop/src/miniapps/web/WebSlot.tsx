/**
 * What Cipherline draws around a website shown by an app (contract §9.7): the strip that always says which site this is,
 * the one-time question, why a page is not there, the "show this to everyone" and report cards, and the empty rectangle the
 * platform host lays the page's own view over. Host UI, outside the app frame and outside the page.
 */
import { ClCheck } from '../../components/cl/ClCheck';
import React, { useEffect, useRef, useState } from 'react';
import { Eye, Flag, Globe, Minimize2, Mouse, Radio } from 'lucide-react';
import { ClButton } from '../../components/cl';
import type { StartAsk, WebController, WebReportReason, WebSnapshot } from './webController';
import { addressWarnings, withoutExtras, type AddressWarning } from './startAddress';
import { FLOATING } from '../mini/around';
import { covered, cutAround, ours, PAGE_RADIUS, pageRect, tooltipOver } from './placement';
import type { WebRect, WebWhy } from './policy';
import { t } from '../../i18n';
import { useEscape } from '../../hooks/useEscape';
import { useWebSnapshot } from './useWebSnapshot';
import './web-slot.css';

type Say = { title: string; body: string; again?: string };
function stoppedText(why: WebWhy, host: string): Say {
    switch (why) {
        case 'declined': return { title: t('{host} is not loaded', { host }), body: t('Nothing was loaded, so the website did not see you.'), again: t('Show it after all') };
        case 'not_listed': return { title: t('This website is not on the list'), body: t('Only websites an admin added to this app can be shown.') };
        case 'switched_off': return { title: t('This website is switched off'), body: t('It was taken off the list, or it no longer passes Cipherline\'s checks.'), again: t('Look again') };
        case 'signin': return { title: t('Signing in is turned off here'), body: t('This page asks people to sign in. Never type a password into a website shown inside an app.'), again: t('Back to the start') };
        case 'payment': return { title: t('Paying is turned off here'), body: t('This page is for paying. Open the website in your own browser if you want to buy something.'), again: t('Back to the start') };
        case 'adult': return { title: t('This page is marked as adult'), body: t('The website labels it that way itself, so it is not shown here.') };
        case 'refused': return { title: t('{host} won\'t show this page', { host }), body: t('The website answered that it doesn\'t want this page opened here.'), again: t('Try again') };
        case 'missing': return { title: t('This page is gone'), body: t('{host} says there is nothing at this address.', { host }), again: t('Try again') };
        case 'offline': return { title: t('No connection'), body: t('The page comes back when you are online again.'), again: t('Try again') };
        case 'heavy': return { title: t('This page was closed'), body: t('It used too much of this computer\'s memory, or stopped answering.'), again: t('Open it again') };
        default: return { title: t('This page didn\'t load'), body: t('{host} didn\'t answer properly. It is tried again by itself.', { host }), again: t('Try again') };
    }
}
const noticeText = (n: NonNullable<WebSnapshot['notice']>): string => ({
    not_listed: t('That link goes to a website that isn\'t on the list.'),
    signin: t('That page asks people to sign in. Signing in is turned off here.'),
    payment: t('That page is for paying. Paying is turned off here.'),
    download: t('Downloads are turned off here.'),
    new_site: t('That link goes to a website you haven\'t said yes to.'),
    open_now: t('You can open that link now.'),
}[n]);

export const WebSlot: React.FC<{ controller: WebController; appName: string; visible: boolean; fullscreen: boolean; onExitFullscreen: () => void }> = ({ controller: c, appName, visible, fullscreen, onExitFullscreen }) => {
    const s = useWebSnapshot(c)!;
    const [reporting, setReporting] = useState<string | null>(null); // the site it is about: the page behind the card may change
    const area = useRef<HTMLDivElement>(null);
    const host = s.host ?? '';
    const live = s.state === 'ready' || s.state === 'loading';
    useEffect(() => { if (!live) setReporting(null); }, [live, host]);
    // Closed only because nobody could see it (App Settings open over it for a minute): its place stays, or nothing would ever ask for it again.
    const away = s.state === 'closed' && s.away;
    const card = !(live || away) || s.share !== null || s.start !== null || reporting !== null;
    const still = usePagePlacement(c, area, visible && s.show === 'page' && !card, s.mobile, fullscreen ? 0 : PAGE_RADIUS);

    if (s.show !== 'page' || (s.state === 'closed' && !away)) return null;
    return (
        <section className={`cl-web${fullscreen ? ' cl-web--full' : ''}`} aria-label={host ? t('Website: {host}', { host }) : t('Website')}>
            <div className="cl-web-strip">
                <Globe size={14} aria-hidden="true" className="cl-web-strip__ic" />
                <span className="cl-web-strip__host" title={host}>{host}</span>
                <span className="cl-web-strip__say" role="status">
                    {s.notice ? <b>{noticeText(s.notice)}</b> : <><span className="cl-web-strip__who">{t('Chosen by this server\'s admins.')} </span><span className={s.warned ? 'cl-web-strip__warn' : undefined}>{t('Don\'t type passwords here.')}</span></>}
                </span>
                {s.notice === 'new_site' && <button type="button" className="cl-web-link" onClick={() => c.retry()}>{t('Look')}</button>}
                {live && s.input !== 'full' && <span className="cl-web-chip" title={s.input === 'view' ? t('Clicking and typing are turned off for this page') : t('You can scroll, but not click or type')}>{s.input === 'view' ? <Eye size={12} aria-hidden="true" /> : <Mouse size={12} aria-hidden="true" />}<span>{s.input === 'view' ? t('View only') : t('Scroll only')}</span></span>}
                {live && s.present && <span className="cl-web-chip cl-web-chip--on" title={t('When you click a link here, everyone following you goes there too')}><Radio size={12} aria-hidden="true" /><span>{t('Others follow you')}</span></span>}
                {live && <button type="button" className="cl-web-ib" aria-label={t('Report this website')} title={t('Report this website')} aria-pressed={reporting !== null} onClick={() => setReporting((v) => (v === null ? host : null))}><Flag size={14} aria-hidden="true" /></button>}
                {fullscreen && <button type="button" className="cl-web-ib" aria-label={t('Leave full screen')} title={t('Leave full screen (Esc)')} onClick={onExitFullscreen}><Minimize2 size={14} aria-hidden="true" /></button>}
                {s.state === 'loading' && <span className="cl-web-progress" aria-hidden="true" />}
            </div>
            <div className="cl-web-area">
                {/* Only the page's own rectangle: the native view sits exactly here. Enter takes the keyboard into the page, Esc brings it back. */}
                <div ref={area} className="cl-web-page" data-dark={s.dark || undefined} hidden={card}
                    {...(s.input !== 'view' && s.state === 'ready' ? { tabIndex: 0, role: 'button', 'aria-label': t('Press Enter to use the keyboard in this page. Esc comes back.'), onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); c.focusPage(); } } } : {})}>
                    {still && (still.url
                        ? <img className="cl-web-still" src={still.url} alt="" style={still.style} />
                        // No picture to stand in (the page was never on screen yet): said, never a blank rectangle.
                        : <p className="cl-web-waiting">{t('The page shows here again when what is over it closes.')}</p>)}
                </div>
                {card && (
                    s.state === 'asking' ? <Ask hosts={s.ask} host={host} app={appName} onAnswer={(y) => c.answer(y)} />
                        : s.state === 'stopped' ? <Stopped say={stoppedText(s.why ?? 'broken', host || t('The website'))} onAgain={() => c.retry()} />
                            : s.start !== null ? <Start ask={s.start} onAnswer={(u) => c.endStart(u)} />
                            : s.share !== null ? <Share url={s.share} onAnswer={(y) => c.endShare(y)} />
                                : <Report host={reporting ?? host} onSend={(r) => c.report(reporting ?? host, r)} onClose={() => setReporting(null)} />
                )}
            </div>
        </section>
    );
};

const Card: React.FC<{ title: string; children: React.ReactNode; actions?: React.ReactNode }> = ({ title, children, actions }) => (
    <div className="cl-web-card" role="group" aria-label={title}>
        <h3>{title}</h3>
        {children}
        {actions && <div className="cl-web-card__actions">{actions}</div>}
    </div>
);

const Ask: React.FC<{ host: string; hosts: string[]; app: string; onAnswer: (yes: boolean) => void }> = ({ host, hosts, app, onAnswer }) => {
    const more = hosts.filter((h) => h !== host);
    const first = hosts.includes(host) ? host : hosts[0] ?? host;
    const rest = hosts.includes(host) ? more : more.slice(1);
    return (
        <Card title={t('Show {host}?', { host: first })} actions={<>
            <ClButton variant="ghost" size="sm" onClick={() => onAnswer(false)}>{t('Not now')}</ClButton>
            <ClButton size="sm" onClick={() => onAnswer(true)}>{rest.length ? t('Show them') : t('Show it')}</ClButton>
        </>}>
            <p>{t('{app} shows a website here. {host} and the services it uses see your IP address, like when you open it in a browser.', { app, host: first })}</p>
            {rest.length > 0 && <><p>{t('Links in it can also lead to:')}</p><ul className="cl-web-card__list">{rest.map((h) => <li key={h}>{h}</li>)}</ul></>}
            <p className="cl-web-card__small">{t('Nothing loads until you say yes. We ask once for each website on this computer.')}</p>
        </Card>
    );
};

const Stopped: React.FC<{ say: Say; onAgain: () => void }> = ({ say, onAgain }) => (
    <Card title={say.title} actions={say.again && <ClButton size="sm" variant="ghost" onClick={onAgain}>{say.again}</ClButton>}><p>{say.body}</p></Card>
);

const Share: React.FC<{ url: string; onAnswer: (yes: boolean) => void }> = ({ url, onAnswer }) => (
    <Card title={t('Show this page to everyone here?')} actions={<>
        <ClButton variant="ghost" size="sm" onClick={() => onAnswer(false)}>{t('Cancel')}</ClButton>
        <ClButton size="sm" onClick={() => onAnswer(true)}>{t('Show to everyone')}</ClButton>
    </>}>
        <p>{t('They get this whole address. Check that nothing in it is private, such as something you searched for.')}</p>
        <p className="cl-web-card__url">{url}</p>
    </Card>
);

const WARN: Record<AddressWarning, () => string> = {
    typed: () => t('Something was typed on this website, and the address may carry it.'),
    script: () => t('The website made this address itself, not a link you pressed. It may hold a session ID.'),
    query: () => t('The part after ? or # can hold names, search words or a session ID.'),
    code: () => t('Part of this address looks like a code that may belong only to you.'),
};

/** §27: what a manager sees before the app gets the address of the open page. Focus starts on the safer choice. */
const Start: React.FC<{ ask: StartAsk; onAnswer: (url: string | null) => void }> = ({ ask, onAnswer }) => {
    const warnings = addressWarnings(ask);
    const short = withoutExtras(ask.url);
    const [cut, setCut] = useState(!!short && warnings.length > 0);
    const [picture, setPicture] = useState<string | null>(null);
    useEffect(() => {
        if (!ask.still) return;
        const url = URL.createObjectURL(new Blob([ask.still as BlobPart], { type: 'image/jpeg' }));
        setPicture(url);
        return () => URL.revokeObjectURL(url);
    }, [ask.still]);
    const url = cut && short ? short : ask.url;
    const ref = useRef<HTMLDivElement>(null);
    useEscape(() => onAnswer(null));
    useEffect(() => { ref.current?.querySelector<HTMLButtonElement>('.cl-web-card__actions button')?.focus(); }, []);
    return (
        <div ref={ref} className="cl-web-card" role="alertdialog" aria-label={t('Use this as the starting page?')}>
            <h3>{t('Use this as the starting page?')}</h3>
            {picture && <img className="cl-web-card__shot" src={picture} alt={t('What you see of the page now')} />}
            {/* The whole address stays in view; what is left out is struck through. */}
            <p className="cl-web-card__url">{url}{url !== ask.url && ask.url.startsWith(url) && <s>{ask.url.slice(url.length)}</s>}</p>
            {warnings.length > 0 && <ul className="cl-web-card__warn" role="note">{warnings.map((w) => <li key={w}>{WARN[w]()}</li>)}</ul>}
            {short && <label className="cl-web-card__tick"><ClCheck checked={cut} onChange={(e) => setCut(e.target.checked)} /><span>{t('Save it without the part after ? or #')}</span></label>}
            <p className="cl-web-card__small">{t('Everyone who opens this page starts at this address. A struck-out part is not saved.')}</p>
            <div className="cl-web-card__actions">
                <ClButton variant="ghost" size="sm" onClick={() => onAnswer(null)}>{t('Cancel')}</ClButton>
                <ClButton size="sm" onClick={() => onAnswer(url)}>{t('Use this as the starting page')}</ClButton>
            </div>
        </div>
    );
};

const REASONS: Array<[WebReportReason, () => string]> = [['adult', () => t('Adult or sexual')], ['harmful', () => t('Harmful or violent')], ['scam', () => t('A scam, or it asks for passwords')], ['other', () => t('Something else')]];
const Report: React.FC<{ host: string; onSend: (r: WebReportReason) => Promise<boolean>; onClose: () => void }> = ({ host, onSend, onClose }) => {
    const [pick, setPick] = useState<WebReportReason | null>(null);
    const [done, setDone] = useState<'no' | 'busy' | 'yes' | 'failed'>('no');
    if (done === 'yes') return <Card title={t('Thank you')} actions={<ClButton size="sm" onClick={onClose}>{t('Back to the page')}</ClButton>}><p>{t('Cipherline looks at {host}. If it should not be here it is switched off for everyone.', { host })}</p></Card>;
    return (
        <Card title={t('Report {host}', { host })} actions={<>
            <ClButton variant="ghost" size="sm" onClick={onClose}>{t('Back to the page')}</ClButton>
            <ClButton size="sm" disabled={!pick || done === 'busy'} onClick={() => { if (!pick) return; setDone('busy'); void onSend(pick).then((ok) => setDone(ok ? 'yes' : 'failed')); }}>{t('Send')}</ClButton>
        </>}>
            <div className="cl-web-card__pick" role="radiogroup" aria-label={t('What is wrong with it?')}>
                {REASONS.map(([id, label]) => <label key={id}><input type="radio" name="cl-web-report" checked={pick === id} onChange={() => setPick(id)} /><span>{label()}</span></label>)}
            </div>
            <p className="cl-web-card__small">{t('Cipherline gets the website\'s name and this reason, not who sent it.')}</p>
            {done === 'failed' && <p className="cl-web-card__bad" role="alert">{t('That did not go through. Try again in a moment.')}</p>}
        </Card>
    );
};

interface Still { url: string | null; style: React.CSSProperties }
/** Keeps the native view on its rectangle, and swaps it for a still picture while something of ours lies over it. */
function usePagePlacement(c: WebController, ref: React.RefObject<HTMLDivElement | null>, on: boolean, mobile: boolean, radius: number): Still | null {
    const [still, setStill] = useState<Still | null>(null);
    const opt = useRef({ on, mobile, radius });
    opt.current = { on, mobile, radius };
    useEffect(() => {
        let raf = 0, lastCheck = 0, closeLook = 0, turn = 0;
        let over = false, waiting = false;
        let sent: string | null = null;
        let url: string | null = null;
        const drop = () => { if (url) URL.revokeObjectURL(url); url = null; setStill(null); };
        const look = () => { closeLook = performance.now() + 700; };
        const cover = (is: boolean, r: WebRect | null, box: DOMRect | undefined) => {
            if (is === over) return;
            over = is;
            const mine = ++turn;
            if (!is || !r || !box) { waiting = false; setTimeout(() => { if (mine === turn) drop(); }, 120); return; }
            // The picture first, so the page does not blink away; at most 150 ms, so a dialog is never stuck under it.
            waiting = true;
            void Promise.race([c.still(), new Promise<null>((ok) => setTimeout(() => ok(null), 150))]).then((b) => {
                if (mine !== turn) return;
                waiting = false;
                if (!b) { setStill({ url: null, style: {} }); return; }
                url = URL.createObjectURL(new Blob([b as BlobPart], { type: 'image/jpeg' }));
                setStill({ url, style: { left: r.x - box.left, top: r.y - box.top, width: r.width, height: r.height, borderRadius: r.radius } });
            });
        };
        const tick = (now: number) => {
            raf = requestAnimationFrame(tick);
            const el = ref.current;
            const o = opt.current;
            const box = el?.getBoundingClientRect();
            let r = o.on && el && box ? pageRect(box, o.mobile, o.radius) : null;
            // A small window stays where it is and the page ends beside it. Not while it is dragged: the page would
            // be laid out again at every step, so a still picture stands in until it is let go.
            if (r) for (const w of document.querySelectorAll(FLOATING)) if (!w.matches('[data-dragging], [data-covered]')) r = cutAround(r, w.getBoundingClientRect());
            if (!r) cover(false, null, undefined);
            else if (now - lastCheck > (now < closeLook ? 60 : 250)) {
                lastCheck = now;
                // Once something is found with the fine grid, only the fine grid may say it is gone: a narrow menu fits between the coarse points.
                cover(covered(r, now < closeLook || over ? 28 : 90, (x, y) => document.elementFromPoint(x, y), ours(el!))
                    || tooltipOver(r, document.querySelectorAll('[role="tooltip"]')), r, box);
            }
            if (waiting) return;
            const want = over ? null : r;
            const key = want ? `${want.x},${want.y},${want.width},${want.height},${want.radius}` : '-';
            if (key === sent) return;
            sent = key;
            c.place(want, box && box.width > 1 ? Math.round(box.width) : undefined);
        };
        raf = requestAnimationFrame(tick);
        const mo = new MutationObserver(look);
        mo.observe(document.body, { childList: true });
        const on_ = ['pointerdown', 'keydown', 'contextmenu', 'focusin'];
        for (const n of on_) document.addEventListener(n, look, true);
        return () => {
            cancelAnimationFrame(raf);
            mo.disconnect();
            for (const n of on_) document.removeEventListener(n, look, true);
            turn++;
            drop();
            c.place(null);
        };
    }, [c, ref]);
    return still;
}
