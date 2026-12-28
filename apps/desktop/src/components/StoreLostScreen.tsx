import React, { useState } from 'react';
import { DatabaseBackup, Loader2 } from 'lucide-react';
import { ClButton } from './ClButton';
import { restartApp } from '../utils/restartApp';
import { storeSafetyBridge } from '../utils/storeSafety';
import { t } from '../i18n';

/**
 * Shown at boot when the store on this device was damaged and no safe copy
 * could be put back (electron/store-safety.ts). Without it the app would open
 * on an empty store: signed out, no chats, as if it had just been installed.
 *
 * Nothing is deleted from here. Going on without the store moves what is left
 * of it, and every safe copy, to a folder of its own first.
 */
const StoreLostScreen: React.FC<{
    /** There is a copy, but the disk is too full to put it back. */
    space?: boolean;
}> = ({ space = false }) => {
    const [busy, setBusy] = useState<'retry' | 'accept' | null>(null);
    const [failed, setFailed] = useState(false);
    const safety = storeSafetyBridge();

    const go = async (what: 'retry' | 'accept') => {
        if (busy) return;
        setBusy(what);
        setFailed(false);
        // Both take effect at the next start: until then the files are in use.
        const ok = await (what === 'retry' ? safety?.retry() : safety?.accept())?.catch(() => false);
        // Trying again needs nothing written down first; going on without does.
        if (ok || what === 'retry') { await restartApp(); return; }
        setBusy(null);
        setFailed(true);
    };

    const spinner = <Loader2 className="animate-spin" style={{ width: 16, height: 16 }} aria-label={t('Restarting')} />;
    const retry = (primary: boolean) => (
        <div>
            <ClButton fullWidth variant={primary ? 'primary' : 'ghost'} onClick={() => { void go('retry'); }} disabled={!!busy}>
                {busy === 'retry' ? spinner : t('Restart and try again')}
            </ClButton>
            {!space && (
                <p className="mt-2 text-center text-xs leading-relaxed text-cl-faint">
                    {t('Worth trying if an antivirus or cleaner took a file away and you’ve put it back.')}</p>
            )}
        </div>
    );
    const accept = (primary: boolean) => (
        <div>
            <ClButton fullWidth variant={primary ? 'primary' : 'ghost'} onClick={() => { void go('accept'); }} disabled={!!busy}>
                {busy === 'accept' ? spinner : space ? t('Sign in without it') : t('Sign in and restore a backup')}
            </ClButton>
            <p className="mt-2 text-center text-xs leading-relaxed text-cl-faint">
                {space
                    ? t('Your data is moved to a folder of its own and kept.')
                    : t('What’s left of your data is moved to a folder of its own and kept. After you sign in, you can restore your backup.')}</p>
        </div>
    );

    return (
        <div className="font-sans flex h-screen w-screen items-center justify-center overflow-y-auto bg-cl-abyss p-6">
            <div className="m-auto w-full max-w-[460px]">
                <div className="mb-5 text-center">
                    <div
                        className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl"
                        style={{ background: 'rgb(var(--cl-glow-rgb) / 0.12)', border: '1.5px solid rgb(var(--cl-glow-rgb) / 0.32)' }}
                    >
                        <DatabaseBackup className="h-7 w-7" style={{ color: 'var(--cl-glow-text)' }} aria-hidden />
                    </div>
                    <h1 className="mb-2 text-xl font-extrabold text-cl-text">
                        {space ? t('Your disk is too full to open your data') : t('Your data on this device is damaged')}</h1>
                    <p className="text-[13px] leading-relaxed text-cl-faint">
                        {space
                            ? t('The data on this device was damaged. Cipherline has a safe copy, but there isn’t enough free space to put it back. Free up some space, then try again.')
                            : t('Cipherline couldn’t open your messages and settings, and has no safe copy that works. Nothing more was deleted, and your other devices aren’t affected.')}</p>
                </div>

                <div className="flex flex-col gap-4 rounded-[20px] border border-cl-border bg-cl-deep p-[22px]" style={{ boxShadow: '0 24px 60px rgb(var(--cl-shade-rgb) / 0.4)' }}>
                    {failed && (
                        <div role="alert" className="rounded-xl px-3 py-2.5 text-[12.5px]" style={{ background: 'rgb(var(--cl-flash-rgb) / 0.08)', border: '1px solid rgb(var(--cl-flash-rgb) / 0.28)', color: 'var(--cl-flash-text)' }}>
                            {t('Couldn’t save that choice. Make sure your disk has free space, then try again.')}
                        </div>
                    )}
                    {space ? retry(true) : accept(true)}
                    <div className="h-px bg-cl-border" />
                    {space ? accept(false) : retry(false)}
                    <button
                        type="button"
                        onClick={() => { void safety?.showFolder().catch(() => {}); }}
                        className="mx-auto cursor-pointer rounded-md px-2 py-1 text-xs text-cl-muted underline underline-offset-2 hover:text-cl-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cl-lume/50"
                    >
                        {t('Show the kept files')}</button>
                </div>
            </div>
        </div>
    );
};

export default StoreLostScreen;
