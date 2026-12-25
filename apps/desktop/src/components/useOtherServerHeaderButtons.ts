import { useEffect, useRef, type RefObject } from 'react';
import { OTHER_SERVERS_CATEGORY_ID } from './emojiPickerTabs';
import * as i18n from '../i18n';

export const HIDE_BUTTON_CLASS = 'cl-os-hide';
export const HIDDEN_BUTTON_CLASS = 'cl-os-hidden';
const GROUP_SELECTOR = `.category[data-id="${OTHER_SERVERS_CATEGORY_ID}"]`;
const EYE_OFF_SVG = '<svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M10.7 5.1A9.9 9.9 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-2.2 3.2M6.6 6.6A17.4 17.4 0 0 0 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2M2 2l20 20"/></svg>';

// Icon (a constant) plus a label set as text, never parsed as HTML.
function setIconLabel(btn: HTMLElement, label: string): void {
    btn.innerHTML = EYE_OFF_SVG;
    const span = document.createElement('span');
    span.textContent = label;
    btn.appendChild(span);
}

/** Shadow-root CSS for the injected header buttons (same look as My Emojis' "+ Add"). */
export const OTHER_SERVER_BUTTON_CSS = `
    ${GROUP_SELECTOR} > .sticky { display: flex !important; align-items: center; justify-content: space-between; gap: 8px; }
    button.${HIDE_BUTTON_CLASS}, button.${HIDDEN_BUTTON_CLASS} {
        display: inline-flex; align-items: center; gap: 4px; flex: none;
        height: 20px; padding: 0 8px 0 6px; margin: 0; border: 0; border-radius: 6px;
        background: rgba(255,255,255,0.08); color: rgba(255,255,255,0.8);
        font: 700 11px/1 var(--font-family, inherit); letter-spacing: 0; text-transform: none; cursor: pointer;
        transition: background 0.15s, color 0.15s, opacity 0.15s;
    }
    /* "Hide" is quiet until the section is pointed at or the button has focus. */
    button.${HIDE_BUTTON_CLASS} { opacity: 0; }
    ${GROUP_SELECTOR}:hover button.${HIDE_BUTTON_CLASS}, button.${HIDE_BUTTON_CLASS}:focus-visible { opacity: 1; }
    button.${HIDE_BUTTON_CLASS}:hover, button.${HIDDEN_BUTTON_CLASS}:hover { background: rgba(37,224,200,0.18); color: rgb(37,224,200); }
    button.${HIDE_BUTTON_CLASS}:focus-visible, button.${HIDDEN_BUTTON_CLASS}:focus-visible { outline: 2px solid rgb(37,224,200); outline-offset: 1px; }
    /* The server name can be long: it shrinks, the button never does. */
    ${GROUP_SELECTOR} > .sticky { min-width: 0; }
`;

export interface OtherServerButtonsState {
    shown: readonly { serverId: string; name: string }[];
    hiddenCount: number;
}

/**
 * "Hide" on each Other-servers section header, and "Hidden (N)" on the
 * group's own header, inside emoji-mart's shadow root (its markup cannot
 * take React). Every section of the group carries the anchor's data-id, in
 * the order the categories were built: index 0 is the anchor, index i the
 * i-th shown server. Re-attached by a MutationObserver whenever emoji-mart
 * re-renders, at most once a frame (the useMyEmojiAddButton pattern).
 */
export function useOtherServerHeaderButtons(
    wrapRef: RefObject<HTMLElement | null>,
    state: OtherServerButtonsState,
    onHide: (serverId: string, name: string) => void,
    onOpenHidden: (anchor: HTMLElement) => void,
): void {
    const latest = useRef({ state, onHide, onOpenHidden });
    useEffect(() => { latest.current = { state, onHide, onOpenHidden }; });
    const syncRef = useRef<() => void>(() => {});

    useEffect(() => {
        let root: ShadowRoot | null = null;
        let observer: MutationObserver | null = null;
        let interval: ReturnType<typeof setInterval> | null = null;
        let frame = 0;

        const sync = () => {
            frame = 0;
            if (!root) return;
            const { state: s } = latest.current;
            const groups = [...root.querySelectorAll<HTMLElement>(GROUP_SELECTOR)];
            groups.forEach((cat, i) => {
                const header = cat.querySelector<HTMLElement>(':scope > .sticky');
                if (!header) return;
                if (i === 0) {
                    let btn = header.querySelector<HTMLButtonElement>(`button.${HIDDEN_BUTTON_CLASS}`);
                    if (s.hiddenCount === 0) { btn?.remove(); return; }
                    if (!btn) {
                        btn = document.createElement('button');
                        btn.type = 'button';
                        btn.className = HIDDEN_BUTTON_CLASS;
                        btn.setAttribute('aria-haspopup', 'menu');
                        btn.addEventListener('click', (e) => {
                            e.stopPropagation();
                            latest.current.onOpenHidden(e.currentTarget as HTMLElement);
                        });
                        header.appendChild(btn);
                    }
                    const label = i18n.t('Hidden ({count})', { count: s.hiddenCount });
                    if (btn.textContent !== label) setIconLabel(btn, label);
                    const tip = i18n.t('Servers whose emojis you hid. Choose one to show it again.');
                    if (btn.title !== tip) { btn.title = tip; btn.setAttribute('aria-label', label); }
                    return;
                }
                const server = s.shown[i - 1];
                let btn = header.querySelector<HTMLButtonElement>(`button.${HIDE_BUTTON_CLASS}`);
                if (!server) { btn?.remove(); return; }
                if (!btn) {
                    btn = document.createElement('button');
                    btn.type = 'button';
                    btn.className = HIDE_BUTTON_CLASS;
                    setIconLabel(btn, i18n.t('Hide'));
                    btn.addEventListener('click', (e) => {
                        e.stopPropagation();
                        const sid = (e.currentTarget as HTMLElement).dataset.serverId;
                        const hit = latest.current.state.shown.find(x => x.serverId === sid);
                        if (hit) latest.current.onHide(hit.serverId, hit.name);
                    });
                    header.appendChild(btn);
                }
                if (btn.dataset.serverId !== server.serverId) {
                    btn.dataset.serverId = server.serverId;
                    const tip = i18n.t("Hide {serverName}'s emojis from this list", { serverName: server.name });
                    btn.title = tip;
                    btn.setAttribute('aria-label', tip);
                }
            });
        };
        const schedule = () => { if (!frame) frame = requestAnimationFrame(sync); };
        syncRef.current = schedule;

        const attach = (): boolean => {
            const picker = wrapRef.current?.querySelector('em-emoji-picker') as (Element & { shadowRoot: ShadowRoot | null }) | null;
            if (!picker?.shadowRoot) return false;
            root = picker.shadowRoot;
            observer = new MutationObserver(schedule);
            observer.observe(root, { childList: true, subtree: true });
            schedule();
            return true;
        };
        if (!attach()) {
            interval = setInterval(() => { if (attach() && interval) { clearInterval(interval); interval = null; } }, 16);
        }
        return () => {
            if (interval) clearInterval(interval);
            if (frame) cancelAnimationFrame(frame);
            observer?.disconnect();
            root?.querySelectorAll(`button.${HIDE_BUTTON_CLASS}, button.${HIDDEN_BUTTON_CLASS}`).forEach(b => b.remove());
            root = null;
        };
    }, [wrapRef]);

    const shownKey = state.shown.map(s => s.serverId).join(',');
    useEffect(() => { syncRef.current(); }, [shownKey, state.hiddenCount]);
}
