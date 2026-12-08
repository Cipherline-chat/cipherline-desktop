// The in-page layout check of window-sizes-check.mjs, shared with i18n-sweep.mjs.
// Runs inside the page (page.evaluate(measure)); returns [{ kind, what }].
export const measure = () => {
    const W = window.innerWidth, H = window.innerHeight;
    const problems = [];
    const desc = (el) => {
        const id = el.id ? `#${el.id}` : '';
        const cls = typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\s+/).slice(0, 3).join('.') : '';
        const t = (el.getAttribute?.('aria-label') || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 50);
        return `${el.tagName.toLowerCase()}${id}${cls}${t ? ` "${t}"` : ''}`;
    };
    const visible = (el) => {
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return false;
        const r = el.getBoundingClientRect();
        return r.width > 1 && r.height > 1;
    };
    const srOnly = (el) => { const cs = getComputedStyle(el); return cs.position === 'absolute' && (cs.clip !== 'auto' || cs.clipPath !== 'none') && el.getBoundingClientRect().width <= 2; };
    const scroller = (el, axis) => /(auto|scroll)/.test(getComputedStyle(el)[axis === 'x' ? 'overflowX' : 'overflowY']);
    /** `f` floats (absolute / fixed / sticky layer) over content `c` that scrolls beneath it in a scroller not holding `f`. */
    const overScrolledContent = (f, c) => {
        let layer = null;
        for (let a = f; a && a !== document.body; a = a.parentElement) if (/(absolute|fixed|sticky)/.test(getComputedStyle(a).position)) { layer = a; break; }
        if (!layer || layer.contains(c)) return false;
        for (let a = c.parentElement; a && a !== document.body; a = a.parentElement) if (scroller(a, 'y') && !a.contains(f)) return true;
        return false;
    };
    const floating = (el) => { for (let a = el; a && a !== document.body; a = a.parentElement) { const p = getComputedStyle(a).position; if (p === 'fixed' || p === 'sticky') return a; if (p === 'absolute' && a.offsetParent && scroller(a.offsetParent, 'y')) return a; if (scroller(a, 'y')) return null; } return null; };
    const clips = (el) => { const cs = getComputedStyle(el); return cs.overflowX !== 'visible' || cs.overflowY !== 'visible'; };

    // 1. sideways page scroll
    const se = document.scrollingElement;
    if (se.scrollWidth > W + 1) problems.push({ kind: 'page-hscroll', what: `document ${se.scrollWidth} > ${W}` });

    // 2. content wider than its box
    for (const el of document.body.querySelectorAll('*')) {
        if (el instanceof SVGElement || !visible(el) || srOnly(el)) continue;
        if (el.closest('[aria-hidden="true"]')) continue; // decoration: judged in the screenshots
        // The kit button's capsule squashes / stretches on press (clPhysics transform): a few px, transient.
        if (el.classList.contains('clb') && el.scrollWidth - el.clientWidth <= 10) continue;
        const cs = getComputedStyle(el);
        if (cs.display === 'inline' || el.clientWidth === 0) continue;
        if (el.scrollWidth <= el.clientWidth + 1) continue;
        if (cs.textOverflow === 'ellipsis') continue; // a deliberately truncated line
        // A child that is itself the overflow (reported there) - report only the innermost.
        const kids = [...el.children].filter(c => !(c instanceof SVGElement) && visible(c));
        if (kids.some(c => c.scrollWidth > c.clientWidth + 1 && getComputedStyle(c).display !== 'inline' && getComputedStyle(c).textOverflow !== 'ellipsis')) continue;
        // Content that overflows only because a descendant is translated / absolutely placed
        // inside the box (e.g. a slider thumb) is not text overflow; require a real child or text past the edge.
        const er = el.getBoundingClientRect();
        let past = 0;
        for (const d of el.querySelectorAll('*')) {
            if (d instanceof SVGElement && d.tagName !== 'svg') continue;
            if (!visible(d) || srOnly(d)) continue;
            // Decoration (confetti, glows) is aria-hidden and may spill on purpose; the
            // screenshots are where its bounds get judged.
            if (d.closest('[aria-hidden="true"]') && !el.closest('[aria-hidden="true"]')) continue;
            // A popover anchored inside `el` floats out of it by design (its own bounds are checked under offscreen).
            const dp = d.closest('[role="menu"], [role="dialog"], [role="listbox"], [role="tooltip"]');
            if (dp && !dp.contains(el)) continue;
            // A deliberate bleed: a negative side margin (e.g. a full-width hover wash into the card's padding).
            let bleed = false;
            for (let x = d; x && x !== el; x = x.parentElement) { const xs = getComputedStyle(x); if (parseFloat(xs.marginLeft) < 0 || parseFloat(xs.marginRight) < 0) { bleed = true; break; } }
            if (bleed && !clips(el)) continue;
            const dr = d.getBoundingClientRect();
            if (getComputedStyle(d).position === 'fixed') continue;
            past = Math.max(past, dr.right - er.right, er.left - dr.left);
        }
        // text nodes
        const range = document.createRange();
        for (const tn of el.childNodes) if (tn.nodeType === 3 && tn.textContent.trim()) { range.selectNodeContents(tn); const rr = range.getBoundingClientRect(); past = Math.max(past, rr.right - er.right, er.left - rr.left); }
        // overflow:visible spills a few px on purpose (status dots, focus rings); a clipping box cuts.
        if (past <= (clips(el) ? 1.5 : 3)) continue;
        problems.push({ kind: 'overflow', what: `${desc(el)} scrollWidth ${el.scrollWidth} > clientWidth ${el.clientWidth} (content ${past.toFixed(0)}px past the edge)${scroller(el, 'x') ? ' [sideways scroller]' : ''}` });
    }

    // 3. floating surfaces and their controls inside the window
    const floats = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [role="tooltip"], .fmt-menu, .fmt-bar')]
        .filter(visible);
    for (const el of document.body.querySelectorAll('*')) {
        if (getComputedStyle(el).position === 'fixed' && visible(el) && !floats.includes(el)) {
            const r = el.getBoundingClientRect();
            if (!(r.width >= W - 1 && r.height >= H - 1)) floats.push(el); // full-window overlays are only backdrops
        }
    }
    const reachable = (el) => {
        // inside the window, or inside a scroll container (itself in the window) that can bring it in
        const r = el.getBoundingClientRect();
        if (r.left >= -1 && r.top >= -1 && r.right <= W + 1 && r.bottom <= H + 1) return true;
        for (let a = el.parentElement; a; a = a.parentElement) {
            if ((scroller(a, 'y') && a.scrollHeight > a.clientHeight + 1) || (scroller(a, 'x') && a.scrollWidth > a.clientWidth + 1)) {
                const ar = a.getBoundingClientRect();
                const inX = r.left >= Math.max(-1, ar.left - 1) && r.right <= Math.min(W + 1, ar.right + 1);
                if (ar.left >= -1 && ar.top >= -1 && ar.right <= W + 1 && ar.bottom <= H + 1 && (inX || scroller(a, 'x'))) return true;
            }
        }
        return false;
    };
    for (const f of floats) {
        const r = f.getBoundingClientRect();
        const big = r.height > H + 1 || r.width > W + 1;
        if (!reachable(f) && !big) problems.push({ kind: 'offscreen', what: `${desc(f)} at [${r.left.toFixed(0)},${r.top.toFixed(0)} ${r.width.toFixed(0)}x${r.height.toFixed(0)}] in ${W}x${H}` });
        for (const c of f.querySelectorAll('button, a[href], input, select, textarea, [role="radio"], [role="menuitemradio"], [role="menuitem"]')) {
            if (!visible(c) || srOnly(c)) continue;
            if (!reachable(c)) { const cr = c.getBoundingClientRect(); problems.push({ kind: 'offscreen', what: `${desc(c)} inside ${desc(f).slice(0, 40)} at [${cr.left.toFixed(0)},${cr.top.toFixed(0)}] in ${W}x${H}, no way to scroll to it` }); }
        }
    }

    // 4. controls cut off sideways by an overflow-hidden ancestor
    const controls = [...document.querySelectorAll('button, a[href], input:not([type="range"]), select, textarea, [role="button"], [role="radio"], [role="menuitemradio"]')]
        .filter(c => visible(c) && !srOnly(c));
    for (const c of controls) {
        const r = c.getBoundingClientRect();
        for (let a = c.parentElement; a && a !== document.body; a = a.parentElement) {
            if (!clips(a) || scroller(a, 'x')) continue;
            const ar = a.getBoundingClientRect();
            if (r.left < ar.left - 1 || r.right > ar.right + 1) { problems.push({ kind: 'clipped', what: `${desc(c)} [${r.left.toFixed(0)}..${r.right.toFixed(0)}] cut by ${desc(a).slice(0, 50)} [${ar.left.toFixed(0)}..${ar.right.toFixed(0)}]` }); break; }
        }
        if (r.right > W + 1 || r.left < -1) problems.push({ kind: 'clipped', what: `${desc(c)} leaves the window sideways [${r.left.toFixed(0)}..${r.right.toFixed(0)}]` });
    }

    // 5. controls overlapping each other (the parts actually shown: a row scrolled out of
    //    its list's box is clipped there, not overlapping what sits below the list)
    const visRect = (el) => {
        const r = el.getBoundingClientRect();
        let l = r.left, t = r.top, rr = r.right, b = r.bottom;
        for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
            if (!clips(a)) continue;
            const ar = a.getBoundingClientRect();
            l = Math.max(l, ar.left); t = Math.max(t, ar.top); rr = Math.min(rr, ar.right); b = Math.min(b, ar.bottom);
        }
        return rr - l > 0 && b - t > 0 ? { left: l, top: t, right: rr, bottom: b } : null;
    };
    for (let i = 0; i < controls.length; i++) for (let j = i + 1; j < controls.length; j++) {
        const a = controls[i], b = controls[j];
        if (a.contains(b) || b.contains(a)) continue;
        const ra = visRect(a), rb = visRect(b);
        if (!ra || !rb) continue;
        const ox = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
        const oy = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
        // A control in a floating layer (absolute / sticky / fixed, e.g. the channel list's
        // "jump to unread" pill) deliberately sits over the content scrolling beneath it.
        if (overScrolledContent(a, b) || overScrolledContent(b, a)) continue;
        // A popover (menu / dialog / listbox / tooltip) covers what is under it by design.
        const pop = (el) => el.closest('[role="menu"], [role="dialog"], [role="alertdialog"], [role="listbox"], [role="tooltip"]');
        if (pop(a) !== pop(b)) continue;
        // A control covered by a modal / backdrop at its own centre is not in play.
        const covered = (el, other) => { const r = el.getBoundingClientRect(); const h = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!h && !el.contains(h) && !other.contains(h) && !h.contains(el); };
        if (covered(a, b) || covered(b, a)) continue;
        if (ox > 2 && oy > 2) {
            // the one on top must be the one hit-tested at the overlap's centre; a covered control under a modal is fine
            const cx = (Math.max(ra.left, rb.left) + Math.min(ra.right, rb.right)) / 2, cy = (Math.max(ra.top, rb.top) + Math.min(ra.bottom, rb.bottom)) / 2;
            const hit = document.elementFromPoint(cx, cy);
            if (!hit || !(a.contains(hit) || b.contains(hit))) continue;
            problems.push({ kind: 'overlap', what: `${desc(a)} overlaps ${desc(b)} by ${ox.toFixed(0)}x${oy.toFixed(0)}` });
        }
    }
    return problems;
};

/**
 * Pseudo-locale only (en-XA): visible text that is NOT pseudo-localized — plain ASCII words —
 * is a string that never went through t() (or user content: names, messages; review the list).
 * Runs inside the page; returns [{ kind: 'untranslated', what }].
 */
export const untranslatedCheck = () => {
    const out = [];
    const seen = new Set();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const text = n.textContent.replace(/\s+/g, ' ').trim();
        if (!text || seen.has(text)) continue;
        const el = n.parentElement;
        if (!el || el.closest('script,style,code,pre,[contenteditable],[aria-hidden="true"],input,textarea')) continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0 || r.bottom < 0 || r.top > innerHeight) continue;
        const cs = getComputedStyle(el);
        if (cs.visibility === 'hidden' || cs.display === 'none' || +cs.opacity === 0) continue;
        // Two plain-ASCII words of 3+ letters in a row: pseudo text has every letter accented.
        if (/\b[A-Za-z]{3,}\b[ ,.'’-]+\b[A-Za-z]{3,}\b/.test(text) && !/[À-ɏḀ-ỿ]/.test(text.replace(/\b[A-Za-z]+\b/g, ''))) {
            seen.add(text);
            out.push({ kind: 'untranslated', what: JSON.stringify(text.slice(0, 90)) });
        }
    }
    return out.slice(0, 25);
};
