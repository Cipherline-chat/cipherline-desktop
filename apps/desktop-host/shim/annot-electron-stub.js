// `electron` for the annotation overlay preload when it runs as a plain page
// script in the Rust host's overlay window: ipcRenderer.on(channel) becomes a
// Tauri event listener. The page can only listen; the host pushes deltas and
// geometry to this window alone (emit_to "annot").
const T = () => window.__TAURI_INTERNALS__;
const EVENTS = { 'annot-overlay:delta': 'cl:annot-delta', 'annot-overlay:geometry': 'cl:annot-geometry' };
const pending = [];
// Errors and first/periodic counters go to the host log (fixed words and counts only).
const report = (msg) => { try { T().invoke('plugin:event|emit', { event: 'cl:annot-log', payload: String(msg).slice(0, 300) }); } catch {} };
window.addEventListener('error', (e) => report('error: ' + (e.message || e.type)));
window.addEventListener('unhandledrejection', (e) => report('rejection: ' + (e.reason && e.reason.message || e.reason)));
const counts = {};
export const ipcRenderer = {
  on(channel, cb) {
    const event = EVENTS[channel];
    if (!event) return;
    const handler = T().transformCallback((e) => {
      const n = (counts[channel] = (counts[channel] || 0) + 1);
      if (n === 1 || n % 50 === 0) report(channel + ' #' + n + (channel.endsWith('geometry') ? ' ' + JSON.stringify(e && e.payload) + ' dpr ' + window.devicePixelRatio + ' win ' + innerWidth + 'x' + innerHeight : ''));
      try { cb(null, e && e.payload); } catch (err) { report('handler: ' + (err && err.message || err)); }
    });
    pending.push(T().invoke('plugin:event|listen', { event, target: { kind: 'Any' }, handler }));
  },
};
// Once every listener is registered, tell the host it can (re)send geometry + strokes.
setTimeout(() => {
  report('page loaded, ' + pending.length + ' listeners');
  Promise.all(pending).then(() => T().invoke('plugin:event|emit', { event: 'cl:annot-ready', payload: null })).catch((e) => report('listen failed: ' + (e && e.message || e)));
}, 0);
