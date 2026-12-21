/**
 * Message-box spell check on Cipherline Next (WebView2).
 *
 * Electron gets underlines and the suggestion menu from Chromium. WebView2 does not reliably do that for the
 * rich composer, so on Next the host asks the Windows spell checker (apps/desktop-host/src/spell.rs). Only single
 * words cross to the host process on this PC; nothing is sent over the network or stored.
 * The page draws the underline (CSS Custom Highlight, so the composer's own DOM is never touched) and the
 * right-click menu. Where the host has no checker (Electron, no dictionary for the language) it does nothing and the
 * browser's own spell check stays on.
 */

import * as i18n from '../../i18n';
import { pushEscapeLayer } from '../../utils/escapeStack';

export interface WordSpan { word: string; start: number; end: number }

const WORD = /[\p{L}\p{M}][\p{L}\p{M}'’]*/gu;
const SKIP_BEFORE = /[\d_@/\\:#]/;
const SKIP_AFTER = /[\d_@/\\:]/;

/** Words worth checking in `text`: letters (and inner apostrophes), not part of a handle, path, address or file name. */
export function findWords(text: string): WordSpan[] {
    const out: WordSpan[] = [];
    WORD.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = WORD.exec(text))) {
        let word = m[0];
        const start = m.index;
        while (word.endsWith("'") || word.endsWith('’')) word = word.slice(0, -1);
        const end = start + word.length;
        const before = text[start - 1] ?? '';
        const after = text[end] ?? '';
        if (word.length < 2 || word.length > 48) continue;
        if (before && SKIP_BEFORE.test(before)) continue;
        if (after && SKIP_AFTER.test(after)) continue;
        if (before === '.' && /[\p{L}\d]/u.test(text[start - 2] ?? '')) continue; // file.ext, a.b.c
        if (after === '.' && /[\p{L}]/u.test(text[end + 1] ?? '')) continue;       // example.com
        if (/^\p{Lu}{2,}$/u.test(word)) continue; // ABBREVIATIONS, as Chromium
        out.push({ word, start, end });
    }
    return out;
}

type Host = {
    spellCheck?: (lang: string, words: string[]) => Promise<number[] | null>;
    spellSuggest?: (lang: string, word: string) => Promise<string[]>;
    spellAdd?: (lang: string, word: string) => Promise<boolean>;
};

const HL = 'cl-misspelled';
const roots = new Map<HTMLElement, Range[]>();
const verdict = new Map<string, boolean>(); // `${lang}\n${word}` -> misspelled

function lang(): string { return document.documentElement.lang || 'en'; }

/**
 * The red wavy underline. A `::highlight()` rule has no originating element in its selector, so the browser tries it
 * against EVERY element on every style recalc (the largest single selector cost in a feed-page mount). It therefore
 * exists only while there are misspellings to underline: adopted while a highlight is registered, dropped after.
 * (An adopted sheet is not subject to the page's style-src CSP and does not add a <style> to the DOM.)
 */
const UNDERLINE_CSS = `::highlight(${HL}){text-decoration:underline wavy var(--cl-danger);text-decoration-skip-ink:none}`;
let underlineSheet: CSSStyleSheet | null = null;
function setUnderline(on: boolean): void {
    const d = document as Document & { adoptedStyleSheets?: CSSStyleSheet[] };
    if (!d.adoptedStyleSheets || typeof CSSStyleSheet === 'undefined') return;
    if (on) {
        if (underlineSheet && d.adoptedStyleSheets.includes(underlineSheet)) return;
        try {
            underlineSheet ??= new CSSStyleSheet();
            underlineSheet.replaceSync(UNDERLINE_CSS);
            d.adoptedStyleSheets = [...d.adoptedStyleSheets, underlineSheet];
        } catch { /* no constructable sheets: no underline, the spell menu still works */ }
    } else if (underlineSheet && d.adoptedStyleSheets.includes(underlineSheet)) {
        d.adoptedStyleSheets = d.adoptedStyleSheets.filter(x => x !== underlineSheet);
    }
}

function publish(): void {
    if (typeof CSS === 'undefined') return;
    const reg = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
    const HighlightCtor = (window as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
    if (!reg || !HighlightCtor) return;
    const all: Range[] = [];
    roots.forEach(r => all.push(...r));
    if (all.length) { setUnderline(true); reg.set(HL, new HighlightCtor(...all)); } else { (reg as Map<string, unknown>).delete(HL); setUnderline(false); }
}

function textNodes(root: HTMLElement): Text[] {
    const out: Text[] = [];
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode(n) {
            const el = n.parentElement;
            if (el && el.closest('code, pre, [contenteditable="false"], [data-no-spell]')) return NodeFilter.FILTER_REJECT;
            return NodeFilter.FILTER_ACCEPT;
        },
    });
    for (let n = w.nextNode(); n; n = w.nextNode()) out.push(n as Text);
    return out;
}

/**
 * Turns the composer's spell check on for `root`. Returns a cleanup. Does nothing if the host cannot check
 * (the answer to the first probe is null / the API is missing).
 */
export function attachComposerSpell(root: HTMLElement): () => void {
    const host = (window as unknown as { electronAPI?: Host }).electronAPI;
    const hasHighlights = typeof CSS !== 'undefined' && !!(CSS as unknown as { highlights?: unknown }).highlights;
    if (!host?.spellCheck || !host.spellSuggest || !hasHighlights) return () => {};

    let active = false;
    let dead = false;
    let timer: number | undefined;
    let menu: HTMLElement | null = null;
    let ticket = 0;

    const caretIn = (n: Node, a: number, b: number): boolean => {
        const sel = window.getSelection();
        if (!sel || !sel.isCollapsed || !sel.anchorNode || sel.anchorNode !== n) return false;
        return sel.anchorOffset >= a && sel.anchorOffset <= b;
    };

    const scan = async () => {
        if (dead) return;
        const my = ++ticket;
        const L = lang();
        const spans: { node: Text; s: WordSpan }[] = [];
        for (const node of textNodes(root)) for (const s of findWords(node.data)) spans.push({ node, s });
        const unknown = [...new Set(spans.map(x => x.s.word).filter(w => !verdict.has(`${L}\n${w}`)))].slice(0, 300);
        if (unknown.length) {
            let bad: number[] | null = null;
            try { bad = (await host.spellCheck!(L, unknown)) ?? null; } catch { bad = null; }
            if (dead || my !== ticket) return;
            if (bad === null) { // no checker: leave the browser's own spell check alone
                if (active) { active = false; root.removeAttribute('data-cl-spell'); root.spellcheck = true; }
                roots.delete(root); publish();
                return;
            }
            if (verdict.size > 6000) verdict.clear();
            const badSet = new Set(bad);
            unknown.forEach((w, i) => verdict.set(`${L}\n${w}`, badSet.has(i)));
            if (!active) { active = true; root.spellcheck = false; root.setAttribute('data-cl-spell', ''); }
        } else if (!active && spans.length === 0) {
            return;
        }
        if (!active) return;
        const ranges: Range[] = [];
        for (const { node, s } of spans) {
            if (!verdict.get(`${L}\n${s.word}`)) continue;
            if (caretIn(node, s.start, s.end)) continue; // the word being typed is not flagged yet
            const r = document.createRange();
            try { r.setStart(node, s.start); r.setEnd(node, s.end); } catch { continue; }
            ranges.push(r);
        }
        roots.set(root, ranges);
        publish();
    };

    const later = (ms = 250) => { window.clearTimeout(timer); timer = window.setTimeout(() => { void scan(); }, ms); };

    const closeMenu = () => { menu?.remove(); menu = null; document.removeEventListener('pointerdown', onAway, true); popEsc?.(); popEsc = null; };
    const onAway = (e: Event) => { if (menu && !menu.contains(e.target as Node)) closeMenu(); };
    // Escape goes through the shared stack, so it closes this menu only when it is the top layer.
    let popEsc: (() => void) | null = null;

    const rangeAt = (x: number, y: number): Range | null => {
        for (const r of roots.get(root) ?? []) {
            for (const rect of Array.from(r.getClientRects())) {
                if (x >= rect.left - 1 && x <= rect.right + 1 && y >= rect.top - 1 && y <= rect.bottom + 1) return r;
            }
        }
        return null;
    };

    const onContextMenu = (e: MouseEvent) => {
        if (!active) return;
        const r = rangeAt(e.clientX, e.clientY);
        if (!r) return; // not on a flagged word: the usual Cut / Copy / Paste menu
        e.preventDefault();
        const word = r.toString();
        const L = lang();
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(r.cloneRange());
        void (async () => {
            let sugg: string[] = [];
            try { sugg = (await host.spellSuggest!(L, word)) ?? []; } catch { /* none */ }
            closeMenu();
            const m = document.createElement('div');
            m.setAttribute('role', 'menu');
            m.className = 'cl-spell-menu';
            const add = (label: string, run: () => void, muted = false) => {
                const b = document.createElement('button');
                b.type = 'button';
                b.setAttribute('role', 'menuitem');
                b.textContent = label;
                if (muted) b.dataset.muted = '1';
                b.addEventListener('mousedown', ev => ev.preventDefault()); // keep the word selected
                b.addEventListener('click', () => { closeMenu(); run(); });
                m.appendChild(b);
            };
            if (sugg.length === 0) add(i18n.t('No suggestions'), () => {}, true);
            for (const s of sugg.slice(0, 5)) add(s, () => { root.focus(); document.execCommand('insertText', false, s); later(0); });
            if (host.spellAdd) {
                const sep = document.createElement('hr'); m.appendChild(sep);
                add(i18n.t('Add to dictionary'), () => {
                    void host.spellAdd!(L, word).then(() => { verdict.set(`${L}\n${word}`, false); later(0); });
                });
            }
            document.body.appendChild(m);
            const pad = 8;
            const w = m.offsetWidth, h = m.offsetHeight;
            m.style.left = `${Math.max(pad, Math.min(e.clientX, window.innerWidth - w - pad))}px`;
            m.style.top = `${Math.max(pad, Math.min(e.clientY, window.innerHeight - h - pad))}px`;
            menu = m;
            document.addEventListener('pointerdown', onAway, true);
            popEsc = pushEscapeLayer(() => { closeMenu(); });
        })();
    };

    const onSel = () => { const s = window.getSelection(); if (active && s?.anchorNode && root.contains(s.anchorNode)) later(400); };
    const mo = new MutationObserver(() => later());
    mo.observe(root, { childList: true, characterData: true, subtree: true });
    root.addEventListener('input', () => later());
    root.addEventListener('contextmenu', onContextMenu);
    document.addEventListener('selectionchange', onSel);
    later(50);

    return () => {
        dead = true;
        window.clearTimeout(timer);
        mo.disconnect();
        root.removeEventListener('contextmenu', onContextMenu);
        document.removeEventListener('selectionchange', onSel);
        closeMenu();
        roots.delete(root);
        publish();
    };
}
