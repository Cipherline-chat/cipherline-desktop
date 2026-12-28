/**
 * The bot directory (docs/plans/bot-directory.md section 1): one searchable list of bots Cipherline reviewed before
 * listing. Browse (search, categories, sort, cards) and detail (what it does, its commands, what it asks for, links,
 * report) in one dialog; "Add to server" hands the bot to the normal install review (consent preview), where every
 * rule is enforced again by the server.
 *
 * Privacy: searches go to our server only to fetch matches; nothing is stored, logged or used to recommend.
 */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, BadgeCheck, Bot, Check, ExternalLink, Flag, Loader2, Search, ShieldCheck, Store, X } from 'lucide-react';
import { Bots, permsFromString } from '@cipherline/shared';
import { ClButton, ClModal, ClRadioGroup, ClSearch, ClSelect, ClTextarea } from '../cl';
import { DialogBody, DialogError, DialogFooter, DialogHeader, DialogOk } from '../dialog/DialogFrame';
import { appsApi, AppsApiError } from '../../utils/apps/appsApi';
import { safeAppName } from '../../utils/apps/appMessageModel';
import { bandLabel, categoryLabel, describeBlocks, languageName, REPORT_REASON_LABELS, SORT_LABELS } from '../../utils/apps/botDirectory';
import { openExternalLink } from '../../utils/openExternalLink';
import { AppAvatar, AppTag } from './AppIdentity';
import { hueOf } from '../../utils/apps/botHue';
import { useBotImage } from '../../utils/apps/useBotImage';
import { BotConsentList } from './BotConsent';
import { RatingBadge, StoreReviewsSection } from './StoreReviews';
import { t } from '../../i18n';
import './bot-directory.css';

type Card = Bots.BotDirectoryCard;
type Detail = Bots.BotDirectoryDetail;

export interface BotDirectoryProps {
    token: string;
    /** Why the viewer can't add bots, or null when they can. Shown on the Add button. */
    addBlockedReason: string | null;
    onAdd: (bot: Detail) => void;
    onClose: () => void;
    /** Bots this server already has: they are marked "Added". */
    addedIds?: ReadonlySet<string>;
    /** "Use an install link" in the footer (Server settings only). */
    onUseLink?: () => void;
    /** Open straight on one bot (Back from the install review). */
    initialBotId?: string | null;
}

function errText(e: unknown): string {
    if (e instanceof AppsApiError) {
        if (e.code === 'RATE_LIMITED') return t('Slow down a little, then try again.');
        if (e.code === 'NOT_FOUND') return t('This bot is not in the store any more.');
        if (e.code === 'OFFLINE') return t('You are offline. Check your connection.');
        if (e.code === 'MIGRATION_PENDING' || e.code === 'UNAVAILABLE') return t('The Cipherline Store is not available yet.');
    }
    return t('That did not work. Try again.');
}

const AdultTag: React.FC = () => <span className="bdir-adult" title={t('For adults only')}>{t('18+')}</span>;

export const BotDirectory: React.FC<BotDirectoryProps> = ({ token, addBlockedReason, onAdd, onClose, onUseLink, initialBotId, addedIds }) => (
    <ClModal open onClose={onClose} width={1040} label={t('Cipherline Store')} cardClassName="dlg-card bdir-modal">
        <DialogHeader
            icon={<Store size={18} />}
            title={t('Cipherline Store')}
            subtitle={t('Every bot here was reviewed by Cipherline before it was listed.')}
            trailing={<button type="button" className="bdir-x" onClick={onClose} aria-label={t('Close')}><X size={18} /></button>}
        />
        <BotStoreBrowser token={token} addBlockedReason={addBlockedReason} onAdd={onAdd} initialBotId={initialBotId} addedIds={addedIds} />
        <DialogFooter hint={<><ShieldCheck size={14} aria-hidden="true" /> {t('We never keep what you search.')}</>}>
            {onUseLink && <ClButton size="sm" variant="ghost" onClick={onUseLink}>{t('Use an install link')}</ClButton>}
            <ClButton size="sm" variant="ghost" onClick={onClose}>{t('Close')}</ClButton>
        </DialogFooter>
    </ClModal>
);

export interface BotStoreBrowserProps {
    token: string;
    addBlockedReason: string | null;
    onAdd: (bot: Detail) => void;
    initialBotId?: string | null;
    /** Discover → Bots: the page header owns the search box, so the words come in here and no box is drawn. */
    query?: string;
    onClearQuery?: () => void;
    /** Discover → Bots: draws its own "Add to a server" control in place of the dialog's button. */
    renderAdd?: (bot: Detail) => React.ReactNode;
    /** Bots the server in question already has: their card and page say "Added". */
    addedIds?: ReadonlySet<string>;
    /** Open on this bot (keyed by nonce) when it changes. */
    openBot?: { botId: string; nonce: number } | null;
}

/**
 * Browse + detail, without a frame: the dialog above (Server Settings) and Discover's Bots tab (apps-store plan 2.2:
 * "the BotDirectory dialog becomes the Bots tab, same data and API") both draw this.
 */
export const BotStoreBrowser: React.FC<BotStoreBrowserProps> = ({ token, addBlockedReason, onAdd, initialBotId, query: outerQuery, onClearQuery, renderAdd, openBot, addedIds }) => {
    const embedded = outerQuery !== undefined;
    const [ownQuery, setOwnQuery] = useState('');
    const query = embedded ? outerQuery : ownQuery;
    const setQuery = (v: string) => { if (embedded) { if (!v) onClearQuery?.(); } else setOwnQuery(v); };
    const [debounced, setDebounced] = useState('');
    const [category, setCategory] = useState<string>('');
    const [sort, setSort] = useState<Bots.BotDirectorySort>('popular');
    const [items, setItems] = useState<Card[] | null>(null);
    const [cursor, setCursor] = useState<string | null>(null);
    const [loadingMore, setLoadingMore] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [counts, setCounts] = useState<Record<string, number>>({});
    const [total, setTotal] = useState(0);
    const [openId, setOpenId] = useState<string | null>(initialBotId ?? null);
    const req = useRef(0);
    const searchRef = useRef<HTMLInputElement>(null);
    const gridRef = useRef<HTMLDivElement>(null);
    const listScroll = useRef(0);
    const bodyRef = useRef<HTMLDivElement>(null);
    const lastOpened = useRef<string | null>(null);

    useEffect(() => { const h = window.setTimeout(() => setDebounced(query.trim().slice(0, Bots.BOT_DIRECTORY_LIMITS.queryMax)), 250); return () => window.clearTimeout(h); }, [query]);

    useEffect(() => {
        let live = true;
        appsApi.directoryCategories(token).then((r) => { if (live) { setCounts(Object.fromEntries(r.categories.map((c) => [c.id, c.count]))); setTotal(r.total); } }).catch(() => undefined);
        return () => { live = false; };
    }, [token]);

    const load = useCallback(async (more: boolean) => {
        const id = ++req.current;
        if (more) setLoadingMore(true); else { setItems(null); setCursor(null); }
        setError(null);
        try {
            const page = await appsApi.directory(token, { q: debounced || undefined, category: category || undefined, sort, cursor: more ? cursor ?? undefined : undefined });
            if (id !== req.current) return;
            setItems((prev) => (more && prev ? [...prev, ...page.items] : page.items));
            setCursor(page.next_cursor);
        } catch (e) {
            if (id !== req.current) return;
            setError(errText(e));
            if (!more) setItems([]);
        } finally { if (id === req.current) setLoadingMore(false); }
    }, [token, debounced, category, sort, cursor]);

    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload on the filters only, not on the cursor
    useEffect(() => { void load(false); }, [token, debounced, category, sort]);

    // "/" jumps to search from anywhere in the dialog (not while typing).
    useEffect(() => {
        const on = (e: KeyboardEvent) => {
            if (e.key !== '/' || openId || embedded) return;
            const el = document.activeElement as HTMLElement | null;
            if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
            e.preventDefault();
            searchRef.current?.focus();
        };
        window.addEventListener('keydown', on);
        return () => window.removeEventListener('keydown', on);
    }, [openId, embedded]);

    const appliedOpen = useRef<number | null>(null);
    useEffect(() => {
        if (!openBot || appliedOpen.current === openBot.nonce) return;
        appliedOpen.current = openBot.nonce;
        setOpenId(openBot.botId);
    }, [openBot]);

    const openBotCard = (id: string) => {
        listScroll.current = bodyRef.current?.scrollTop ?? 0;
        lastOpened.current = id;
        setOpenId(id);
    };
    const back = () => setOpenId(null);
    // Back restores the list's scroll and the focus on the card that was opened.
    useLayoutEffect(() => {
        if (openId || !bodyRef.current) return;
        bodyRef.current.scrollTop = listScroll.current;
        const id = lastOpened.current;
        if (id) gridRef.current?.querySelector<HTMLElement>(`[data-bot="${CSS.escape(id)}"]`)?.focus();
    }, [openId]);

    // Arrow keys move between cards like a grid.
    const onGridKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
        const cards = Array.from(gridRef.current?.querySelectorAll<HTMLElement>('.bdir-card-btn') ?? []);
        const i = cards.indexOf(document.activeElement as HTMLElement);
        if (i < 0) return;
        const cols = Math.max(1, getComputedStyle(gridRef.current!).gridTemplateColumns.split(' ').length);
        const next = e.key === 'ArrowLeft' ? i - 1 : e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowUp' ? i - cols : e.key === 'ArrowDown' ? i + cols : e.key === 'Home' ? 0 : cards.length - 1;
        if (next >= 0 && next < cards.length) { e.preventDefault(); cards[next].focus(); }
    };

    const sortOptions = useMemo(() => Bots.BOT_DIRECTORY_SORTS.map((s) => ({ value: s, label: SORT_LABELS[s]() })), []);

    return (
        <div className={`bdir-body${embedded ? ' bdir-body--embedded' : ''}`}>
            {openId ? (
                <BotDetailView key={openId} token={token} botId={openId} onBack={back} addBlockedReason={addBlockedReason} onAdd={onAdd} renderAdd={renderAdd} added={addedIds?.has(openId) ?? false} />
            ) : (
                <div className="bdir-browse">
                    {/* The dialog holds bots only; Discover draws Servers / Apps / Bots tabs around this (apps-store plan 2.2). */}
                    {!embedded && (
                        <div className="bdir-tabs" role="tablist" aria-label={t('Store sections')}>
                            <button type="button" role="tab" aria-selected="true" className="bdir-tab is-on" tabIndex={0}><Bot size={15} aria-hidden="true" /> {t('Bots')}</button>
                        </div>
                    )}
                    {!embedded && <div className="bdir-toolbar">
                        <div className="bdir-search">
                            <ClSearch
                                ref={searchRef}
                                icon={<Search size={16} aria-hidden="true" />}
                                value={query}
                                autoFocus
                                maxLength={Bots.BOT_DIRECTORY_LIMITS.queryMax}
                                onChange={(e) => setQuery(e.target.value)}
                                onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.preventDefault(); e.stopPropagation(); setQuery(''); } }}
                                placeholder={t('Search bots')}
                                aria-label={t('Search bots')}
                            />
                        </div>
                        <ClSelect<Bots.BotDirectorySort> className="bdir-sort" value={sort} onChange={setSort} options={sortOptions} ariaLabel={t('Sort')} />
                    </div>}
                    <div className="bdir-split">
                        <nav className="bdir-cats" aria-label={t('Categories')}>
                            <button type="button" className={`bdir-cat${category === '' ? ' is-on' : ''}`} aria-pressed={category === ''} onClick={() => setCategory('')}>
                                <span>{t('All bots')}</span>{total > 0 && <span className="bdir-cat-n">{total}</span>}
                            </button>
                            {Bots.BOT_DIRECTORY_CATEGORIES.map((c) => (
                                <button key={c} type="button" className={`bdir-cat${category === c ? ' is-on' : ''}`} aria-pressed={category === c} onClick={() => setCategory(c)}>
                                    <span>{categoryLabel(c)}</span>{counts[c] ? <span className="bdir-cat-n">{counts[c]}</span> : null}
                                </button>
                            ))}
                        </nav>
                        <div className="bdir-results" ref={bodyRef}>
                            {/* Discover → Bots: no toolbar row (the page header has the search), so Sort sits over the results. */}
                            {embedded && (
                                <div className="bdir-results-bar">
                                    <span className="bdir-results-n">{items && items.length > 0 && !debounced ? t('{count, plural, one {# bot} other {# bots}}', { count: category ? (counts[category] ?? items.length) : total || items.length }) : ''}</span>
                                    <ClSelect<Bots.BotDirectorySort> className="bdir-sort" value={sort} onChange={setSort} options={sortOptions} ariaLabel={t('Sort')} />
                                </div>
                            )}
                            {error && <DialogError>{error} <button type="button" className="bdir-retry" onClick={() => void load(false)}>{t('Try again')}</button></DialogError>}
                            {items === null ? (
                                <div className="bdir-grid" aria-busy="true" aria-label={t('Loading bots')}>
                                    {Array.from({ length: 9 }, (_, i) => <div key={i} className="bdir-card bdir-card--skel" />)}
                                </div>
                            ) : items.length === 0 && !error ? (
                                <div className="bdir-empty">
                                    <Search size={22} aria-hidden="true" />
                                    <div className="bdir-empty-title">{debounced ? t('No bots match "{q}"', { q: debounced }) : t('No bots here yet')}</div>
                                    <div className="bdir-empty-sub">{debounced || category ? t('Try another word or category.') : t('Bots appear here once Cipherline has reviewed them.')}</div>
                                    {(debounced || category) && <ClButton size="sm" variant="ghost" onClick={() => { setQuery(''); setCategory(''); }}>{t('Clear search')}</ClButton>}
                                </div>
                            ) : (
                                <>
                                    <div className="bdir-grid" ref={gridRef} onKeyDown={onGridKey} role="list">
                                        {items.map((b) => <BotCard key={b.application_id} bot={b} token={token} added={addedIds?.has(b.application_id) ?? false} onOpen={() => openBotCard(b.application_id)} />)}
                                    </div>
                                    {cursor && (
                                        <div className="bdir-more">
                                            <ClButton size="sm" variant="ghost" disabled={loadingMore} onClick={() => void load(true)}>
                                                {loadingMore ? <><Loader2 size={14} className="app-spin" aria-hidden="true" /> {t('Loading…')}</> : t('Show more')}
                                            </ClButton>
                                        </div>
                                    )}
                                </>
                            )}
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

/** The bot's approved picture, or its letter avatar. */
const BotIcon: React.FC<{ appId: string; name: string; image: Bots.BotDirectoryImage | null; token: string | null; size: number }> = ({ appId, name, image, token, size }) => {
    const url = useBotImage(appId, 'icon', image, token);
    if (!url) return <AppAvatar id={appId} name={name} size={size} />;
    return <img className="bdir-icon" src={url} alt="" width={size} height={size} style={{ width: size, height: size }} />;
};

/** Wide picture at the top of a bot's page. No banner: a soft band in the bot's own colour. */
const BotBanner: React.FC<{ appId: string; image: Bots.BotDirectoryImage | null; token: string | null }> = ({ appId, image, token }) => {
    const url = useBotImage(appId, 'banner', image, token);
    return (
        <div className="bdir-banner" data-empty={url ? undefined : ''} style={{ ['--app-hue' as string]: String(hueOf(appId)) }} aria-hidden="true">
            {url && <img src={url} alt="" />}
        </div>
    );
};

const BotCard: React.FC<{ bot: Card; token: string | null; added: boolean; onOpen: () => void }> = ({ bot, token, added, onOpen }) => {
    const name = safeAppName(bot.name, t('Bot'));
    return (
        <div role="listitem" className={`bdir-card${added ? ' bdir-card--added' : ''}`}>
            <button type="button" className="bdir-card-btn" data-bot={bot.application_id} onClick={onOpen} aria-label={added ? t('{bot}: {summary} (added)', { bot: name, summary: bot.summary }) : t('{bot}: {summary}', { bot: name, summary: bot.summary })}>
                <div className="bdir-card-top">
                    <BotIcon appId={bot.application_id} name={name} image={bot.icon} token={token} size={44} />
                    <div className="bdir-card-id">
                        <div className="bdir-card-name"><span className="bdir-name-text">{name}</span></div>
                        <div className="bdir-card-tags"><AppTag kind="app" verified={bot.verified} />{bot.adult && <AdultTag />}</div>
                    </div>
                    {added && <span className="bdir-added"><Check size={12} aria-hidden="true" /> {t('Added')}</span>}
                </div>
                <div className="bdir-card-sum">{bot.summary}</div>
                <div className="bdir-card-meta">
                    {bot.categories[0] && <span className="bdir-chip">{categoryLabel(bot.categories[0])}</span>}
                    <span className="bdir-card-right">
                        <RatingBadge rating={bot.rating} />
                        <span className="bdir-band">{bandLabel(bot.server_count_band)}</span>
                    </span>
                </div>
            </button>
        </div>
    );
};

const BotDetailView: React.FC<{ token: string; botId: string; onBack: () => void; addBlockedReason: string | null; onAdd: (b: Detail) => void; renderAdd?: (b: Detail) => React.ReactNode; added: boolean }> = ({ token, botId, onBack, addBlockedReason, onAdd, renderAdd, added }) => {
    const [bot, setBot] = useState<Detail | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [reporting, setReporting] = useState(false);
    const [reported, setReported] = useState(false);
    const [rating, setRating] = useState<{ average: number; count: number } | null | undefined>(undefined);
    const onSummary = useCallback((x: { average: number | null; count: number }) => setRating(x.count > 0 && x.average !== null ? { average: x.average, count: x.count } : null), []);
    const backRef = useRef<HTMLButtonElement>(null);

    useEffect(() => {
        let live = true;
        appsApi.directoryDetail(token, botId).then((d) => { if (live) setBot(d); }).catch((e) => { if (live) setError(errText(e)); });
        return () => { live = false; };
    }, [token, botId]);
    useEffect(() => { backRef.current?.focus(); }, []);

    const name = bot ? safeAppName(bot.name, t('Bot')) : '';
    const perms = bot ? permsFromString(bot.install.permissions) : 0n;
    const blocks = useMemo(() => describeBlocks(bot?.description ?? ''), [bot?.description]);
    const links = bot ? ([
        [t('Website'), bot.website_url],
        [t('Support'), bot.support_url],
        [t('Privacy policy'), bot.privacy_policy_url],
        [t('Terms'), bot.terms_of_service_url],
    ] as [string, string | null][]).filter(([, u]) => !!u) : [];

    return (
        <div className="bdir-detail">
            <div className="bdir-toolbar">
                <button ref={backRef} type="button" className="bdir-back" onClick={onBack}><ArrowLeft size={16} aria-hidden="true" /> {t('All bots')}</button>
            </div>
            <DialogBody className="bdir-detail-body">
                {error ? <DialogError>{error}</DialogError> : !bot ? (
                    <div className="bdir-detail-loading"><Loader2 size={18} className="app-spin" aria-hidden="true" /> {t('Loading…')}</div>
                ) : (
                    <div className="bdir-detail-grid">
                        <div className="bdir-detail-main">
                            <BotBanner appId={bot.application_id} image={bot.banner} token={token} />
                            <div className="bdir-hero">
                                <span className="bdir-hero-av"><BotIcon appId={bot.application_id} name={name} image={bot.icon} token={token} size={72} /></span>
                                <div className="bdir-hero-id">
                                    <h3 className="bdir-hero-name">{name}</h3>
                                    <div className="bdir-card-tags"><AppTag kind="app" verified={bot.verified} />{bot.adult && <AdultTag />}</div>
                                    <div className="bdir-hero-sum">{bot.summary}</div>
                                </div>
                            </div>
                            {blocks.length > 0 && (
                                <section className="bdir-section">
                                    <div className="app-section-label">{t('About')}</div>
                                    <div className="bdir-desc">
                                        {blocks.map((b, i) => b.kind === 'p'
                                            ? <div key={i} className="bdir-desc-p">{b.text}</div>
                                            : <ul key={i} className="bdir-desc-ul">{b.items.map((x, j) => <li key={j}>{x}</li>)}</ul>)}
                                    </div>
                                </section>
                            )}
                            {bot.commands.length > 0 && (
                                <section className="bdir-section">
                                    <div className="app-section-label">{t('Commands')}</div>
                                    <div className="bdir-cmds">
                                        {bot.commands.map((c) => (
                                            <div key={c.name} className="bdir-cmd"><span className="bdir-cmd-name">/{c.name}</span><span className="bdir-cmd-desc">{c.description}</span></div>
                                        ))}
                                    </div>
                                </section>
                            )}
                            <section className="bdir-section">
                                <div className="app-section-label">{t('What it asks for')}</div>
                                <BotConsentList botName={name} requested={perms} scopes={bot.install.cl_scopes} cap={null} />
                            </section>
                            <StoreReviewsSection token={token} kind="bot" listingId={bot.application_id} name={name} onSummary={onSummary} />
                        </div>
                        <aside className="bdir-side">
                            {renderAdd ? renderAdd(bot) : <>
                                <ClButton className="bdir-add" fullWidth disabled={!!addBlockedReason} onClick={() => onAdd(bot)}>{added ? <><Check size={15} aria-hidden="true" /> {t('Update permissions')}</> : t('Add to server')}</ClButton>
                                {addBlockedReason && <div className="bdir-add-why">{addBlockedReason}</div>}
                            </>}
                            <dl className="bdir-facts">
                                {(rating === undefined ? bot.rating : rating) && <div><dt>{t('Rating')}</dt><dd><RatingBadge rating={rating === undefined ? bot.rating : rating} /></dd></div>}
                                <div><dt>{t('Servers')}</dt><dd>{bot.server_count_band}</dd></div>
                                {bot.verified && <div><dt>{t('Verified')}</dt><dd className="bdir-verified"><BadgeCheck size={13} aria-hidden="true" /> {t('Cipherline checked who runs it')}</dd></div>}
                                <div><dt>{t('By')}</dt><dd>{bot.developer_name}</dd></div>
                                <div><dt>{t('Categories')}</dt><dd>{bot.categories.map(categoryLabel).join(', ')}</dd></div>
                                {bot.languages.length > 0 && <div><dt>{t('Replies in')}</dt><dd>{bot.languages.map((l) => languageName(l)).join(', ')}</dd></div>}
                                {bot.adult && <div><dt>{t('18+')}</dt><dd>{t('Works only in age-restricted channels')}</dd></div>}
                            </dl>
                            {links.length > 0 && (
                                <div className="bdir-links">
                                    {links.map(([label, url]) => (
                                        <button key={label} type="button" className="bdir-link" onClick={() => openExternalLink(url!)}>
                                            <ExternalLink size={13} aria-hidden="true" /> {label}
                                        </button>
                                    ))}
                                </div>
                            )}
                            {reported
                                ? <DialogOk>{t('Thanks. We review every report.')}</DialogOk>
                                : <button type="button" className="bdir-report" onClick={() => setReporting(true)}><Flag size={13} aria-hidden="true" /> {t('Report this bot')}</button>}
                        </aside>
                    </div>
                )}
            </DialogBody>
            {reporting && bot && <ReportBotDialog token={token} bot={bot} onClose={() => setReporting(false)} onDone={() => { setReporting(false); setReported(true); }} />}
        </div>
    );
};

const ReportBotDialog: React.FC<{ token: string; bot: Detail; onClose: () => void; onDone: () => void }> = ({ token, bot, onClose, onDone }) => {
    const [reason, setReason] = useState<Bots.BotDirectoryReportReason>('scam');
    const [note, setNote] = useState('');
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState<string | null>(null);
    const name = safeAppName(bot.name, t('Bot'));
    const send = async () => {
        setBusy(true); setErr(null);
        try {
            await appsApi.directoryReport(token, bot.application_id, { reason, note: note.trim() || undefined });
            onDone();
        } catch (e) {
            if (e instanceof AppsApiError && e.code === 'ALREADY_REPORTED') { onDone(); return; }
            setErr(errText(e));
        } finally { setBusy(false); }
    };
    return (
        <ClModal open onClose={onClose} width={460} label={t('Report {bot}', { bot: name })} cardClassName="dlg-card">
            <DialogHeader icon={<Flag size={18} />} tone="warn" title={t('Report {bot}', { bot: name })} subtitle={t('Cipherline staff read every report. The developer is not told who sent it.')} />
            <DialogBody className="dlg-body--fields">
                <ClRadioGroup<Bots.BotDirectoryReportReason>
                    value={reason}
                    onChange={setReason}
                    gap={10}
                    options={Bots.BOT_DIRECTORY_REPORT_REASONS.map((r) => ({ value: r, label: REPORT_REASON_LABELS[r]() }))}
                />
                <ClTextarea
                    className="bdir-report-note"
                    value={note}
                    maxLength={Bots.BOT_DIRECTORY_LIMITS.reportNoteMax}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder={t('Anything that helps us check (optional)')}
                    aria-label={t('Details')}
                    rows={3}
                />
            </DialogBody>
            {err && <DialogError>{err}</DialogError>}
            <DialogFooter hint={t('{n} of {max}', { n: note.length, max: Bots.BOT_DIRECTORY_LIMITS.reportNoteMax })}>
                <ClButton size="sm" variant="ghost" onClick={onClose}>{t('Cancel')}</ClButton>
                <ClButton size="sm" disabled={busy} onClick={() => void send()}>{busy ? t('Sending…') : t('Send report')}</ClButton>
            </DialogFooter>
        </ClModal>
    );
};

export default BotDirectory;
