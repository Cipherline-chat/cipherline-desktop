import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { Check, Clock, Compass, Copy, ExternalLink, Hourglass, CircleAlert, X, ArrowRight, Ban, Search } from 'lucide-react';
import { ClButton, ClConfirm, ClInput, ClSelect, ClTextarea } from '../../cl';
import { copyText } from '../../../utils/clipboard';
import { openExternalLink } from '../../../utils/openExternalLink';
import { DialogField } from '../../dialog/DialogExtras';
import { PageHeader } from '../kit/ModKit';
import { ServerGuideSwitch } from '../menu/ServerGuideSwitch';
import { ListingCard } from '../../discover/DiscoverParts';
import {
    cleanTagInput, errorCode, errorText, fieldProblems, getMeta, getOwnerView, saveCard, submitListing, withdrawListing, categoryLabel, cardLine, SUGGESTED_TAGS,
    type CardDraft, type DiscoveryMeta, type OwnerView, type ReadinessItem, type ReadinessTarget,
} from '../../discover/discoveryApi';
import { useToast } from '../../../contexts/ToastContext';
import { apiUrl } from '../../../utils/apiPath';
import type { ServerInfo } from '../../../hooks/useServers';
import { t } from '../../../i18n';
import '../../../styles/discover.css';

/** The listing fields staff review: changing one while listed sends the listing back for review (the API decides; this only warns). */
const REVIEWED: ReadonlyArray<keyof CardDraft> = ['slug', 'description', 'category', 'tags', 'language'];

interface Draft { slug: string; description: string; category: string; tags: string[]; language: string }

const fromView = (v: OwnerView): Draft => ({
    slug: v.listing?.slug ?? v.suggested_slug ?? '',
    description: v.listing?.description ?? v.listing?.tagline ?? '',
    category: v.listing?.category ?? 'gaming',
    tags: v.listing?.tags ?? [],
    language: v.listing?.language ?? 'en',
});

const sameTags = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Server settings → Discovery: apply to be listed in Discover and on cipherline.chat/s/<name>.
 *
 * Top: where the listing stands (not listed / waiting / changes asked / listed / removed) and the one next step.
 * Then the readiness list, every requirement with a plain reason and, when a setting fixes it, "Take me there"
 * (`onGoTo`), which opens that settings page and outlines the control. Then the card the owner writes, with a live
 * preview of the Discover card. Only the owner changes anything; managers see the page read-only (the API agrees).
 *
 * UX only: readiness is re-checked by the API on submit and on every public view; nothing here is trusted.
 */
export const DiscoveryTab: React.FC<{
    server: ServerInfo;
    token: string | null;
    onGoTo: (target: ReadinessTarget, item: ReadinessItem) => void;
}> = ({ server, token, onGoTo }) => {
    const toast = useToast();
    const [view, setView] = useState<OwnerView | null>(null);
    const [meta, setMeta] = useState<DiscoveryMeta | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [draft, setDraft] = useState<Draft | null>(null);
    const [tagInput, setTagInput] = useState('');
    const [problems, setProblems] = useState<Record<string, string>>({});
    const [busy, setBusy] = useState<null | 'save' | 'submit' | 'withdraw'>(null);
    const [confirm, setConfirm] = useState<null | 'review' | 'withdraw' | 'submit'>(null);
    const [adultChannels, setAdultChannels] = useState<string[]>([]);
    const ids = { slug: useId(), description: useId(), tags: useId() };

    const load = useCallback(async () => {
        setLoadError(null);
        try {
            const [v, m] = await Promise.all([getOwnerView(token, server.server_id), getMeta(token).catch(() => null)]);
            setView(v); setDraft(fromView(v)); if (m) setMeta(m);
        } catch (e) {
            setLoadError(errorText(e, t('Couldn’t load Discovery. Check your connection and try again.')));
        }
    }, [token, server.server_id]);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch on open; state is set when the request answers
    useEffect(() => { void load(); }, [load]);

    // The 18+ channels the readiness list names: their names, from the channel list the app already reads.
    const adultIds = view?.readiness.find(i => i.id === 'no_adult_channels' && !i.met)?.target_ids;
    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- clears the names when the requirement is met
        if (!adultIds?.length || !token) { setAdultChannels([]); return; }
        let live = true;
        axios.get(apiUrl`/servers/${server.server_id}/channels`, { headers: { Authorization: `Bearer ${token}` } })
            .then(r => {
                const list: Array<{ channel_id: string; name: string }> = Array.isArray(r.data) ? r.data : (r.data?.channels ?? []);
                if (live) setAdultChannels(list.filter(c => adultIds.includes(c.channel_id)).map(c => c.name));
            })
            .catch(() => { /* the count in the detail line still says it */ });
        return () => { live = false; };
    }, [adultIds?.join(','), token, server.server_id]); // eslint-disable-line react-hooks/exhaustive-deps

    const listing = view?.listing ?? null;
    const status = listing?.status ?? 'draft';
    const isOwner = !!view?.is_owner;
    const saved: Draft | null = view ? fromView(view) : null;
    const dirtyKeys = useMemo(() => {
        if (!draft || !saved) return [] as Array<keyof Draft>;
        return (Object.keys(draft) as Array<keyof Draft>).filter(k => k === 'tags' ? !sameTags(draft.tags, saved.tags) : draft[k] !== saved[k]);
    }, [draft, saved]);
    const dirty = dirtyKeys.length > 0 || !listing;
    const reviewedDirty = dirtyKeys.some(k => REVIEWED.includes(k));
    // One description, two editors: when Server settings changes it while this form is untouched, show the new text.
    const lastServerDescription = useRef(server.description ?? '');
    useEffect(() => {
        const now = server.description ?? '';
        if (now === lastServerDescription.current) return;
        lastServerDescription.current = now;
        if (view && !dirtyKeys.includes('description') && now.trim() !== (view.listing?.description ?? '').trim()) void load();
    }, [server.description, view, dirtyKeys, load]);
    const missing = view?.readiness.filter(i => !i.met) ?? [];
    const metCount = (view?.readiness.length ?? 0) - missing.length;

    if (loadError) {
        return (
            <div className="dsy">
                <PageHeader title={t('Discovery')} subtitle={t('Get your server listed in Discover')} />
                <div className="dsy-status" data-tone="bad">
                    <span className="dsy-status-ic"><CircleAlert size={18} /></span>
                    <div><div className="dsy-status-title">{t('Discovery didn’t load')}</div><div className="dsy-status-text">{loadError}</div>
                        <div className="dsy-status-acts"><ClButton size="sm" variant="ghost" onClick={() => void load()}>{t('Try again')}</ClButton></div></div>
                </div>
            </div>
        );
    }
    if (!view || !draft) {
        return <div className="dsy" aria-busy="true"><PageHeader title={t('Discovery')} subtitle={t('Get your server listed in Discover')} /><span className="dsc-skel w60" /><span className="dsc-skel w90" /></div>;
    }

    const set = <K extends keyof Draft>(k: K, v: Draft[K]) => { setDraft(d => (d ? { ...d, [k]: v } : d)); setProblems(p => { const n = { ...p }; delete n[k]; return n; }); };
    const addTag = () => {
        const tag = cleanTagInput(tagInput);
        setTagInput('');
        if (!tag || draft.tags.includes(tag) || draft.tags.length >= (meta?.limits.tags_max ?? 5)) return;
        set('tags', [...draft.tags, tag]);
    };

    const save = async (): Promise<OwnerView | null> => {
        setBusy('save'); setProblems({});
        try {
            const body: CardDraft = {};
            for (const k of (listing ? dirtyKeys : (Object.keys(draft) as Array<keyof Draft>))) (body as Record<string, unknown>)[k] = draft[k];
            const v = await saveCard(token, server.server_id, body);
            setView(v); setDraft(fromView(v));
            return v;
        } catch (e) {
            const p = fieldProblems(e);
            if (Object.keys(p).length) setProblems(p);
            else toast.push({ kind: 'error', message: errorText(e, t('Couldn’t save your listing. Try again.')) });
            return null;
        } finally { setBusy(null); }
    };

    const onSave = async () => {
        if (status === 'listed' && reviewedDirty) { setConfirm('review'); return; }
        const v = await save();
        if (v) toast.push({ kind: 'success', message: v.listing?.status === 'pending' && status !== 'pending' ? t('Saved. It’s back in the queue for review.') : t('Listing saved.') });
    };

    const onSubmit = async () => {
        if (dirty) { const v = await save(); if (!v) return; }
        setBusy('submit');
        try {
            const v = await submitListing(token, server.server_id);
            setView(v); setDraft(fromView(v));
            toast.push({ kind: 'success', message: t('Sent. Cipherline will review it, usually within a few days.') });
        } catch (e) {
            if (errorCode(e) === 'NOT_READY') void load();
            const p = fieldProblems(e);
            if (Object.keys(p).length) setProblems(p);
            toast.push({ kind: 'error', message: errorText(e, t('Couldn’t send it for review. Try again.')) });
        } finally { setBusy(null); }
    };

    const onWithdraw = async () => {
        setConfirm(null); setBusy('withdraw');
        try {
            const v = await withdrawListing(token, server.server_id);
            setView(v); setDraft(fromView(v));
            toast.push({ kind: 'success', message: status === 'listed' ? t('Your server is out of Discover. Its Discover link stopped working.') : t('Application withdrawn.') });
        } catch (e) {
            toast.push({ kind: 'error', message: errorText(e, t('Couldn’t do that. Try again.')) });
        } finally { setBusy(null); }
    };

    const canSubmit = isOwner && view.ready && ['draft', 'changes_requested', 'rejected'].includes(status);
    const limits = meta?.limits ?? { slug_min: 3, slug_max: 32, tagline_min: 10, tagline_max: 120, description_min: 10, description_max: 1000, tags_max: 5, tag_max_chars: 24 };
    const descMax = limits.description_max ?? 1000;
    const categories = meta?.categories ?? [];
    const languages = meta?.languages ?? [{ id: 'en', label: t('English') }];

    return (
        <div className="dsy" data-testid="discovery-tab">
            <PageHeader title={t('Discovery')} subtitle={t('List your server in Discover so people can find it and join. Every listing is checked by Cipherline first.')} />

            <StatusCard view={view} isOwner={isOwner} busy={busy} canSubmit={canSubmit} missingCount={missing.length}
                onSubmit={() => setConfirm('submit')} onWithdraw={() => setConfirm('withdraw')} />

            <section aria-labelledby="dsy-ready-h">
                <div className="dsy-sec-h"><h3 id="dsy-ready-h">{t('What a listed server needs')}</h3>
                    <span>{t('{met} of {total} done', { met: metCount, total: view.readiness.length })}</span></div>
                <p className="dsy-sec-lead">{t('These keep Discover safe for everyone who joins from it. Cipherline checks them again before every listing is shown, so a server that slips is hidden until it is fixed.')}</p>
                <ul className="dsy-checks" data-testid="dsy-checks">
                    {view.readiness.map(item => (
                        <li key={item.id} className="dsy-check" data-met={item.met} data-id={item.id}>
                            <span className="dsy-check-ic" aria-hidden="true">{item.met ? <Check size={13} strokeWidth={3} /> : item.unlock_at ? <Clock size={12} strokeWidth={2.6} /> : <ArrowRight size={12} strokeWidth={2.6} />}</span>
                            <div className="dsy-check-text">
                                <div className="dsy-check-label">{item.label}<span className="dsc-sr"> {item.met ? t('(done)') : t('(not done yet)')}</span></div>
                                {!item.met && item.detail && <div className="dsy-check-detail">{item.detail}</div>}
                                {!item.met && item.id === 'no_adult_channels' && adultChannels.length > 0 && (
                                    <div className="dsy-check-detail">{t('Turn off “Age-restricted” in: {names}', { names: adultChannels.map(n => `#${n}`).join(', ') })}</div>
                                )}
                            </div>
                            {!item.met && isOwner && item.target === 'server_guide' ? (
                                <div className="dsy-check-act"><ServerGuideSwitch server={server} token={token} onChange={() => void load()} /></div>
                            ) : !item.met && item.target && item.target !== 'channels' && (isOwner || item.target !== 'account_security') ? (
                                <div className="dsy-check-act">
                                    <ClButton size="sm" variant="ghost" onClick={() => onGoTo(item.target!, item)}>{t('Take me there')}</ClButton>
                                </div>
                            ) : null}
                        </li>
                    ))}
                </ul>
            </section>

            <section aria-labelledby="dsy-card-h">
                <div className="dsy-sec-h"><h3 id="dsy-card-h">{t('Your listing')}</h3></div>
                <p className="dsy-sec-lead">{t('This is all Discover and the public page show: your server’s name, icon, banner and member count, plus what you write here. Never messages, channels’ content or who is a member.')}</p>
                <div className="dsy-form">
                    <div className="dsy-fields">
                        <DialogField label={t('Page name')} htmlFor={ids.slug} aside={`${draft.slug.length}/${limits.slug_max}`}
                            help={t('Lower-case letters, numbers and dashes. Your page is cipherline.chat/s/{slug}', { slug: draft.slug || '…' })} error={problems.slug}>
                            <div className="dsy-slug">
                                <span className="dsy-slug-prefix">{t('cipherline.chat/s/')}</span>
                                <ClInput id={ids.slug} value={draft.slug} disabled={!isOwner} maxLength={limits.slug_max} spellCheck={false} autoComplete="off" error={!!problems.slug}
                                    onChange={e => set('slug', e.target.value.toLowerCase().replace(/\s+/g, '-'))} />
                            </div>
                        </DialogField>
                        <DialogField label={t('Server description')} htmlFor={ids.description} aside={`${draft.description.length}/${descMax}`} error={problems.description ?? problems.tagline}
                            help={t('What people do there, in plain words. It is also your server’s description in Server settings. At least {n} characters.', { n: limits.description_min ?? 10 })}>
                            <ClTextarea id={ids.description} rows={3} value={draft.description} disabled={!isOwner} maxLength={descMax} error={!!(problems.description ?? problems.tagline)}
                                placeholder={t('Weekly retro game nights and speedrun tips')} onChange={e => set('description', e.target.value)} />
                        </DialogField>
                        <div className="dsy-field-row">
                            <DialogField label={t('Category')} error={problems.category}>
                                <ClSelect<string> value={draft.category} disabled={!isOwner} ariaLabel={t('Category')} style={{ width: '100%' }}
                                    options={(categories.length ? categories : [{ id: draft.category, label: draft.category }]).map(c => ({ value: c.id, label: categoryLabel(c.id, meta) }))}
                                    onChange={v => set('category', v)} />
                            </DialogField>
                            <DialogField label={t('Main language')} error={problems.language}>
                                <ClSelect<string> value={draft.language} disabled={!isOwner} ariaLabel={t('Main language')} style={{ width: '100%' }}
                                    options={languages.map(l => ({ value: l.id, label: l.label }))} onChange={v => set('language', v)} />
                            </DialogField>
                        </div>
                        <DialogField label={t('Tags')} htmlFor={ids.tags} aside={`${draft.tags.length}/${limits.tags_max}`} error={problems.tags}
                            help={t('Up to {n} words people might search for. Press Enter after each.', { n: limits.tags_max })}>
                            <ClInput id={ids.tags} value={tagInput} disabled={!isOwner || draft.tags.length >= limits.tags_max} maxLength={limits.tag_max_chars + 8}
                                placeholder={draft.tags.length >= limits.tags_max ? t('That’s the most tags') : t('speedrunning')}
                                onChange={e => setTagInput(e.target.value)}
                                onKeyDown={e => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addTag(); } }}
                                onBlur={() => { if (tagInput.trim()) addTag(); }} />
                            {isOwner && draft.tags.length < limits.tags_max && (() => {
                                const ideas = (SUGGESTED_TAGS[draft.category] ?? SUGGESTED_TAGS.other).filter(x => !draft.tags.includes(x));
                                return ideas.length > 0 ? (
                                    <div className="dsy-taglist" role="group" aria-label={t('Tag ideas')}>
                                        <span className="dsy-save-hint">{t('Ideas:')}</span>
                                        {ideas.map(idea => (
                                            <button key={idea} type="button" className="dsy-tagchip" onClick={() => set('tags', [...draft.tags, cleanTagInput(idea)].slice(0, limits.tags_max))}>
                                                <span>+ {idea}</span>
                                            </button>
                                        ))}
                                    </div>
                                ) : null;
                            })()}
                            {draft.tags.length > 0 && (
                                <div className="dsy-taglist">
                                    {draft.tags.map(tag => (
                                        <span key={tag} className="dsy-tagchip"><span>#{tag}</span>
                                            {isOwner && <button type="button" aria-label={t('Remove tag {tag}', { tag })} onClick={() => set('tags', draft.tags.filter(x => x !== tag))}><X size={12} /></button>}
                                        </span>
                                    ))}
                                </div>
                            )}
                        </DialogField>

                        <div className="dsy-search-note" data-testid="dsy-search-note" role="note">
                            <span className="dsy-search-note-ic" aria-hidden="true"><Search size={15} strokeWidth={2.4} /></span>
                            <div>
                                <div className="dsy-search-note-title">{t('Public servers show up in search engines')}</div>
                                <div className="dsy-search-note-text">{t('Once listed, your server’s public page can appear in results on Google, Bing, Yahoo and other search engines. Messages never do: they stay end-to-end encrypted.')}</div>
                            </div>
                        </div>

                        {isOwner && view.available && (
                            <div className="dsy-save-row">
                                <ClButton size="sm" variant={canSubmit ? 'ghost' : 'primary'} disabled={!dirty || busy !== null} onClick={() => void onSave()}>
                                    {busy === 'save' ? t('Saving…') : t('Save listing')}</ClButton>
                                {status === 'listed' && reviewedDirty && <span className="dsy-save-hint">{t('Changing these sends your listing back for review.')}</span>}
                                {!dirty && listing && <span className="dsy-save-hint">{t('All saved.')}</span>}
                            </div>
                        )}
                    </div>

                    <div className="dsy-preview" aria-label={t('How your card looks in Discover')}>
                        <div className="dsy-preview-h">{t('How it looks in Discover')}</div>
                        <ul>
                            <ListingCard token={token} member={false} onOpen={() => { /* preview only */ }} listing={{
                                server_id: server.server_id, slug: draft.slug, name: server.name,
                                tagline: cardLine(draft.description, limits.tagline_max) || t('What your server is about'), category: draft.category, tags: draft.tags, language: draft.language,
                                featured: false, members: view.members ?? 0, members_label: view.members_label ?? '…',
                                icon: server.icon_attachment && server.icon_key_b64 && server.icon_nonce_b64 ? { attachment_id: server.icon_attachment, key_b64: server.icon_key_b64, nonce_b64: server.icon_nonce_b64 } : null,
                                banner: server.banner_attachment && server.banner_key_b64 && server.banner_nonce_b64 ? { attachment_id: server.banner_attachment, key_b64: server.banner_key_b64, nonce_b64: server.banner_nonce_b64 } : null,
                            }} />
                        </ul>
                    </div>
                </div>
            </section>

            <ClConfirm open={confirm === 'review'} onClose={() => setConfirm(null)} title={t('Send your listing back for review?')}
                message={t('You changed what people see in Discover. Your server leaves Discover until Cipherline approves the new version.')}
                confirmLabel={t('Save and send for review')}
                onConfirm={() => { setConfirm(null); void save().then(v => { if (v) toast.push({ kind: 'success', message: t('Saved. It’s back in the queue for review.') }); }); }} />
            <ClConfirm open={confirm === 'submit'} onClose={() => setConfirm(null)} title={t('Make your server public?')}
                message={t('If Cipherline approves it, anyone can find your server in Discover and on its public page. That page can also show up in search results on Google, Bing, Yahoo and other search engines. Messages stay end-to-end encrypted and never appear.')}
                confirmLabel={status === 'draft' ? t('Send for review') : t('Send again')}
                onConfirm={() => { setConfirm(null); void onSubmit(); }} />
            <ClConfirm open={confirm === 'withdraw'} onClose={() => setConfirm(null)} danger
                title={status === 'listed' ? t('Take your server out of Discover?') : t('Withdraw your application?')}
                message={status === 'listed'
                    ? t('It disappears from Discover and its public page stops working. Search engines drop it over the next few days. Members stay. To come back, you apply again.')
                    : t('Cipherline stops reviewing it. You can send it again any time.')}
                confirmLabel={status === 'listed' ? t('Take it out') : t('Withdraw')}
                onConfirm={() => void onWithdraw()} />
        </div>
    );
};

const StatusCard: React.FC<{
    view: OwnerView; isOwner: boolean; busy: string | null; canSubmit: boolean; missingCount: number;
    onSubmit: () => void; onWithdraw: () => void;
}> = ({ view, isOwner, busy, canSubmit, missingCount, onSubmit, onWithdraw }) => {
    const toast = useToast();
    const copyLink = async (url: string) => {
        const ok = await copyText(url);
        toast.push({ kind: ok ? 'success' : 'error', message: ok ? t('Link copied.') : t('Couldn’t copy. Select the link and copy it by hand.') });
    };
    // A destination Cipherline builds itself (never user text): opens in the system browser in Electron and Next alike.
    const openPage = (url: string) => {
        const r = openExternalLink(url, { source: 'app' });
        if (!r.ok) toast.push({ kind: 'error', message: t('Couldn’t open the page. Copy the link instead.') });
    };
    const l = view.listing;
    const status = l?.status ?? 'draft';
    const send = isOwner && ['draft', 'changes_requested', 'rejected'].includes(status) && (
        <ClButton size="sm" disabled={!canSubmit || busy !== null} onClick={onSubmit}>
            {busy === 'submit' ? t('Sending…') : status === 'draft' ? t('Send for review') : t('Send again')}</ClButton>
    );
    const notReadyLine = !view.ready ? t('{count, plural, one {# requirement below is not done yet.} other {# requirements below are not done yet.}}', { count: missingCount }) : null;
    const withdraw = (label: string) => isOwner && <ClButton size="sm" variant="ghost" disabled={busy !== null} onClick={onWithdraw}>{label}</ClButton>;

    let tone: 'info' | 'ok' | 'warn' | 'bad' = 'info';
    let icon = <Compass size={18} />;
    let title = t('Not listed');
    let text: React.ReactNode = view.ready
        ? t('Everything below is done. Fill in your listing and send it for review.')
        : t('Do the requirements below, fill in your listing, then send it for review. Cipherline approves every server by hand.');
    let acts: React.ReactNode = send;
    if (status === 'pending') {
        tone = 'warn'; icon = <Hourglass size={18} />; title = t('Waiting for review');
        text = t('Cipherline is checking your server. This usually takes a few days. Staff may join to look around.');
        acts = withdraw(t('Withdraw'));
    } else if (status === 'changes_requested') {
        tone = 'warn'; icon = <CircleAlert size={18} />; title = t('Cipherline asked for changes');
        text = notReadyLine ?? t('Make the changes, then send it again.');
    } else if (status === 'rejected') {
        tone = 'bad'; icon = <Ban size={18} />; title = t('Not approved');
        text = notReadyLine ?? t('You can fix what the note says and send it again.');
    } else if (status === 'listed') {
        tone = l?.hidden ? 'warn' : 'ok'; icon = l?.hidden ? <CircleAlert size={18} /> : <Check size={18} />;
        title = l?.hidden ? t('Listed, but hidden right now') : t('Listed in Discover');
        text = l?.hidden ? t('A requirement below slipped, so your server is hidden from Discover and search results until it is fixed. Nothing else changed.') : t('People can find your server in Discover and join it.');
        acts = <>
            {view.public_url && <ClButton size="sm" variant="ghost" onClick={() => openPage(view.public_url!)}><ExternalLink size={14} />{t('Open your page')}</ClButton>}
            {view.public_url && <ClButton size="sm" variant="ghost" onClick={() => void copyLink(view.public_url!)}><Copy size={14} />{t('Copy link')}</ClButton>}
            {withdraw(t('Take it out of Discover'))}
        </>;
    } else if (status === 'delisted') {
        tone = 'bad'; icon = <Ban size={18} />; title = t('Removed from Discover');
        text = l?.delisted_until ? t('Cipherline removed it until {date}. Staff decide then whether it comes back.', { date: new Date(l.delisted_until).toLocaleDateString() }) : t('Cipherline removed it. Contact support if you think this is a mistake.');
        acts = null;
    } else if (!view.ready) {
        text = <>{text} {notReadyLine}</>;
    }
    if (!view.available) {
        // The API is out but its tables are not switched on yet (MIGRATION_PENDING): the requirements below are real and
        // can be worked on now; applying is not possible yet, so say so instead of offering a button that would fail.
        tone = 'info'; icon = <Hourglass size={18} />; title = t('Discover opens soon');
        text = t('You can get ready now: the list below is what a listed server needs. Applying opens when Discover does.');
        acts = null;
    }
    if (!isOwner) acts = null;

    return (
        <div className="dsy-status" data-tone={tone} data-status={status} data-testid="dsy-status">
            <span className="dsy-status-ic" aria-hidden="true">{icon}</span>
            <div className="min-w-0">
                <div className="dsy-status-title">{title}</div>
                <div className="dsy-status-text">{text}</div>
                {l?.review_note && ['changes_requested', 'rejected', 'delisted'].includes(status) && (
                    <div className="dsy-status-note"><b>{t('From Cipherline:')}</b> {l.review_note}</div>
                )}
                {!isOwner && <div className="dsy-status-text">{t('Only the server owner can change the listing.')}</div>}
                {acts && <div className="dsy-status-acts">{acts}</div>}
            </div>
        </div>
    );
};

export default DiscoveryTab;
