/** An app's tile as a picture for an OS notification, where a message has its sender's avatar. */
import { renderToStaticMarkup } from 'react-dom/server';
import { rasterizeCircleIcon, NOTIF_ICON_SIZE } from '../../utils/notificationAvatar';
import { appIcon } from '../appIcons';
import { AppTile } from '../ui/AppIdentity';

const cache = new Map<string, string>();

export async function appIconDataUrl(appId: string, name: string): Promise<string | null> {
    const own = appIcon(appId);
    if (own) return (await rasterizeCircleIcon(own, NOTIF_ICON_SIZE)) || null;
    const key = appId || name;
    const had = cache.get(key);
    if (had) return had;
    try {
        // Drawn off screen so the tile's own colors apply.
        const host = document.body.appendChild(document.createElement('div'));
        host.style.cssText = 'position:fixed;left:-9999px;top:0';
        host.innerHTML = renderToStaticMarkup(<AppTile appId={appId} name={name} size={NOTIF_ICON_SIZE} />);
        const tile = host.firstElementChild as HTMLElement;
        const look = getComputedStyle(tile);
        const [bg, fg] = [look.backgroundColor, look.color];
        const svg = tile.querySelector('svg');
        const s = NOTIF_ICON_SIZE;
        let inner = `<text x="50%" y="50%" dy=".35em" text-anchor="middle" font-family="sans-serif" font-size="${s / 2}" fill="${fg}">${(name.trim()[0] ?? '?').toUpperCase().replace(/[<&>]/g, '')}</text>`;
        if (svg) {
            svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
            svg.setAttribute('x', String(s / 4)); svg.setAttribute('y', String(s / 4));
            svg.setAttribute('width', String(s / 2)); svg.setAttribute('height', String(s / 2));
            svg.setAttribute('stroke', fg);
            inner = svg.outerHTML;
        }
        host.remove();
        const all = `<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}"><rect width="${s}" height="${s}" fill="${bg}"/>${inner}</svg>`;
        const png = await rasterizeCircleIcon(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(all)}`, s);
        if (png) cache.set(key, png);
        return png;
    } catch {
        return null;
    }
}
