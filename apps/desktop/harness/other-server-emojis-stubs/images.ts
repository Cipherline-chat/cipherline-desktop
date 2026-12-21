// Deterministic PNG emoji images drawn on a canvas (PNG, so the carry's magic-byte check passes).
const cache = new Map<string, string>();
const COLORS = ['#25E0C8', '#F5A524', '#E5484D', '#8E4EC6', '#3E63DD', '#30A46C', '#F76B15', '#D6409F'];
export function pngFor(key: string): string {
    const hit = cache.get(key);
    if (hit) return hit;
    let h = 0;
    for (const c of key) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    const cv = document.createElement('canvas');
    cv.width = cv.height = 64;
    const g = cv.getContext('2d')!;
    g.fillStyle = COLORS[h % COLORS.length];
    g.beginPath(); g.arc(32, 32, 30, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#0b0d10';
    g.font = 'bold 30px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(key.replace(/^att-/, '').slice(0, 2).toUpperCase(), 32, 34);
    const url = cv.toDataURL('image/png');
    cache.set(key, url);
    return url;
}
