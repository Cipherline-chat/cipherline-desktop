/**
 * Developer-key pins on this device (apps-store S5, "Not reviewed" apps). The server pins the developer key at install;
 * this is the device's own copy, so a server that later hands out a different key for the same install is refused
 * here too ("a changed signing key is refused", render 04). First key seen for an install wins; nothing ever replaces
 * it (an admin who really wants the new key removes the app and adds it again, which makes a new install id).
 *
 *   <root>/developer-pins.json   { "<install_id>": "<base64 key>" }   (at most 2000 entries, oldest dropped)
 */
import { MiniappHostError } from './errors';

const KEY_RE = /^[A-Za-z0-9+/]{43}=$/;
const INSTALL_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_PINS = 2000;

export interface PinStorage { read(): string | null; write(json: string): void }

export class DeveloperKeyPins {
    private pins = new Map<string, string>();
    constructor(private readonly storage: PinStorage) {
        try {
            const j = JSON.parse(storage.read() ?? '{}') as Record<string, unknown>;
            for (const [k, v] of Object.entries(j)) if (INSTALL_RE.test(k) && typeof v === 'string' && KEY_RE.test(v)) this.pins.set(k.toLowerCase(), v);
        } catch { /* unreadable file: start empty (the server pin still holds) */ }
    }

    /** Pins on first sight; throws MINIAPP_KEY_CHANGED when the install already has a different key. */
    check(installId: string, key: string): void {
        if (!INSTALL_RE.test(installId)) throw new MiniappHostError('MINIAPP_BAD_INPUT', 'install_id');
        if (!KEY_RE.test(key)) throw new MiniappHostError('MINIAPP_BAD_INPUT', 'developer_key');
        const id = installId.toLowerCase();
        const have = this.pins.get(id);
        if (have === key) return;
        if (have !== undefined) throw new MiniappHostError('MINIAPP_KEY_CHANGED', 'this app is now signed by a different key than when it was added');
        this.pins.set(id, key);
        while (this.pins.size > MAX_PINS) this.pins.delete(this.pins.keys().next().value as string);
        try { this.storage.write(JSON.stringify(Object.fromEntries(this.pins))); } catch { /* best effort; the server pin still holds */ }
    }

    get(installId: string): string | undefined { return this.pins.get(installId.toLowerCase()); }
}
