/** The same warning chat attachments get before a file that can run is saved (contract §32), worded for an app. */
import { effectiveExtension, isExecutableFilename, safeDisplayFilename } from '../../../utils/fileSafety';
import { t } from '../../../i18n';

/** True when the file may be saved: always, unless it can run a program and the member says no. */
export async function confirmAppSave(filename: string, app: string): Promise<boolean> {
    if (!isExecutableFilename(filename) || typeof document?.createElement !== 'function') return true;
    // Loaded only when it is shown: the bridge's ability list must not pull the dialog primitives in with it.
    const [{ createRoot }, { ConfirmDialog }] = await Promise.all([import('react-dom/client'), import('../../../components/primitives/ConfirmDialog')]);
    const name = safeDisplayFilename(filename);
    const ext = effectiveExtension(filename);
    return new Promise<boolean>((resolve) => {
        const host = document.createElement('div');
        document.body.appendChild(host);
        const root = createRoot(host);
        let settled = false;
        const done = (ok: boolean) => {
            if (settled) return;
            settled = true;
            resolve(ok);
            setTimeout(() => { root.unmount(); host.remove(); }, 0);
        };
        root.render(
            <ConfirmDialog
                title={t('Save “{name}”?', { name })}
                message={t('This is a .{ext} file: opening it can run a program on your computer. Only save it if you trust {app} and were expecting it.', { ext, app })}
                confirmLabel={t('Save anyway')}
                onConfirm={() => done(true)}
                onCancel={() => done(false)}
            />,
        );
    });
}
