/**
 * Discover → Apps (docs/plans/apps-store.md 2.2, renders 01 and 02): the app half of the Cipherline Store.
 *
 * Browse: a side list (Featured, the categories, Made by Cipherline, and "Adding to <server>" when Discover was
 * opened from a server's settings), the Featured hero, then "Made by Cipherline" and "Reviewed apps from other
 * developers" (empty until outside developers exist, so not drawn). The header's search box searches this tab.
 * App page: what it is, who made it and how it was checked, what it can and can never do, and "Add to a server",
 * which goes through the same consent sheet as Server Settings (miniapps/ui/consent.tsx).
 *
 * Only reviewed listings appear (the catalog has nothing else). Privacy: the catalog is one request with no search
 * words in it; searching happens on the device.
 */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Check, Gamepad2, LayoutGrid, Monitor, Play, RefreshCw, ShieldCheck, Smartphone, Sparkles, Star, CalendarClock, Volume2, X } from 'lucide-react';
import { ClButton } from '../../cl';
import { useToast } from '../../../contexts/ToastContext';
import { useAuth } from '../../../contexts/AuthContext';
import { isWithdrawn, loadServerAppsCatalog, miniappsApi, MiniappsApiError } from '../../../miniapps/api';
import { withdrawnText } from '../../../miniapps/ui/appErrText';
import { AppTile, MiniAppTag } from '../../../miniapps/ui/AppIdentity';
import { InstallConsentSheet } from '../../../miniapps/ui/consent';
import { useMiniappsUsable } from '../../../miniapps/usable';
import { platformLabel } from '../../../miniapps/platformWords';
import { describeBlocks } from '../../../utils/apps/botDirectory';
import { RatingBadge, StoreReviewsSection } from '../../apps/StoreReviews';
import { AddToServerMenu, type ServerAccess } from './AddToServerMenu';
import {
    bandText, canRows, summaryOf, CATEGORY_LABELS, filterStoreApps, heroApp, neverRows, SHAPE_LABELS, toStoreApp, usedCategories, visibleApps,
    type StoreApp, type StoreAppCategory,
} from './storeApps';
import { serversWith, useInstalledByServer } from './useInstalled';
import { t } from '../../../i18n';
import '../../../miniapps/ui/miniapps.css';
import { unknownAppError } from '../../../miniapps/ui/appErrText';
import { Screenshots, StoreImage } from './StorePictureViews';

type Section = StoreAppCategory | 'featured' | 'cipherline';

const SECTION_ICON: Record<Section, React.ReactNode> = {
    featured: <Star size={16} aria-hidden="true" />,
    games: <Gamepad2 size={16} aria-hidden="true" />,
    watch: <Play size={16} aria-hidden="true" />,
    plan: <CalendarClock size={16} aria-hidden="true" />,
    voice: <Volume2 size={16} aria-hidden="true" />,
    other: <LayoutGrid size={16} aria-hidden="true" />,
    cipherline: <ShieldCheck size={16} aria-hidden="true" />,
};

function errText(e: unknown): string {
    const code = e instanceof MiniappsApiError ? e.code : '';
    if (code === 'FORBIDDEN') return t('You need Manage Apps in that server.');
    if (code === 'MINIAPP_ALREADY_INSTALLED') return t('That server already has this app.');
    if (code === 'RATE_LIMITED') return t('Slow down a little, then try again.');
    if (code === 'MINIAPP_DISABLED') return isWithdrawn(e) ? withdrawnText() : t('Cipherline turned this app off.');
    if (code === 'OFFLINE') return t('You are offline. Try again when you are back.');
    return unknownAppError(e);
}

export const TrustBadge: React.FC<{ trust: StoreApp['trust'] }> = ({ trust }) => (
    <span className={`dst-trust${trust === 'reviewed' ? ' dst-trust--reviewed' : ''}`}>
        <ShieldCheck size={12} aria-hidden="true" />{trust === 'by_cipherline' ? t('By Cipherline') : t('Reviewed')}
    </span>
);

const PlatformLine: React.FC<{ app: StoreApp }> = ({ app }) => (
    <span className="dst-platform">{app.platforms.includes('desktop') ? <Monitor size={13} aria-hidden="true" /> : <Smartphone size={13} aria-hidden="true" />}{platformLabel(app.platforms)}</span>
);

export const DiscoverApps: React.FC<{
    token: string | null;
    query: string;
    onClearQuery: () => void;
    access: ServerAccess;
    /** Opened from a server's settings: Add goes straight there, and the side list says so. */
    presetServerId: string | null;
    onClearPreset: () => void;
    /** An app to open on arrival (by app id), keyed by nonce. */
    openApp?: { appId: string; nonce: number } | null;
    /** After an install: open that server (Dashboard). */
    onOpenServer: (serverId: string, name: string) => void;
}> = ({ token, query, onClearQuery, access, presetServerId, onClearPreset, openApp, onOpenServer }) => {
    const toast = useToast();
    const ageStatus = (useAuth() as { user?: { age_status?: string } | null }).user?.age_status ?? null;
    const usable = useMiniappsUsable(token);
    const [apps, setApps] = useState<StoreApp[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [section, setSection] = useState<Section>('featured');
    const [openId, setOpenId] = useState<string | null>(null);
    const [consent, setConsent] = useState<{ app: StoreApp; serverId: string } | null>(null);
    const [busy, setBusy] = useState(false);
    const [consentErr, setConsentErr] = useState<string | null>(null);
    const listScroll = useRef(0);
    const bodyRef = useRef<HTMLDivElement>(null);
    const lastOpened = useRef<string | null>(null);

    const load = useCallback(async () => {
        if (!token) return;
        setError(null);
        try {
            const list = await loadServerAppsCatalog(token);
            setApps(list.map(toStoreApp));
        } catch (e) {
            setApps([]);
            setError(e instanceof MiniappsApiError && e.code === 'OFFLINE' ? t('You are offline. Check your connection.') : t('Apps didn’t load. Try again.'));
        }
    }, [token]);
    useEffect(() => { void load(); }, [load]);

    const appliedOpen = useRef<number | null>(null);
    useEffect(() => {
        if (!openApp || appliedOpen.current === openApp.nonce) return;
        appliedOpen.current = openApp.nonce;
        setOpenId(openApp.appId);
    }, [openApp]);

    const shown = useMemo(() => visibleApps(apps ?? [], ageStatus), [apps, ageStatus]);
    const cats = useMemo(() => usedCategories(shown), [shown]);
    const searching = query.trim().length > 0;
    const list = useMemo(() => filterStoreApps(shown, query, searching ? null : section), [shown, query, searching, section]);
    const hero = !searching && section === 'featured' ? heroApp(shown) : null;
    const mine = list.filter((a) => a.trust === 'by_cipherline');
    const others = list.filter((a) => a.trust === 'reviewed');
    const opened = openId ? shown.find((a) => a.app_id === openId) ?? null : null;

    /** Which of your servers already have which apps (one request answers for every app). */
    const fetchInstalled = useMemo(() => token ? async (sid: string) => (await miniappsApi.installs(token, sid)).installs.map((i) => i.app_id) : null, [token]);
    const { byServer, learn, mark } = useInstalledByServer(fetchInstalled, presetServerId);

    const startAdd = (app: StoreApp, serverId: string) => { setConsentErr(null); setConsent({ app, serverId }); };
    const install = async () => {
        if (!token || !consent) return;
        const { app, serverId } = consent;
        setBusy(true); setConsentErr(null);
        try {
            await miniappsApi.install(token, serverId, { app_id: app.app_id, capabilities: app.entry.manifest.capabilities });
            setConsent(null);
            mark(serverId, app.app_id);
            const name = access.servers.find((s) => s.server_id === serverId)?.name ?? t('your server');
            toast.push({ kind: 'success', message: t('{app} is in {server}. Find it in the Apps section of the channel list.', { app: app.name, server: name }), action: { label: t('Open server'), onClick: () => onOpenServer(serverId, name) } });
        } catch (e) {
            setConsentErr(errText(e));
        } finally { setBusy(false); }
    };

    const open = (a: StoreApp) => {
        listScroll.current = bodyRef.current?.scrollTop ?? 0;
        lastOpened.current = a.app_id;
        setOpenId(a.app_id);
    };
    useLayoutEffect(() => {
        if (openId || !bodyRef.current) return;
        bodyRef.current.scrollTop = listScroll.current;
        const id = lastOpened.current;
        if (id) bodyRef.current.querySelector<HTMLElement>(`[data-app="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
    }, [openId]);

    const presetServer = presetServerId ? access.servers.find((s) => s.server_id === presetServerId) ?? null : null;
    const blocked = !usable.canInstall ? t('Adding apps isn’t open to your account yet.') : null;
    const addButton = (a: StoreApp, size: 'sm' | 'md') => (
        <AddToServerMenu access={access} token={token} presetServerId={presetServerId} added={serversWith(byServer, a.app_id)} blockedReason={blocked}
            size={size} busy={busy && consent?.app.app_id === a.app_id} onPick={(sid) => startAdd(a, sid)} onOpen={(ids) => void learn(ids)} />
    );

    if (apps === null) {
        return (
            <div className="dst-layout">
                <div className="dst-main" aria-busy="true"><ul className="dst-grid" aria-label={t('Loading apps')}>{Array.from({ length: 4 }, (_, i) => <li key={i} className="dst-card dst-card--skel" />)}</ul></div>
            </div>
        );
    }

    return (
        <div className="dst-layout" data-testid="discover-apps">
            {!opened && (
                <nav className="dst-side" aria-label={t('App categories')}>
                    <div className="dst-side-h">{t('Apps')}</div>
                    {(['featured', ...cats, 'cipherline'] as Section[]).map((s) => (
                        <button key={s} type="button" className="dst-side-item" aria-pressed={!searching && section === s} onClick={() => { onClearQuery(); setSection(s); }}>
                            {SECTION_ICON[s]}<span>{s === 'featured' ? t('Featured') : s === 'cipherline' ? t('Made by Cipherline') : CATEGORY_LABELS[s]()}</span>
                        </button>
                    ))}
                    {presetServer && (
                        <>
                            <div className="dst-side-h">{t('For a server')}</div>
                            <div className="dst-side-preset">
                                <Sparkles size={16} aria-hidden="true" />
                                <span>{t('Adding to: {server}', { server: presetServer.name })}</span>
                                <button type="button" className="dst-side-x" onClick={onClearPreset} aria-label={t('Stop adding to {server}', { server: presetServer.name })}><X size={14} /></button>
                            </div>
                        </>
                    )}
                </nav>
            )}
            <div className="dst-main" ref={bodyRef}>
                {error && (
                    <div className="dsc-empty" role="alert">
                        <span className="dsc-empty-ic" aria-hidden="true"><LayoutGrid size={22} /></span>
                        <div className="dsc-empty-title">{t('Apps didn’t load')}</div>
                        <div className="dsc-empty-text">{error}</div>
                        <ClButton size="sm" variant="ghost" onClick={() => void load()}><RefreshCw size={14} />{t('Try again')}</ClButton>
                    </div>
                )}
                {opened ? (
                    <AppPage token={token} app={opened} onBack={() => setOpenId(null)} addButton={addButton(opened, 'md')} />
                ) : !error && list.length === 0 ? (
                    <div className="dsc-empty" data-testid="dst-empty">
                        <span className="dsc-empty-ic" aria-hidden="true"><LayoutGrid size={22} /></span>
                        <div className="dsc-empty-title">{searching ? t('No apps match “{q}”', { q: query.trim() }) : t('No apps here yet')}</div>
                        <div className="dsc-empty-text">{searching ? t('Try another word.') : t('Apps show up here once Cipherline has checked them.')}</div>
                        {searching && <ClButton size="sm" variant="ghost" onClick={onClearQuery}>{t('Clear search')}</ClButton>}
                    </div>
                ) : !error && (
                    <>
                        {hero && (
                            <section className={hero.banner ? 'dst-hero dst-hero--art' : 'dst-hero'} aria-label={t('Featured app')}>
                                {hero.banner && <StoreImage picture={hero.banner} alt="" className="dst-hero-banner" />}
                                <button type="button" className="dst-hero-open" onClick={() => open(hero)} aria-label={t('Open {app}', { app: hero.name })} />
                                <AppTile appId={hero.app_id} name={hero.name} size={72} className="dst-hero-tile" />
                                <div className="dst-hero-text">
                                    <div className="dst-hero-name">{hero.name} <MiniAppTag /> <TrustBadge trust={hero.trust} /></div>
                                    <p className="dst-hero-sum">{summaryOf(hero.description)}</p>
                                    <PlatformLine app={hero} />
                                </div>
                                <div className="dst-hero-cta">{addButton(hero, 'md')}</div>
                            </section>
                        )}
                        {(searching ? list : mine).length > 0 && (
                            <section className="dsc-sec" aria-labelledby="dst-mine-h">
                                <h2 id="dst-mine-h" className="dst-sec-h">
                                    {searching ? t('{count, plural, one {# app} other {# apps}}', { count: list.length }) : section === 'featured' || section === 'cipherline' ? t('Made by Cipherline') : CATEGORY_LABELS[section as StoreAppCategory]()}
                                    {!searching && <span className="dst-sec-n">{t('{count, plural, one {# app} other {# apps}}', { count: mine.length })}</span>}
                                </h2>
                                <ul className="dst-grid">{(searching ? list : mine).map((a) => <AppCard key={a.app_id} app={a} onOpen={() => open(a)} add={addButton(a, 'sm')} />)}</ul>
                            </section>
                        )}
                        {!searching && others.length > 0 && (
                            <section className="dsc-sec" aria-labelledby="dst-others-h">
                                <h2 id="dst-others-h" className="dst-sec-h">{t('Reviewed apps from other developers')}<span className="dst-sec-n">{t('Cipherline checked each version')}</span></h2>
                                <ul className="dst-grid">{others.map((a) => <AppCard key={a.app_id} app={a} onOpen={() => open(a)} add={addButton(a, 'sm')} />)}</ul>
                            </section>
                        )}
                    </>
                )}
            </div>
            <InstallConsentSheet open={!!consent} manifest={consent?.app.entry.manifest ?? null} busy={busy} error={consentErr}
                onCancel={() => setConsent(null)} onInstall={() => void install()} />
        </div>
    );
};

const AppCard: React.FC<{ app: StoreApp; onOpen: () => void; add: React.ReactNode }> = ({ app, onOpen, add }) => (
    <li className="dst-card" data-testid="dst-card" data-slug={app.slug}>
        <button type="button" className="dst-card-open" data-app={app.app_id} onClick={onOpen} aria-label={t('{app}: {summary}', { app: app.name, summary: summaryOf(app.description) })} />
        {app.banner && <StoreImage picture={app.banner} alt="" className="dst-card-banner" />}
        <div className="dst-card-top">
            <AppTile appId={app.app_id} name={app.name} size={48} />
            <div className="dst-card-id">
                <div className="dst-card-name"><span className="dst-card-name-text">{app.name}</span><MiniAppTag /></div>
                <TrustBadge trust={app.trust} />
            </div>
        </div>
        <p className="dst-card-sum">{summaryOf(app.description)}</p>
        <div className="dst-card-foot">
            <span className="dst-card-meta"><PlatformLine app={app} /><RatingBadge rating={app.rating} /></span>
            <div className="dst-card-add">{add}</div>
        </div>
    </li>
);

const AppPage: React.FC<{ token: string | null; app: StoreApp; onBack: () => void; addButton: React.ReactNode }> = ({ token, app, onBack, addButton }) => {
    const [live, setLive] = useState<{ average: number; count: number } | null | undefined>(undefined);
    useEffect(() => { setLive(undefined); }, [app.app_id]);
    const onSummary = useCallback((x: { average: number | null; count: number }) => setLive(x.count > 0 && x.average !== null ? { average: x.average, count: x.count } : null), []);
    const rating = live === undefined ? app.rating : live;
    const backRef = useRef<HTMLButtonElement>(null);
    useEffect(() => { backRef.current?.focus({ preventScroll: true }); }, [app.app_id]);
    const blocks = useMemo(() => describeBlocks(app.description), [app.description]);
    const band = bandText(app.server_count_band);
    return (
        <article className="dst-page" data-testid="dst-app-page" aria-labelledby="dst-page-h">
            <button ref={backRef} type="button" className="dst-back" onClick={onBack}><ArrowLeft size={16} aria-hidden="true" /> {t('Apps')}</button>
            <div className="dst-page-grid">
                <div className="dst-page-main">
                    {app.banner && <StoreImage picture={app.banner} alt={t('{app} banner', { app: app.name })} className="dst-page-banner" />}
                    <header className="dst-page-head">
                        <AppTile appId={app.app_id} name={app.name} size={88} className="dst-page-tile" />
                        <div className="dst-page-id">
                            <h2 id="dst-page-h" className="dst-page-name">{app.name} <MiniAppTag /> <TrustBadge trust={app.trust} /></h2>
                            <div className="dst-page-by">
                                {t('by {developer}', { developer: app.developer_name })}
                                {band && <> · {band}</>}
                                {rating && <> · <RatingBadge rating={rating} /></>}
                            </div>
                        </div>
                        <div className="dst-page-cta">{addButton}</div>
                    </header>
                    <Screenshots key={app.app_id} app={app.name} shots={app.screenshots} />
                    <section className="dst-page-about" aria-labelledby="dst-about-h">
                        <h3 id="dst-about-h" className="dst-h3">{t('About')}</h3>
                        {blocks.map((b, i) => b.kind === 'p'
                            ? <p key={i} className="dst-p">{b.text}</p>
                            : <ul key={i} className="dst-ul">{b.items.map((x, j) => <li key={j}>{x}</li>)}</ul>)}
                    </section>
                    {token && <StoreReviewsSection token={token} kind="app" listingId={app.app_id} name={app.name} onSummary={onSummary} />}
                </div>
                <aside className="dst-page-side">
                    <section className="dst-panel dst-panel--trust">
                        <div className="dst-panel-h"><ShieldCheck size={16} aria-hidden="true" />{app.trust === 'by_cipherline' ? t('Made by Cipherline') : t('Reviewed by Cipherline')}</div>
                        <p className="dst-panel-text">{app.trust === 'by_cipherline'
                            ? t('Cipherline built this app and signs every version. Cipherline only runs a version it signed.')
                            : t('Version {v} was checked by Cipherline staff and signed by Cipherline. A new version can’t run until it is checked too.', { v: app.version })}</p>
                    </section>
                    <section className="dst-panel">
                        <div className="dst-panel-h">{t('It can')}</div>
                        <ul className="dst-can">{canRows(app).map((r) => <li key={r}><Check size={15} aria-hidden="true" />{r}</li>)}</ul>
                        <div className="dst-panel-h dst-panel-h--gap">{t('It can never')}</div>
                        <ul className="dst-can dst-can--no">{neverRows(app).map((r) => <li key={r}><X size={15} aria-hidden="true" />{r}</li>)}</ul>
                        {app.kind === 'connected' && app.domains.length > 0 && (
                            <>
                                <div className="dst-panel-h dst-panel-h--gap">{t('Sends what you do in it to')}</div>
                                <ul className="dst-can dst-can--domains">{app.domains.map((d) => <li key={d}>{d}</li>)}</ul>
                            </>
                        )}
                    </section>
                    <section className="dst-panel">
                        <dl className="dst-facts">
                            {rating && <div><dt>{t('Rating')}</dt><dd><RatingBadge rating={rating} /></dd></div>}
                            <div><dt>{t('Works on')}</dt><dd>{platformLabel(app.platforms)}</dd></div>
                            <div><dt>{t('Opens as')}</dt><dd>{SHAPE_LABELS[app.shape]()}</dd></div>
                            <div><dt>{t('Version')}</dt><dd>{app.version}</dd></div>
                            <div><dt>{t('Price')}</dt><dd>{t('Free')}</dd></div>
                            <div><dt>{t('Ages')}</dt><dd>{app.age_rating}</dd></div>
                        </dl>
                    </section>
                </aside>
            </div>
        </article>
    );
};

export default DiscoverApps;
