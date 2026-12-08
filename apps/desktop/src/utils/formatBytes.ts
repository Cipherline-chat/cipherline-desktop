/** Human-readable byte size ("1.5 MB"). Non-finite / negative input renders as an em dash. */
import { t } from '../i18n';
export function formatBytes(n: number): string {
    if (!Number.isFinite(n) || n < 0) return '—';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return t('{value} KB', { value: (n / 1024).toFixed(1) });
    if (n < 1024 * 1024 * 1024) return t('{value} MB', { value: (n / (1024 * 1024)).toFixed(1) });
    return t('{value} GB', { value: (n / (1024 * 1024 * 1024)).toFixed(2) });
}
