/**
 * Makes an empty page of our own look like the app: its stylesheets, theme, language and direction, kept in step while
 * the window is open. The page starts as `about:blank` with nothing in it.
 *
 * Styles: every `<style>` and stylesheet `<link>` of the app's head is copied in order; later changes (a theme switch
 * rewrites a `<style>`, a lazily loaded screen adds a `<link>`) are followed. Copies only: a node is never moved.
 * `<html>`: attributes and custom properties, except those the fullscreen call view publishes for ITS OWN window, which
 * the copy in the other window publishes there itself.
 */

/**
 * About ONE window, never carried across: what FullscreenOverlay writes for the window it is in, and whether that window
 * is in front, covered or being scrolled (utils/idleMotion.ts): a covered app must not stop the rings in this window.
 */
const OWN_ATTRS = new Set(['data-cl-fullscreen', 'data-cl-fs-idle', 'data-cl-motion', 'data-cl-window', 'data-cl-occluded', 'data-cl-scrolling']);
const OWN_PROP = /^--cl-(?:fs-console-|call-dock-)/;

const isSheet = (n: Node): n is HTMLStyleElement | HTMLLinkElement =>
    n.nodeName === 'STYLE' || (n.nodeName === 'LINK' && /(?:^|\s)stylesheet(?:\s|$)/i.test((n as HTMLLinkElement).rel));

export interface DocumentMirror {
    /** Resolves when the copied stylesheets have loaded (or failed), so the first picture is never unstyled. */
    ready: Promise<void>;
    stop(): void;
}

export function mirrorDocument(from: Document, to: Document, mark = 'data-cl-mirror'): DocumentMirror {
    const copies = new Map<Node, HTMLElement>();
    const loading: Promise<void>[] = [];

    const copyOf = (n: HTMLStyleElement | HTMLLinkElement): HTMLElement => {
        const c = to.importNode(n, true) as HTMLStyleElement | HTMLLinkElement;
        // Ids stay with the original: scripts look their own <style> up by id in the app's document.
        c.removeAttribute('id');
        c.removeAttribute('nonce');
        c.setAttribute(mark, '');
        if (n.nodeName === 'LINK') {
            // Absolute: an empty page's own base address is not something to lean on.
            (c as HTMLLinkElement).href = (n as HTMLLinkElement).href;
            loading.push(new Promise((done) => {
                c.addEventListener('load', () => done(), { once: true });
                c.addEventListener('error', () => done(), { once: true });
            }));
        }
        return c;
    };

    const syncSheets = () => {
        const want = Array.from(from.querySelectorAll('style, link[rel~="stylesheet"]')).filter(isSheet);
        const seen = new Set<Node>(want);
        for (const [src, c] of copies) if (!seen.has(src)) { c.remove(); copies.delete(src); }
        let at: Node | null = null;
        for (const src of want) {
            let c = copies.get(src);
            if (!c) { c = copyOf(src); copies.set(src, c); }
            else if (src.nodeName === 'STYLE' && c.textContent !== src.textContent) c.textContent = src.textContent;
            const next: Node | null = at ? at.nextSibling : to.head.firstChild;
            if (next !== c) to.head.insertBefore(c, next);
            at = c;
        }
    };

    const syncRoot = () => {
        const a = from.documentElement, b = to.documentElement;
        for (const { name, value } of Array.from(a.attributes)) {
            if (name === 'style' || OWN_ATTRS.has(name)) continue;
            if (b.getAttribute(name) !== value) b.setAttribute(name, value);
        }
        for (const { name } of Array.from(b.attributes)) {
            if (name !== 'style' && !OWN_ATTRS.has(name) && !a.hasAttribute(name)) b.removeAttribute(name);
        }
        const props = new Set<string>();
        for (let i = 0; i < a.style.length; i++) {
            const p = a.style.item(i);
            if (OWN_PROP.test(p)) continue;
            props.add(p);
            const v = a.style.getPropertyValue(p), pri = a.style.getPropertyPriority(p);
            if (b.style.getPropertyValue(p) !== v || b.style.getPropertyPriority(p) !== pri) b.style.setProperty(p, v, pri);
        }
        for (let i = b.style.length - 1; i >= 0; i--) {
            const p = b.style.item(i);
            if (!OWN_PROP.test(p) && !props.has(p)) b.style.removeProperty(p);
        }
        if (from.body && to.body && to.body.className !== from.body.className) to.body.className = from.body.className;
    };

    syncRoot();
    syncSheets();
    const first = Promise.all(loading).then(() => undefined);

    const sheets = new MutationObserver((records) => {
        // Only what can be a stylesheet: the head also gets preloads and titles.
        const touches = (n: Node | null): boolean => !!n && (isSheet(n) || (!!n.parentNode && isSheet(n.parentNode)));
        if (records.some(r => touches(r.target) || Array.from(r.addedNodes).some(touches) || Array.from(r.removedNodes).some(touches))) syncSheets();
    });
    sheets.observe(from.head, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['href', 'rel', 'media', 'disabled'] });
    const root = new MutationObserver(syncRoot);
    root.observe(from.documentElement, { attributes: true });
    if (from.body) root.observe(from.body, { attributes: true, attributeFilter: ['class'] });

    return { ready: first, stop() { sheets.disconnect(); root.disconnect(); copies.clear(); } };
}
