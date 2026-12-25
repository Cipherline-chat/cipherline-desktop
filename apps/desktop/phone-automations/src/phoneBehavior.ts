/**
 * What a phone needs that a computer does not: the system back gesture, and the keyboard covering half the page.
 */

/** Escape is the one "step back" every layer of the kit already listens for (utils/escapeStack.ts): the top one closes itself. */
const escape = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));

/**
 * `window.clBack()`: one step back, exactly as the on-screen buttons would, discard question included. False when there is nothing
 * to step back from (the sheet is gone), so the phone may close the web view itself.
 */
export function stepBack(doc: Document = document): boolean {
    const layers = doc.querySelectorAll('.mod').length;
    if (layers === 0) return false;
    // A menu, a dropdown, or a dialog above the sheet.
    if (layers > 1 || doc.querySelector('.selm.open, .mk-menu')) { escape(); return true; }
    // In the editor: its own Back (to the list), which asks first when something changed.
    const back = doc.querySelector<HTMLButtonElement>('.mab-top .mk-link');
    if (back) { back.click(); return true; }
    escape();
    return true;
}

/** The sheet scrolls as one page: going from the list into the editor (or back) starts at the top, as a new screen would. */
export function startEachScreenAtTheTop(doc: Document = document): void {
    let inEditor = false;
    new MutationObserver(() => {
        const now = !!doc.querySelector('.mab');
        if (now === inEditor) return;
        inEditor = now;
        const sheet = doc.querySelector('.mapp-auto-card');
        if (sheet) sheet.scrollTop = 0;
    }).observe(doc.body, { childList: true, subtree: true });
}

/**
 * The visible height. iOS draws the keyboard over the page without resizing it, so the sheet follows `visualViewport`;
 * Android resizes the web view and both agree.
 */
export function followViewport(win: Window = window): void {
    const root = win.document.documentElement;
    const vv = win.visualViewport;
    const update = () => {
        const height = vv ? vv.height : win.innerHeight;
        const top = vv ? vv.offsetTop : 0;
        root.style.setProperty('--ph-vh', `${Math.round(height)}px`);
        root.style.setProperty('--ph-top', `${Math.round(top)}px`);
        root.style.setProperty('--ph-kb', `${Math.max(0, Math.round(win.innerHeight - height - top))}px`);
        const field = win.document.activeElement;
        if (field instanceof HTMLElement && field.matches('input, textarea')) field.scrollIntoView({ block: 'nearest' });
    };
    update();
    win.addEventListener('resize', update);
    vv?.addEventListener('resize', update);
    vv?.addEventListener('scroll', update);
}
