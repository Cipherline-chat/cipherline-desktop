/** Small display helpers for the raid view (pure). */

export function ago(ms: number): string {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}m`;
    const h = Math.floor(m / 60);
    if (h < 48) return `${h}h`;
    return `${Math.floor(h / 24)}d`;
}

export function clock(ts: number): string {
    const d = new Date(ts);
    const p = (n: number) => String(n).padStart(2, '0');
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** Mention tokens (`<@u:ID:name>`, `<@r:ID:name>`) as the reader sees them: `@name`. */
export function displayText(text: string): string {
    return text.replace(/<@[ur]:[^:>]{1,64}:([^>]{0,80})>/g, (_m, name: string) => `@${name || 'someone'}`);
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
