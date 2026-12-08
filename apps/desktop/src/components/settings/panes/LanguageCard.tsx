import React, { useMemo, useState } from 'react';
import { Globe } from 'lucide-react';
import { ClSelect, type ClSelectOption } from '../../cl/ClSelect';
import { t, useLocale, PSEUDO_LOCALE } from '../../../i18n';
import { LANGUAGES } from '../../../i18n/languages';
import {
    getLanguagePreference, setLanguagePreference, systemLanguage, PSEUDO_AVAILABLE, SYSTEM_LANGUAGE,
} from '../../../i18n/load';

/**
 * Settings → Appearance → Language: the first card of Appearance (owner
 * 2026-12-07: no Language tab of its own; the phones put it in the same spot).
 * One row with a dropdown. Each language is named in its OWN language (so
 * someone who cannot read the current one still finds theirs), with its name in
 * the current UI language underneath in the open menu (Intl.DisplayNames).
 * Switches live: no restart, a call or a half-typed message survives
 * (i18n/LocaleRoot.tsx). The choice is the device-global secureLocalStore key
 * `cipherline_language`, encrypted at rest.
 */
export const LanguageCard: React.FC = () => {
    const locale = useLocale();
    const [pref, setPref] = useState(getLanguagePreference);
    const [busy, setBusy] = useState(false);

    const names = useMemo(() => {
        try {
            return new Intl.DisplayNames([locale === PSEUDO_LOCALE ? 'en' : locale], { type: 'language' });
        } catch {
            return null;
        }
    }, [locale]);
    const inUi = (code: string) => {
        try { return names?.of(code) ?? code; } catch { return code; }
    };

    const sys = systemLanguage();
    const sysInfo = LANGUAGES.find(l => l.code === sys);
    const sysName = sysInfo?.native ?? 'English';

    const twoLine = (title: React.ReactNode, sub: string, lang?: string) => (
        <span className="lang-opt">
            <b lang={lang}>{title}</b>
            {sub && sub !== title && <small>{sub}</small>}
        </span>
    );
    const options: ClSelectOption<string>[] = [
        {
            value: SYSTEM_LANGUAGE,
            label: twoLine(t('System language'), sysInfo ? [sysInfo.native, inUi(sysInfo.code)].filter((v, i, a) => a.indexOf(v) === i).join(' · ') : 'English'),
            triggerLabel: t('System ({name})', { name: sysName }),
        },
        ...LANGUAGES.map(l => ({
            value: l.code,
            label: twoLine(l.native, inUi(l.code), l.code),
            triggerLabel: <span lang={l.code}>{l.native}</span>,
        })),
        ...(PSEUDO_AVAILABLE ? [{
            value: PSEUDO_LOCALE,
            // i18n-ignore — the pseudo-locale's own name is the demo of what it does
            label: twoLine('[Ƥšéüďöļöçåļíẑåţíöñ]', t('Layout test: longer, accented text (developer builds only)'), 'en'),
            // i18n-ignore — as above
            triggerLabel: '[Ƥšéüďöļöçåļíẑåţíöñ]',
        }] : []),
    ];

    const choose = (next: string) => {
        if (next === pref || busy) return;
        setPref(next);
        setBusy(true);
        void setLanguagePreference(next).finally(() => setBusy(false));
    };

    return (
        <div className="sd-card lang-card" data-labels="Language|App language|System language">
            <h3>{t('Language')}</h3>
            <div className="sd-row" style={{ borderTop: 'none' }}>
                <span className="sd-tile"><Globe size={16} /></span>
                <div className="sd-rl">
                    <b id="lang-row-label">{t('App language')}</b>
                    <span>{t('Menus and buttons. What people write to you is never translated.')}</span>
                </div>
                <div className="sd-rc lang-rc">
                    <ClSelect<string>
                        ariaLabel={t('App language')}
                        value={pref}
                        options={options}
                        onChange={choose}
                        disabled={busy}
                        style={{ width: '100%' }}
                    />
                </div>
            </div>
            <p className="sd-sub lang-note">
                {t('Languages other than English were machine-translated and may contain mistakes.')}
            </p>
        </div>
    );
};
