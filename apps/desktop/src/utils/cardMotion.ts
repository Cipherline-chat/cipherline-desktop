/**
 * Message-card animations run only while the card is on screen.
 *
 * A styled card's animation (drift / pulse / shimmer, styles/message-card.css)
 * animates `background-position`, `box-shadow` or a pseudo-element on the main
 * thread: every frame is a style recalc plus a repaint of the card, and with the
 * feed's scroller painted on the main thread that repaint is the whole feed.
 * It ran for every card MOUNTED in the feed window, which keeps rows up to two
 * screens above and below the reader, so cards nobody could see cost a style
 * recalc and a paint on every frame, scrolling or not. Measured on the feed
 * bench (2,000 messages, cards every ~50 rows): animated cards were ~45 % of the
 * main thread's paint and ~35 % of its style work while scrolling.
 *
 * One shared IntersectionObserver marks a card `data-card-off` while no part of
 * it is visible (clipped by the feed's scroller counts as not visible), and the
 * stylesheet pauses its animation there (`animation-play-state: paused`, so it
 * resumes from the same frame: nothing a reader can see changes). The stylesheet
 * also pauses on-screen cards while the page is being scrolled (idleMotion.ts
 * `data-cl-scrolling`); the slowest-moving card loop is 8 s, so a pause of a few
 * hundred milliseconds is not visible.
 *
 * DOM attribute writes only, never React state: a card scrolling in or out must
 * not re-render its row.
 */

export const CARD_OFF_ATTR = 'data-card-off';

let observer: IntersectionObserver | null = null;
let watched = 0;

function getObserver(): IntersectionObserver | null {
    if (observer) return observer;
    if (typeof IntersectionObserver === 'undefined') return null;
    observer = new IntersectionObserver((entries) => {
        for (const e of entries) {
            if (e.isIntersecting) e.target.removeAttribute(CARD_OFF_ATTR);
            else e.target.setAttribute(CARD_OFF_ATTR, '');
        }
    });
    return observer;
}

/** Start pausing `el`'s animation while it is off screen. Returns the stop function. */
export function watchCardMotion(el: Element): () => void {
    const io = getObserver();
    if (!io) return () => {};
    io.observe(el);
    watched++;
    return () => {
        io.unobserve(el);
        el.removeAttribute(CARD_OFF_ATTR);
        watched--;
        // The last card gone: drop the observer too (a chat switch unmounts every row).
        if (watched <= 0 && observer === io) { io.disconnect(); observer = null; watched = 0; }
    };
}
