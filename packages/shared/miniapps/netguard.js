// No page in an app's frame may make the browser look up or connect to a name the app picked (security-review M4).
// ONE file for every host: Electron and Next add it to the script each app document loads first, the phones run it at document start
// (their copy is core/cl-miniapps/src/netguard.js; keep the two the same). After a change here: node scripts/gen-miniapps-netguard.mjs
// CSP does not cover <link rel=dns-prefetch> and <link rel=preconnect>, and nothing below the page sees them either (measured: a real
// Electron with its network log, Android 15 with tcpdump; fetch, images, sockets, speculation rules and plain links do not leave).
// So they are taken away where they can be made: the `rel` attribute and HTML text. Frames go too: the policy never lets one load, but a
// frame's own document (`srcdoc`) would be a page this file has not read, and desktop Chromium connects early to a refused frame's address.
// An address outside the app is refused as an `href` as well: iOS connects to a link's address the moment a finger lands on it (measured),
// Chromium browsers may do so when the pointer rests on it, and no app can follow one anyway, the host closes it when it tries.
// Runs before any code of the app, in every frame but a host's own top page. Everything used later is captured here, because the app can
// change every built-in afterwards. Proven by scripts/check-miniapps-netguard.mjs (attacks with and without it).
(function () {
  'use strict'; // also keeps `fn.caller` from handing these functions to the app
  if (window === window.top) return;
  var R = Reflect, ap = R.apply, gd = R.getOwnPropertyDescriptor, dp = R.defineProperty, keys = R.ownKeys, del = R.deleteProperty;
  var Str = String, lower = Str.prototype.toLowerCase, at = Str.prototype.indexOf, cut = Str.prototype.slice, exec = RegExp.prototype.exec, rep = RegExp.prototype[Symbol.replace];
  var own = function (re, flags) { // a pattern that reads nothing from RegExp.prototype
    dp(re, 'exec', { value: exec }); dp(re, 'flags', { value: flags }); dp(re, 'global', { value: true }); dp(re, 'unicode', { value: false });
    return re;
  };
  var TAG = own(/<(\/?(?:[^\s<>\/:]*:)?)(link|i?frame|fencedframe)(?=[\s\/>])/gi, 'gi'), ENT = own(/<!entity/gi, 'gi');
  // `href` with anything but a plain address inside the app: no scheme, no host, nothing that still has to be decoded.
  var HREF = own(/([\s"'\/:])href(?!\s*=\s*(?:"(?!\/\/)[\w\-.\/?=#%]*"|'(?!\/\/)[\w\-.\/?=#%]*'|(?!\/\/)[\w\-.\/?=#%]+(?=[\s>])))/gi, 'gi');
  var has = function (s, w) { return ap(at, s, [w]) >= 0; };
  var low = function (s) { return ap(lower, s, []); };
  var swap = function (re, s, to) { re.lastIndex = 0; return ap(rep, re, [s, to]); };
  var html = function (v) {
    var s = v === null ? '' : Str(v), l = low(s);
    if (has(l, 'link') || has(l, 'frame')) s = swap(TAG, s, '<$1x-$2');
    return has(l, 'href') ? swap(HREF, s, '$1data-href') : s;
  };
  var hint = function (s) { s = low(s); return has(s, 'dns-prefetch') || has(s, 'preconnect'); };
  var URL_ = window.URL, host = gd(URL_.prototype, 'host').get, proto = gd(URL_.prototype, 'protocol').get, base = location.href, me = new URL_(base), myHost = ap(host, me, []), myProto = ap(proto, me, []);
  /** An address on a host that is not this app's own bundle. (`data:`, `blob:` and `md:flex` have no host.) */
  var outside = function (s) {
    var u;
    try { u = new URL_(s, base); } catch (e) { return true; }
    var h = ap(host, u, []);
    return h !== '' && (h !== myHost || ap(proto, u, []) !== myProto);
  };
  var local = function (n) { n = low(n); return ap(cut, n, [ap(at, n, [':']) + 1]); };
  /** May this attribute NOT have this value? */
  var bad = function (name, s) { name = local(name); return name === 'rel' ? hint(s) : name === 'href' && outside(s); };
  var frame = function (n) { n = low(n); return n === 'iframe' || n === 'frame' || n === 'fencedframe'; };

  var method = function (o, name, wrap) {
    var d = o && gd(o, name);
    if (d && typeof d.value === 'function') { d.value = wrap(d.value); dp(o, name, d); }
  };
  var setter = function (o, name, wrap) {
    var d = o && gd(o, name);
    if (d && d.set) { d.set = wrap(d.set); dp(o, name, d); }
  };
  var P = function (n) { var c = window[n]; return c && c.prototype; };
  var get = function (o, name) { var d = o && gd(o, name); return d && d.get; };
  var el = P('Element'), attr = P('Attr'), node = P('Node'), attrName = get(attr, 'name'), attrValue = get(attr, 'value'), nodeType = get(node, 'nodeType');
  var copy = function (a) { var r = { __proto__: null, length: a.length }; for (var i = 0; i < a.length; i++) r[i] = a[i]; return r; };

  // 1. HTML text.
  var text = function (i) { return function (f) { return function () { var a = copy(arguments); if (i < a.length) a[i] = html(a[i]); return ap(f, this, a); }; }; };
  var known = { innerHTML: 1, outerHTML: 1, insertAdjacentHTML: 1, setHTMLUnsafe: 1, setHTML: 1, getHTML: 1 };
  [el, P('HTMLElement'), P('ShadowRoot'), P('Document'), P('HTMLDocument')].forEach(function (o) {
    if (!o) return;
    setter(o, 'innerHTML', text(0)); setter(o, 'outerHTML', text(0));
    method(o, 'insertAdjacentHTML', text(1)); method(o, 'setHTMLUnsafe', text(0)); method(o, 'setHTML', text(0));
    // A way to add HTML that did not exist when this was written (streams) is not offered.
    keys(o).forEach(function (k) { if (typeof k === 'string' && has(low(k), 'html') && !known[k]) del(o, k); });
    // Text in pieces cannot be checked, and no app needs it.
    ['write', 'writeln'].forEach(function (k) { method(o, k, function () { return function () { throw new TypeError('document.write is not available to apps'); }; }); });
    method(o, 'execCommand', text(2));
  });
  method(window.Document, 'parseHTMLUnsafe', text(0)); method(window.Document, 'parseHTML', text(0));
  method(P('Range'), 'createContextualFragment', text(0));
  method(P('DOMParser'), 'parseFromString', function (f) {
    return function (s, type) { s = html(s); if (has(low(s), '<!entity')) s = swap(ENT, s, '<!x-entity'); return ap(f, this, [s, type]); };
  });
  del(window, 'XSLTProcessor');
  var xhr = P('XMLHttpRequest');
  if (xhr) { del(xhr, 'responseXML'); setter(xhr, 'responseType', function (f) { return function (v) { v = Str(v); if (low(v) !== 'document') ap(f, this, [v]); }; }); }

  // 2. Frames: an unknown element takes their place. (None can be parsed either, so there is none to clone.)
  var doc = P('Document');
  method(doc, 'createElement', function (f) { return function (n, o) { n = Str(n); return ap(f, this, frame(n) ? ['x-' + n] : arguments.length < 2 ? [n] : [n, o]); }; });
  method(doc, 'createElementNS', function (f) {
    return function (ns, n, o) { n = Str(n); var tag = ap(cut, n, [ap(at, n, [':']) + 1]); if (frame(tag)) n = 'x-' + tag; return ap(f, this, arguments.length < 3 ? [ns, n] : [ns, n, o]); };
  });
  method(P('CustomElementRegistry'), 'define', function (f) {
    return function (n, c, o) {
      var x = o == null ? undefined : o.extends;
      if (x === undefined) return ap(f, this, [n, c]);
      x = Str(x);
      if (frame(x)) throw new TypeError('Frames are not available to apps');
      return ap(f, this, [n, c, { __proto__: null, extends: x }]);
    };
  });

  // 3. The attributes themselves, by every road to them.
  method(el, 'setAttribute', function (f) { return function (n, v) { if (arguments.length < 2) return ap(f, this, arguments); n = Str(n); v = Str(v); if (!bad(n, v)) ap(f, this, [n, v]); }; });
  method(el, 'setAttributeNS', function (f) { return function (ns, n, v) { if (arguments.length < 3) return ap(f, this, arguments); n = Str(n); v = Str(v); if (!bad(n, v)) ap(f, this, [ns, n, v]); }; });
  var named = function (f) { return function (a) { if (bad(ap(attrName, a, []), ap(attrValue, a, []))) return null; return ap(f, this, [a]); }; };
  ['setAttributeNode', 'setAttributeNodeNS'].forEach(function (k) { method(el, k, named); });
  ['setNamedItem', 'setNamedItemNS'].forEach(function (k) { method(P('NamedNodeMap'), k, named); });
  var value = function (f) {
    return function (v) {
      if (ap(nodeType, this, []) !== 2) return ap(f, this, [v]);
      v = v === null ? '' : Str(v);
      if (!bad(ap(attrName, this, []), v)) ap(f, this, [v]);
    };
  };
  setter(attr, 'value', value); setter(attr, 'nodeValue', value); setter(attr, 'textContent', value);
  setter(node, 'nodeValue', value); setter(node, 'textContent', value);
  var rel = function (f) { return function (v) { v = Str(v); if (!hint(v)) ap(f, this, [v]); }; };
  var href = function (f) { return function (v) { v = Str(v); if (!outside(v)) ap(f, this, [v]); }; };
  ['HTMLAnchorElement', 'HTMLAreaElement'].forEach(function (k) {
    setter(P(k), 'href', href);
    ['protocol', 'host', 'hostname', 'port', 'username', 'password'].forEach(function (part) { setter(P(k), part, function () { return function () {}; }); });
  });
  setter(P('SVGAnimatedString'), 'baseVal', href);
  setter(P('HTMLLinkElement'), 'rel', rel); setter(P('HTMLLinkElement'), 'relList', rel);
  var list = P('DOMTokenList'), tokens = function (f) {
    return function () { var a = copy(arguments); for (var i = 0; i < a.length; i++) { if (typeof a[i] === 'boolean' || a[i] === undefined) continue; a[i] = Str(a[i]); if (hint(a[i])) return false; } return ap(f, this, a); };
  };
  ['add', 'toggle', 'replace'].forEach(function (k) { method(list, k, tokens); });
  setter(list, 'value', rel);
})();
