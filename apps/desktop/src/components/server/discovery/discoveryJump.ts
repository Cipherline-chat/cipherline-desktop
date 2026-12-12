import type { ReadinessTarget } from '../../discover/discoveryApi';
import type { ServerSettingsTab } from '../../../utils/serverSettingsAccess';
import type { RulesPage } from '../ServerRulesTab';
import type { SafetyTarget } from '../safety/safetyLogic';

/**
 * Where "Take me there" goes for each readiness requirement (Server settings → Discovery).
 *
 * - `tab` + optional sub-page: the settings page that fixes it.
 * - `selector`: the control to outline once that page has drawn (see `spotlight`). These are the existing test ids
 *   of those controls, so a rename shows up in `discoveryJump.test.ts`, not as a jump that silently lands nowhere.
 * - `userSettings`: the fix is in the person's own account settings, not the server's (two-step sign-in).
 *
 * `server_guide` is switched inline on the Discovery page and `channels` lists the channels by name, so neither jumps.
 */
export interface DiscoveryJump {
    tab?: ServerSettingsTab;
    rulesPage?: RulesPage;
    safetyTarget?: SafetyTarget;
    selector?: string;
    userSettings?: 'devices';
}

export function discoveryJump(target: ReadinessTarget): DiscoveryJump | null {
    switch (target) {
        case 'account_security': return { userSettings: 'devices' };
        case 'roles': return { tab: 'roles' };
        case 'rules_gate': return { tab: 'rules', rulesPage: 'rules', selector: '[data-testid="rules-gate"]' };
        case 'safety_level': return { tab: 'safety', safetyTarget: 'level', selector: '[data-testid="safety-level"]' };
        case 'safety_join': return { tab: 'safety', safetyTarget: 'join', selector: '[data-testid="cond-age"]' };
        case 'safety_raid': return { tab: 'safety', safetyTarget: 'spam', selector: '[data-testid="rule-raid"]' };
        case 'rules_media': return { tab: 'rules', rulesPage: 'filters', selector: '[data-preset="explicit_blur"]' };
        case 'server_guide':
        case 'channels':
        default:
            return null;
    }
}

export const SPOT_CLASS = 'dsy-spot';
const SPOT_MS = 2800;

/**
 * Outline a control the readiness list sent the owner to: wait (up to `timeoutMs`) for the page to draw it, scroll it
 * into the middle of the view, and give it a short pulsing ring. Returns a cancel function. Does nothing, quietly, if
 * the control never appears (a page that changed shape still opens; it just isn't outlined).
 */
export function spotlight(selector: string, opts: { timeoutMs?: number; root?: ParentNode; reducedMotion?: boolean } = {}): () => void {
    const root = opts.root ?? document;
    const deadline = Date.now() + (opts.timeoutMs ?? 3000);
    let raf = 0;
    let timer = 0;
    let done = false;
    const tick = () => {
        if (done) return;
        const el = root.querySelector<HTMLElement>(selector);
        if (el) {
            done = true;
            el.scrollIntoView?.({ block: 'center', behavior: opts.reducedMotion ? 'auto' : 'smooth' });
            el.classList.remove(SPOT_CLASS);
            void el.offsetWidth; // restart the animation when the same control is outlined twice
            el.classList.add(SPOT_CLASS);
            timer = window.setTimeout(() => el.classList.remove(SPOT_CLASS), SPOT_MS);
            return;
        }
        if (Date.now() < deadline) raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => { done = true; window.cancelAnimationFrame(raf); window.clearTimeout(timer); };
}
