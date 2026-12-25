/**
 * The computer's stylesheets carry its whole app (calls, chat, settings). Drop every rule that cannot match this page: one of its
 * classes or data attributes is written nowhere in the page's own modules. Errs towards keeping.
 */
import postcss, { type AtRule, type Rule } from 'postcss';

export interface Words { has: (name: string) => boolean }

/** Every word in the sources; a word ending in "-" (from `is-${tone}`) stands for every name that starts with it. */
export function wordsOf(sources: Iterable<string>): Words {
    const words = new Set<string>();
    const prefixes = new Set<string>();
    for (const code of sources) {
        for (const m of code.matchAll(/[A-Za-z_][\w-]*/g)) {
            words.add(m[0]);
            if (m[0].endsWith('-')) prefixes.add(m[0]);
        }
    }
    const list = [...prefixes];
    return { has: name => words.has(name) || list.some(p => name.startsWith(p)) };
}

export function selectorCanMatch(selector: string, words: Words): boolean {
    if (selector.includes('\\')) return true; // generated utility classes: only made when used
    let s = selector.replace(/"[^"]*"|'[^']*'/g, '""');
    // What a selector merely excludes or offers as a choice is not required.
    for (let next = ''; next !== s;) { next = s; s = s.replace(/:(not|is|where|has)\([^()]*\)/g, ''); }
    const attributes = [...s.matchAll(/\[\s*(data-[\w-]+)/g)].map(m => m[1]);
    const classes = [...s.replace(/\[[^\]]*\]/g, '').matchAll(/\.(-?[A-Za-z_][\w-]*)/g)].map(m => m[1]);
    return [...classes, ...attributes].every(n => words.has(n));
}

export function pruneCss(css: string, words: Words): string {
    const root = postcss.parse(css);
    const inKeyframes = (rule: Rule) => rule.parent?.type === 'atrule' && /keyframes$/i.test((rule.parent as AtRule).name);
    root.walkRules(rule => {
        if (inKeyframes(rule)) return;
        const alive = rule.selectors.filter(s => selectorCanMatch(s, words));
        if (!alive.length) rule.remove();
        else if (alive.length !== rule.selectors.length) rule.selectors = alive;
    });
    const animated: string[] = [];
    root.walkDecls(/^(-webkit-)?animation(-name)?$/, d => { animated.push(d.value); });
    const used = new Set(animated.flatMap(v => v.split(/[\s,]+/)));
    root.walkAtRules(/keyframes$/i, at => { if (!used.has(at.params) && !words.has(at.params)) at.remove(); });
    for (let removed = true; removed;) {
        removed = false;
        root.walkAtRules(/^(media|supports|layer|container)$/, at => { if (at.nodes && !at.nodes.length) { at.remove(); removed = true; } });
    }
    return root.toString();
}
