/**
 * The two scripts a web slot page gets before its own code runs (contract §9.7). Neither can talk to Cipherline: there is
 * no message channel, and the page gains nothing from finding them. They are the SECOND layer: permissions, the proxy, the
 * navigation rules and view-only input are enforced outside the page (slot.ts).
 *
 * One source for every host: scripts/gen-miniapps-web-policy.mjs writes the same text to
 * apps/desktop-host/src/miniapps/web-page.json, which Next compiles in and the phones carry a copy of. Plain ES2020, no imports.
 */

/** Runs in the page's own world, first in every document and frame: takes away interfaces a shown website has no use for here. */
export const HARDEN_SCRIPT = String.raw`(() => {
  const drop = (o, names) => { if (!o) return; for (const k of names) { try { delete o[k]; } catch {} try { if (k in o) Object.defineProperty(o, k, { value: undefined, writable: false, configurable: false }); } catch {} } };
  drop(globalThis, ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'RTCSessionDescription', 'RTCIceCandidate', 'RTCRtpSender', 'RTCRtpReceiver', 'WebTransport', 'PaymentRequest', 'PublicKeyCredential', 'PasswordCredential',
    'FederatedCredential', 'IdentityCredential', 'OTPCredential', 'DigitalCredential', 'CredentialsContainer', 'showOpenFilePicker', 'showSaveFilePicker', 'showDirectoryPicker', 'EyeDropper', 'Notification', 'PushManager', 'queryLocalFonts',
    'getScreenDetails', 'documentPictureInPicture', 'launchQueue', 'SharedWorker', 'ServiceWorkerContainer', 'ServiceWorker', 'ServiceWorkerRegistration', 'MediaRecorder', 'IdleDetector', 'NDEFReader', 'cookieStore']);
  if (globalThis.Navigator) drop(Navigator.prototype, ['credentials', 'serviceWorker', 'bluetooth', 'usb', 'hid', 'serial', 'mediaDevices', 'getUserMedia', 'webkitGetUserMedia', 'share', 'canShare', 'clipboard', 'wakeLock',
    'registerProtocolHandler', 'unregisterProtocolHandler', 'requestMIDIAccess', 'geolocation', 'getInstalledRelatedApps', 'keyboard', 'contacts', 'xr', 'presentation', 'setAppBadge', 'clearAppBadge', 'getBattery', 'login', 'managed']);
  const quiet = (o, names, out) => { if (!o) return; for (const k of names) { try { if (typeof o[k] === 'function') Object.defineProperty(o, k, { value: function () { return out; }, writable: false, configurable: false }); } catch {} } };
  quiet(globalThis, ['print', 'alert'], undefined); quiet(globalThis, ['confirm'], false); quiet(globalThis, ['prompt', 'openDatabase'], null);
  if (globalThis.Document) {
    const real = Document.prototype.execCommand;
    if (real) Object.defineProperty(Document.prototype, 'execCommand', { value: function (c, ...a) { return /^(?:copy|cut|paste)$/i.test(String(c)) ? false : real.call(this, c, ...a); }, writable: false, configurable: false });
  }
  // Closed shadow trees would hide password fields from the guard below.
  if (globalThis.Element && Element.prototype.attachShadow) {
    const real = Element.prototype.attachShadow;
    Object.defineProperty(Element.prototype, 'attachShadow', { value: function (o) { return real.call(this, Object.assign({}, o, { mode: 'open' })); }, writable: false, configurable: false });
  }
})();`;

export const SIGNIN_OFF_TEXT = 'Signing in is turned off here';

/**
 * Runs in its own world (the page cannot see or change it): switches off password, one-time-code, card and file fields, and
 * keeps clicks and typing out in "scroll only". `__clInput(mode)` is called by the host when the mode changes.
 * Hosts that cannot see mouse and keys themselves (Next, the phones) put `__clSay` into this world: three words, `press`,
 * `typed` and `used`, never what was pressed or typed. Only events of a real person count (`isTrusted`).
 */
export const guardScript = (mode: 'full' | 'scroll' | 'view'): string => String.raw`(() => {
  if (globalThis.__clInput) { globalThis.__clInput('${mode}'); return; }
  let mode = '${mode}';
  globalThis.__clInput = (m) => { mode = m; if (m !== 'full') { const a = deep(document); if (a && a !== document.body && a.blur) a.blur(); } };
  const deep = (root) => { let a = root.activeElement; while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement; return a; };
  const WORDS = /pass ?-?_?(?:word|code|phrase|wd)|passwor[dt]|kennwort|contrase|mot de passe|\bsenha\b|\bparola\b|wachtwoord|has[lł]o|пароль|密码|密碼|パスワード|비밀번호|one[- ]?time|\botp\b|\b2fa\b|verification code|security code|\bpin ?code\b/i;
  const AUTO = /(?:current|new)-password|one-time-code|\bcc-|webauthn/i;
  const label = (e) => { let t = ''; try { for (const l of e.labels || []) t += ' ' + l.textContent.slice(0, 120); } catch {} return [e.name, e.id, e.placeholder, e.title, e.getAttribute('aria-label'), t].filter(Boolean).join(' ').slice(0, 600); };
  const secret = (e) => {
    if (!e || e.nodeType !== 1) return false;
    const tag = e.localName;
    if (tag !== 'input' && tag !== 'textarea' && !e.isContentEditable) return false;
    if (tag === 'input' && (e.type === 'password' || e.type === 'file')) return true;
    if (AUTO.test(e.getAttribute('autocomplete') || '')) return true;
    if (tag === 'input' && /^(?:text|tel|number|search|email|url)$/.test(e.type) === false) return false;
    try { const s = getComputedStyle(e).webkitTextSecurity; if (s && s !== 'none') return true; } catch {}
    return WORDS.test(label(e));
  };
  const off = (e) => {
    // Only write what differs: the observer below hears every write, and an endless write would hang the page.
    const put = (k, v) => { try { if (e[k] !== undefined && e[k] !== v) e[k] = v; } catch {} };
    if (e.isContentEditable) put('contentEditable', 'false');
    put('disabled', true); put('value', ''); put('placeholder', '${SIGNIN_OFF_TEXT}'); put('title', '${SIGNIN_OFF_TEXT}');
    try { e.blur && e.blur(); } catch {}
  };
  // A closed shadow tree that came with the HTML is closed to this script as well, and what is typed in it arrives as typed into its host. Nobody can tell what kind of
  // field it is, so it takes no typing, and after the first try no cursor either.
  const hidden = new WeakSet();
  const shut = (e, ev) => {
    if (!e || e.nodeType !== 1 || e.localName === 'input' || e.localName === 'textarea') return false;
    if (hidden.has(e)) return true;
    if (!/^(?:beforeinput|input|compositionstart)$/.test(ev.type)) return false;
    if (!e.isContentEditable) return true;
    if (ev.type !== 'beforeinput' || !ev.getTargetRanges || /^(?:history|format)/.test(ev.inputType)) return false;
    const at = ev.getTargetRanges()[0]; // none for a text box; a place in the same tree for an editable element itself
    return !at || at.startContainer.getRootNode() !== e.getRootNode();
  };
  const target = (ev) => (ev.composedPath && ev.composedPath()[0]) || ev.target;
  const stop = (ev) => { ev.preventDefault(); ev.stopImmediatePropagation(); };
  // document.open() takes every listener off the page, ours too: they are kept in a list and put back (the same function twice counts once).
  const list = [];
  const on = (names, f, passive) => { for (const n of names) list.push([n, f, { capture: true, passive: !!passive }]); };
  const listen = () => { for (const [n, f, o] of list) addEventListener(n, f, o); };
  let told = 0;
  const say = (w) => { try { if (w === 'used') { const n = Date.now(); if (n - told < 1000) return; told = n; } globalThis.__clSay && globalThis.__clSay(w); } catch {} };
  on(['pointerdown', 'touchstart', 'wheel', 'keydown', 'beforeinput', 'compositionstart'], (ev) => {
    const n = ev.type;
    if (!ev.isTrusted || mode === 'view') return;
    say('used');
    if (mode !== 'full') return;
    if (n === 'pointerdown' || (n === 'keydown' && ev.key === 'Enter')) say('press');
    if (n === 'beforeinput' || n === 'compositionstart' || (n === 'keydown' && ((ev.key.length === 1 && ev.key !== ' ' && (ev.altKey || !(ev.ctrlKey || ev.metaKey))) || /^(?:Process|Dead|Unidentified|Backspace)$/.test(ev.key)))) say('typed');
  }, true);
  on(['paste', 'drop', 'dragover', 'dragenter', 'beforeprint'], stop);
  on(['keydown', 'keypress', 'beforeinput', 'input', 'compositionstart', 'focusin'], (ev) => {
    const t = target(ev), n = ev.type;
    if (mode !== 'full' && n !== 'input') { if (n === 'focusin') { try { t.blur(); } catch {} } else if (!(n === 'keydown' && SCROLL.has(ev.key))) stop(ev); return; }
    if (shut(t, ev)) { stop(ev); hidden.add(t); try { t.blur(); } catch {} return; }
    if (secret(t)) { stop(ev); off(t); }
  });
  const SCROLL = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End', ' ']);
  on(['click', 'auxclick', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'contextmenu', 'submit', 'change', 'dragstart'], (ev) => {
    if (mode !== 'full' && ev.isTrusted) stop(ev);
  });
  // A finger may scroll, but the page does not hear it.
  on(['touchstart', 'touchmove', 'touchend', 'touchcancel', 'pointermove', 'pointerover', 'pointerenter'], (ev) => { if (mode !== 'full' && ev.isTrusted) ev.stopImmediatePropagation(); }, true);
  const sweep = (root) => {
    if (!root.querySelectorAll) return;
    for (const e of root.querySelectorAll('input, textarea, [contenteditable]')) if (secret(e)) off(e);
    for (const e of root.querySelectorAll('*')) if (e.shadowRoot) watch(e.shadowRoot);
  };
  const seen = new WeakSet();
  const watch = (root) => {
    if (seen.has(root)) return; seen.add(root);
    new MutationObserver((list) => {
      for (const m of list) {
        if (m.type === 'attributes') { if (secret(m.target)) off(m.target); continue; }
        if (m.target === document) listen(); // the whole document was replaced
        for (const n of m.addedNodes) { if (n.nodeType !== 1) continue; if (secret(n)) off(n); if (n.shadowRoot) watch(n.shadowRoot); sweep(n); }
      }
    }).observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['type', 'autocomplete', 'disabled', 'name', 'placeholder', 'contenteditable'] });
    sweep(root);
  };
  watch(document);
  addEventListener('DOMContentLoaded', () => sweep(document), { once: true });
  // A shadow tree attached after its host was added makes no mutation: look again when something in it is touched.
  on(['pointerover'], (ev) => { for (const e of (ev.composedPath ? ev.composedPath() : [])) if (e.shadowRoot) watch(e.shadowRoot); }, true);
  listen();
})();`;

/** User-origin style sheet (Electron): also reaches fields in shadow trees the guard cannot see. A hidden field cannot take focus or typing. */
export const USER_CSS = `input[type="password" i], input[type="file" i], input[autocomplete~="one-time-code" i], input[autocomplete*="password" i] { visibility: hidden !important; }`;

/** Facts the host asks for after a load: does the page label itself adult? Read in the guard's world. */
export const FACTS_SCRIPT = String.raw`(() => {
  const m = [...document.querySelectorAll('meta[name="rating" i], meta[http-equiv="rating" i], meta[name="voluntary content rating" i]')].map((e) => String(e.content || '')).join(' ').slice(0, 2000);
  return { adult: /\b(?:adult|mature|restricted)\b|RTA-5042-1996-1400-1577-RTA/i.test(m) };
})()`;

// ── response headers and browser switches every host sets ──

const DENIED_FEATURES = ['camera', 'microphone', 'geolocation', 'payment', 'publickey-credentials-get', 'publickey-credentials-create', 'identity-credentials-get', 'digital-credentials-get', 'midi',
    'display-capture', 'fullscreen', 'picture-in-picture', 'clipboard-read', 'clipboard-write', 'screen-wake-lock', 'idle-detection', 'local-fonts', 'storage-access', 'accelerometer', 'gyroscope', 'magnetometer', 
    'window-management', 'xr-spatial-tracking', 'keyboard-map', 'gamepad', 'encrypted-media', 'browsing-topics', 'join-ad-interest-group', 'run-ad-auction', 'attribution-reporting'];
export const PERMISSIONS_POLICY = DENIED_FEATURES.map((f) => `${f}=()`).join(', ');
/** No `allow-modals`, downloads, pointer lock, presentation, top navigation by frames. Pop-ups stay "allowed" only so the host hears about them and loads the link in place. */
export const SANDBOX = 'sandbox allow-scripts allow-same-origin allow-forms allow-popups';
export const BLINK_OFF = 'WebUSB,WebHID,Serial,WebBluetooth,PaymentRequest,Notifications,PushMessaging,Presentation,WebShare,FileSystemAccessLocal,WebOTP,FedCm,DigitalGoods,ContactsManager,DocumentPictureInPictureAPI,SharedWorker,WebNFC,BackForwardCache,SpeculationRulesPrefetchProxy';

/** The text of `web-page.json` (Next and the phones). */
export const pageJson = (): string => JSON.stringify({
    _: 'GENERATED from apps/desktop/electron/miniapps/web/page-scripts.ts by apps/desktop/scripts/gen-miniapps-web-policy.mjs',
    harden: HARDEN_SCRIPT, guard: { full: guardScript('full'), scroll: guardScript('scroll'), view: guardScript('view') }, facts: FACTS_SCRIPT, css: USER_CSS,
    sandbox: SANDBOX, permissions_policy: PERMISSIONS_POLICY, blink_off: BLINK_OFF, signin_off: SIGNIN_OFF_TEXT,
}, null, 1) + '\n';
