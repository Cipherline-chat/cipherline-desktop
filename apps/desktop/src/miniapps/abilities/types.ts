/** The shape of one app ability on this host (contract §31). One folder per ability beside this file. */
import type { Miniapps } from '@cipherline/shared';
import type { Handler } from '../bridge/router';
import type { HostEventName } from '../contract';
import type { RuntimeDeps } from '../runtime/handlers';
import type { RecordScope } from '../runtime/records';

export interface AbilityDeps {
    view: RuntimeDeps['view'];
    manifest: RuntimeDeps['manifest'];
    me: RuntimeDeps['me'];
    token: string;
    host: RuntimeDeps['host'];
    api: RuntimeDeps['api'];
    ui: RuntimeDeps['ui'];
    surface?: 'settings';
    newId: () => string;
    /** One per open frame: keep what belongs to a frame under it, and drop it in `dispose(owner)`. */
    owner: object;
    /** Send this frame an event of the ability. Dropped while the ability is off or for an app without the capability. */
    emit(ev: HostEventName, p?: unknown): void;
    /** For records and sealing (the same scope the rest of the host uses). */
    scope(): RecordScope;
    /** The member pressed inside the app a moment ago. For a question asked from a method that is not a press method. */
    pressed(): boolean;
    /** The member pressed a key they set for this app: it counts like a press inside it. */
    press?(): void;
    /** The member's keyboard is in this app's frame right now, in the app's own channel. */
    hasKeyboard?(): boolean;
}

/** A `miniapp:ability` push from the server, for the install a frame shows. */
export interface AbilityPush { install_id: string; ability: Miniapps.AbilityName; what: string; data: Record<string, unknown> }

export interface DesktopAbility {
    name: Miniapps.AbilityName;
    /** The bridge methods it answers: the ones its shared contract declares. */
    methods: readonly string[];
    /** The words for `AppContext.features`: only what works on this device, for this app. */
    features(deps: AbilityDeps): string[];
    /** Called once per frame. Press rules, capability and parameter checks are done before any of these run. */
    handlers(deps: AbilityDeps): Record<string, Handler>;
    onPush?(push: AbilityPush, deps: AbilityDeps): Promise<Array<[HostEventName, unknown]>>;
    /** The frame closed, or the ability was switched off: give back everything it holds (volumes, status, handles). */
    dispose(owner: object): void;
}
