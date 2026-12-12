import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Compass, Search, RefreshCw, Lock } from 'lucide-react';
import { ClButton, ClSearch, ClSelect } from '../cl';
import { useToast } from '../../contexts/ToastContext';
import { useEscape } from '../../hooks/useEscape';
import { CardSkeleton, ListingCard } from './DiscoverParts';
import { ServerPreviewDialog } from './ServerPreviewDialog';
import { ReportServerDialog } from './ReportServerDialog';
import { browse, categoryLabel, errorCode, errorText, getMeta, type BrowseResult, type DiscoveryMeta, type PublicListing } from './discoveryApi';
import { t } from '../../i18n';
import '../../styles/discover.css';

const PAGE = 24;
const SEARCH_DEBOUNCE_MS = 300;

/**
 * Discover: public servers anyone can join, each one approved by hand and each one still end-to-end encrypted.
 * A full-width page from the rail's compass, like Friends. Search, a category row, a language filter, the Featured
 * row (unfiltered first page only), then the grid. A card opens the preview; Join goes through the app's ordinary
 * join dialog with the listing's invite.
 *
 * `openSlug` is a request from outside (cipherline://discover/<name>, the website's "Open in Cipherline"): it opens
 * that server's preview over the page. Keyed by its nonce so the same link twice opens it twice.
 */
export const DiscoverPane: React.FC<{
    token: string | null;
    memberServerIds: ReadonlySet<string>;
    onJoinCode: (code: string) => void;
    onOpenServer: (serverId: string, name: string) => void;
    openSlug?: { slug: string; nonce: number } | null;
}> = ({ token, memberServerIds, onJoinCode, onOpenServer, openSlug }) => {
    const toast = useToast();
    // Read through a ref: the loader must not re-run (and refetch) just because the toast helper is a new object.
    const toastRef = useRef(toast);
    useEffect(() => { toastRef.current = toast; });
    const [meta, setMeta] = useState<DiscoveryMeta | null>(null);
    const [query, setQuery] = useState('');
    const [q, setQ] = useState('');
    const [category, setCategory] = useState('');
    const [language, setLanguage] = useState('');
    const [result, setResult] = useState<BrowseResult | null>(null);
    const [items, setItems] = useState<PublicListing[]>([]);
    const [loading, setLoading] = useState(true);
    const [loadingMore, setLoadingMore] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [preview, setPreview] = useState<{ slug: string; seed: PublicListing | null } | null>(null);
    const [reporting, setReporting] = useState<PublicListing | null>(null);
    const reqId = useRef(0);

    // Esc clears a typed search (a dialog open on top owns Esc first: it pushes its own layer).
    useEscape(() => setQuery(''), query.length > 0 && !preview && !reporting);

    useEffect(() => { getMeta(token).then(setMeta).catch(() => { /* chips fall back to the built-in list */ }); }, [token]);

    // Search waits for a pause in typing; the chips and the language act at once.
    useEffect(() => {
        const h = window.setTimeout(() => setQ(query.trim()), SEARCH_DEBOUNCE_MS);
        return () => window.clearTimeout(h);
    }, [query]);

    const load = useCallback(async (offset: number) => {
        const id = ++reqId.current;
        if (offset === 0) { setLoading(true); setError(null); } else setLoadingMore(true);
        try {
            const r = await browse(token, { q, category, language, offset, limit: PAGE });
            if (id !== reqId.current) return;
            setResult(r);
            setItems(prev => (offset === 0 ? r.items : [...prev, ...r.items.filter(n => !prev.some(p => p.server_id === n.server_id))]));
        } catch (e) {
            if (id !== reqId.current) return;
            // Not open to this account yet (tester preview): the same "almost here" state as before launch, not an error.
            if (offset === 0 && errorCode(e) === 'DISCOVERY_NOT_AVAILABLE') { setResult({ available: false, items: [], featured: [], total: 0, offset: 0, limit: PAGE }); setItems([]); return; }
            if (offset === 0) setError(errorText(e, t('Couldn’t load Discover. Check your connection and try again.')));
            else toastRef.current.push({ kind: 'error', message: errorText(e, t('Couldn’t load more servers. Try again.')) });
        } finally {
            if (id === reqId.current) { setLoading(false); setLoadingMore(false); }
        }
    }, [token, q, category, language]);

    // eslint-disable-next-line react-hooks/set-state-in-effect -- (re)load when a filter changes; results land when the request answers
    useEffect(() => { void load(0); }, [load]);

    const appliedSlugNonce = useRef<number | null>(null);
    useEffect(() => {
        if (!openSlug || appliedSlugNonce.current === openSlug.nonce) return;
        appliedSlugNonce.current = openSlug.nonce;
        setPreview({ slug: openSlug.slug, seed: null });
    }, [openSlug]);

    const categories = meta?.categories ?? ['gaming', 'tech', 'music', 'art', 'study', 'creators', 'languages', 'sports', 'other'].map(id => ({ id, label: id }));
    const languageOptions = useMemo(() => [
        { value: '', label: t('Any language') },
        ...(meta?.languages ?? []).map(l => ({ value: l.id, label: l.label })),
    ], [meta]);

    const filtered = !!(q || category || language);
    const featured = !filtered ? (result?.featured ?? []) : [];
    const featuredIds = new Set(featured.map(f => f.server_id));
    const rest = items.filter(i => !featuredIds.has(i.server_id));
    const isMember = (id: string) => memberServerIds.has(id);
    const open = (l: PublicListing) => setPreview({ slug: l.slug, seed: l });
    const clearFilters = () => { setQuery(''); setQ(''); setCategory(''); setLanguage(''); };

    return (
        <div className="dsc-root flex flex-col h-full bg-cl-abyss overflow-hidden" data-testid="discover-pane">
            <div className="dsc-head">
                <div className="dsc-col">
                    <div className="dsc-titlerow">
                        <div className="min-w-0">
                            <h1 className="dsc-title">{t('Discover')}</h1>
                            <p className="dsc-summary"><Lock size={12} aria-hidden="true" />{t('Public servers anyone can join. Every one is checked by Cipherline and stays end-to-end encrypted.')}</p>
                        </div>
                        <div className="dsc-search">
                            <ClSearch icon={<Search size={15} aria-hidden="true" />} value={query} onChange={e => setQuery(e.target.value)}
                                placeholder={t('Search servers')} aria-label={t('Search servers')} maxLength={60} spellCheck={false}
                                />
                        </div>
                    </div>
                    <div className="dsc-toolbar">
                        <div className="dsc-chips" role="group" aria-label={t('Category')}>
                            <button type="button" className="dsc-chip" aria-pressed={!category} onClick={() => setCategory('')}>{t('All')}</button>
                            {categories.map(c => (
                                <button key={c.id} type="button" className="dsc-chip" aria-pressed={category === c.id}
                                    onClick={() => setCategory(category === c.id ? '' : c.id)}>{categoryLabel(c.id, meta)}</button>
                            ))}
                        </div>
                        <div className="dsc-lang">
                            <ClSelect<string> value={language} options={languageOptions} onChange={setLanguage} ariaLabel={t('Language')} style={{ minWidth: 168 }} />
                        </div>
                    </div>
                </div>
            </div>

            <div className="dsc-body">
                <div className="dsc-col">
                    {loading ? (
                        <ul className="dsc-grid" aria-busy="true" aria-label={t('Loading servers')}>{Array.from({ length: 6 }, (_, i) => <CardSkeleton key={i} />)}</ul>
                    ) : error ? (
                        <div className="dsc-empty" role="alert">
                            <span className="dsc-empty-ic" aria-hidden="true"><Compass size={22} /></span>
                            <div className="dsc-empty-title">{t('Discover didn’t load')}</div>
                            <div className="dsc-empty-text">{error}</div>
                            <ClButton size="sm" variant="ghost" onClick={() => void load(0)}><RefreshCw size={14} />{t('Try again')}</ClButton>
                        </div>
                    ) : result && !result.available ? (
                        <div className="dsc-empty">
                            <span className="dsc-empty-ic" aria-hidden="true"><Compass size={22} /></span>
                            <div className="dsc-empty-title">{t('Discover is almost here')}</div>
                            <div className="dsc-empty-text">{t('Public servers will show up here soon. Server owners can already get ready in Server settings, Discovery.')}</div>
                        </div>
                    ) : items.length === 0 && featured.length === 0 ? (
                        <div className="dsc-empty" data-testid="dsc-empty">
                            <span className="dsc-empty-ic" aria-hidden="true"><Compass size={22} /></span>
                            <div className="dsc-empty-title">{filtered ? t('No servers match') : t('No servers listed yet')}</div>
                            <div className="dsc-empty-text">{filtered
                                ? t('Try another word, another category or any language.')
                                : t('Servers show up here once Cipherline has checked them. Own a server? Apply in Server settings, Discovery.')}</div>
                            {filtered && <ClButton size="sm" variant="ghost" onClick={clearFilters}>{t('Clear filters')}</ClButton>}
                        </div>
                    ) : (
                        <>
                            {featured.length > 0 && (
                                <section className="dsc-sec" aria-labelledby="dsc-featured-h">
                                    <h2 id="dsc-featured-h" className="dsc-sec-h">{t('Featured')}</h2>
                                    <ul className="dsc-grid dsc-grid--featured">
                                        {featured.map(l => <ListingCard key={l.server_id} listing={l} token={token} featured member={isMember(l.server_id)} onOpen={open} />)}
                                    </ul>
                                </section>
                            )}
                            {rest.length > 0 && (
                                <section className="dsc-sec" aria-labelledby="dsc-all-h">
                                    <h2 id="dsc-all-h" className="dsc-sec-h">
                                        {filtered ? t('{count, plural, one {# server} other {# servers}}', { count: result?.total ?? rest.length })
                                            : category ? categoryLabel(category, meta) : t('Popular')}
                                    </h2>
                                    <ul className="dsc-grid">
                                        {rest.map(l => <ListingCard key={l.server_id} listing={l} token={token} member={isMember(l.server_id)} onOpen={open} />)}
                                    </ul>
                                </section>
                            )}
                            {result && items.length < result.total && (
                                <div className="dsc-more-row">
                                    <ClButton variant="ghost" size="sm" disabled={loadingMore} onClick={() => void load(items.length)}>
                                        {loadingMore ? t('Loading…') : t('Show more servers')}</ClButton>
                                </div>
                            )}
                        </>
                    )}
                </div>
            </div>

            {preview && (
                <ServerPreviewDialog key={preview.slug} slug={preview.slug} seed={preview.seed} token={token} isMember={isMember}
                    onJoinCode={onJoinCode} onOpenServer={onOpenServer}
                    onReport={l => setReporting(l)}
                    onClose={() => setPreview(null)} />
            )}
            {reporting && (
                <ReportServerDialog listing={reporting} token={token}
                    onDone={() => toast.push({ kind: 'success', message: t('Thanks. Your report went to Cipherline’s safety team.') })}
                    onClose={() => setReporting(null)} />
            )}
        </div>
    );
};

export default DiscoverPane;
