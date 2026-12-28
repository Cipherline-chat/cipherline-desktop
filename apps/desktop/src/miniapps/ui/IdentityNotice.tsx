/**
 * §35, the member's side: when an app cannot get a pass for this member, Cipherline says why in its OWN drawing. The app
 * is told nothing. The strip over the app is the same height and words for every reason, so an app cannot read a
 * member's age from the size of its window; the reason is in the dialog behind "Why?".
 */
import React, { useEffect, useRef, useState } from 'react';
import { ShieldQuestion, X } from 'lucide-react';
import { ClButton, ClModal } from '../../components/cl';
import { useAuth } from '../../contexts/AuthContext';
import { requestAgePrompt } from '../../utils/ageDeclare';
import secureLocalStore from '../../utils/secureLocalStore';
import { t } from '../../i18n';
import { miniappsApi, MiniappsApiError, type InstallMe, type ReleaseRecord } from '../api';
import { loadInstall, type InstallData } from '../runtime/installData';
import { identityBlock, identityTestHost, type IdentityState, type MemberAge } from '../abilities/identity/why';
import { errText } from './appErrText';
import './miniapps.css';

export function identityReason(state: Exclude<IdentityState, 'ok'>, app: string): string {
    switch (state) {
        case 'switched_off': return t('Cipherline hasn\'t switched identity passes on for this server yet. There is nothing to fix on your side.');
        case 'not_granted': return t('{app} wasn\'t given permission to ask who you are in this server. Somebody who manages the app can change that.', { app });
        case 'no_site': return t('None of {app}\'s websites are approved in this server. Somebody who manages the app can approve them.', { app });
        case 'age_unknown': return t('{app} can\'t confirm who you are because your account has no birth date. Cipherline hasn\'t reviewed this app, so only adults can use this.', { app });
        case 'age_minor': return t('Cipherline hasn\'t reviewed {app}, and apps that aren\'t reviewed can\'t confirm who members under 18 are.', { app });
        case 'stale': return t('Your birth date is saved. Open the app again to use it.');
    }
}

/** The one thing the member can do about it, if anything. */
export interface IdentityFix { label: string; run: () => void }

export function identityFix(state: IdentityState, o: { canManage: boolean; addBirthDate: () => void; openSettings?: () => void; again: () => void }): IdentityFix | null {
    if (state === 'age_unknown') return { label: t('Add your birth date'), run: o.addBirthDate };
    if ((state === 'not_granted' || state === 'no_site') && o.canManage && o.openSettings) return { label: t('Open app settings'), run: o.openSettings };
    if (state === 'stale' || state === 'switched_off') return { label: t('Check again'), run: o.again };
    return null;
}

export const IdentityStripView: React.FC<{ app: string; onWhy: () => void; onDismiss: () => void }> = ({ app, onWhy, onDismiss }) => (
    <div className="mapp-idstrip" role="status">
        <ShieldQuestion size={15} aria-hidden="true" />
        <span className="mapp-idstrip-text">{t('{app} can\'t confirm who you are here.', { app })}</span>
        <button type="button" className="mapp-idstrip-why" onClick={onWhy}>{t('Why?')}</button>
        <button type="button" className="mapp-idstrip-x" aria-label={t('Dismiss')} onClick={onDismiss}><X size={14} aria-hidden="true" /></button>
    </div>
);

function useMemberAge(): MemberAge | undefined {
    return useAuth().user?.age_status as MemberAge | undefined;
}

/** After the member gave their age (or pressed "Check again") the app is read and started again. */
function useRecheck(state: IdentityState | null, age: MemberAge | undefined, again: () => void): void {
    const was = useRef(age);
    const run = useRef(again);
    run.current = again;
    useEffect(() => {
        const before = was.current;
        was.current = age;
        if (before === 'unknown' && age === 'adult' && state !== null && state !== 'ok') run.current();
    }, [age, state]);
}

const dismissedKey = (installId: string, state: string) => `miniapp:idnotice:${installId}:${state}`;

/** The strip over an open app. Draws nothing when passes work, or the app never asks for one. */
export const IdentityNotice: React.FC<{ data: InstallData; onAgain: () => void; onSettings: () => void }> = ({ data, onAgain, onSettings }) => {
    const age = useMemberAge();
    const state = identityBlock(data.me, data.release.manifest, age);
    useRecheck(state, age, onAgain);
    const [why, setWhy] = useState(false);
    const [, setTick] = useState(0);
    if (!state || state === 'ok') return null;
    const key = dismissedKey(data.me.install_id, state);
    const app = data.release.manifest.name;
    if (secureLocalStore.getItem(key)) return null;
    const fix = identityFix(state, { canManage: data.me.can_manage, addBirthDate: requestAgePrompt, openSettings: onSettings, again: onAgain });
    return (
        <>
            <IdentityStripView app={app} onWhy={() => setWhy(true)} onDismiss={() => { try { secureLocalStore.setItem(key, '1'); } catch { /* shown again next time */ } setTick((n) => n + 1); }} />
            <ClModal open={why} onClose={() => setWhy(false)} width={420} label={t('{app} can\'t confirm who you are here.', { app })}>
                <div className="mapp-idwhy">
                    <div className="mapp-notice-title">{t('{app} can\'t confirm who you are here.', { app })}</div>
                    <div className="mapp-notice-body">{identityReason(state, app)}</div>
                    <div className="mapp-notice-body">{t('Only you see this. Cipherline never tells the app why.')}</div>
                    <div className="mapp-notice-actions">
                        <ClButton size="sm" variant="ghost" onClick={() => setWhy(false)}>{t('Close')}</ClButton>
                        {fix && <ClButton size="sm" onClick={() => { setWhy(false); fix.run(); }}>{fix.label}</ClButton>}
                    </div>
                </div>
            </ClModal>
        </>
    );
};

function testError(e: unknown, app: string): string {
    const code = e instanceof MiniappsApiError ? e.code : '';
    if (code === 'MINIAPP_ADULTS_ONLY') return identityReason('age_minor', app);
    if (code === 'MINIAPP_SITE_NOT_APPROVED') return identityReason('no_site', app);
    if (code === 'MINIAPP_APP_NOT_OPEN') return t('Open the app first, then try again.');
    if (code === 'NOT_AVAILABLE' || code === 'MINIAPP_NOT_AVAILABLE' || code === 'MINIAPP_ABILITY_OFF') return identityReason('switched_off', app);
    return errText(e);
}

/**
 * In the app's settings: whether passes can work for you in this server, and a real request to prove it. The pass made is
 * thrown away here: never shown, copied or sent, because whoever holds one is "you" to the app's website for 5 minutes.
 */
export const IdentitySettingsRow: React.FC<{ token: string; installId: string; release: ReleaseRecord }> = ({ token, installId, release }) => {
    const age = useMemberAge();
    const [me, setMe] = useState<InstallMe | null>(null);
    const [turn, setTurn] = useState(0);
    const [result, setResult] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        let live = true;
        // Fresh, not from the cache: this is where somebody looks after changing something.
        void miniappsApi.me(token, installId).then((m) => { if (live) setMe(m); }).catch(() => loadInstall(token, installId).then((d) => { if (live) setMe(d.me); }).catch(() => { /* the row stays on "Checking…" */ }));
        return () => { live = false; };
    }, [token, installId, turn]);
    const again = () => { setResult(null); setTurn((n) => n + 1); };
    const state = me ? identityBlock(me, release.manifest, age) : null;
    useRecheck(state, age, again);
    const app = release.manifest.name;
    const fix = state && state !== 'ok' ? identityFix(state, { canManage: false, addBirthDate: requestAgePrompt, again }) : null;
    const host = me ? identityTestHost(me, release.manifest) : null;
    const test = async () => {
        if (!host) return;
        setBusy(true); setResult(null);
        try {
            await miniappsApi.identityToken(token, installId, host);
            setResult(t('A test pass was made for {host}. Cipherline did not show or send it.', { host }));
        } catch (e) { setResult(testError(e, app)); }
        finally { setBusy(false); }
    };
    return (
        <div className="mapp-admin-block">
            <div className="app-section-label">{t('Identity passes')}</div>
            <div className="mapp-admin-row">
                <div className="mapp-admin-row-text">
                    <div className="app-card-sub">
                        {state === null ? t('Checking…') : state === 'ok' ? t('{app} can confirm who you are in this server.', { app }) : identityReason(state, app)}
                    </div>
                    {me?.trust?.tier === 'unreviewed' && <div className="app-card-sub">{t('In apps Cipherline hasn\'t reviewed, passes only work for adults, their developers included.')}</div>}
                    {result && <div className="app-card-sub" role="status">{result}</div>}
                </div>
                {fix && <ClButton size="sm" variant="ghost" onClick={fix.run}>{fix.label}</ClButton>}
                {state === 'ok' && host && <ClButton size="sm" variant="ghost" loading={busy} disabled={busy} onClick={() => void test()}>{t('Test a pass')}</ClButton>}
            </div>
        </div>
    );
};
