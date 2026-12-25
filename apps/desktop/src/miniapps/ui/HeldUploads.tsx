import { ClButton } from '../../components/cl';
import { t } from '../../i18n';
import { formatBytes } from '../../utils/formatBytes';

/** Room that files removed before they finished still take up, with the manager's way to give it back (§8.4). */
export function HeldUploads({ bytes, disabled, onFree }: { bytes: number | undefined; disabled: boolean; onFree: () => void }) {
    if (!bytes) return null;
    return (
        <div className="mapp-admin-row">
            <div className="mapp-admin-row-text">
                <div className="mapp-admin-row-label">{t('Unfinished uploads')}</div>
                <div className="app-card-sub">{t('{size} is still set aside for files that were removed or never arrived.', { size: formatBytes(bytes) })}</div>
            </div>
            <ClButton size="sm" variant="ghost" disabled={disabled} onClick={onFree}>{t('Free it')}</ClButton>
        </div>
    );
}
