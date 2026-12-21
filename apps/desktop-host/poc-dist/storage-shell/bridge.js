// window.storageShell for the storage shell page (src/storage_shell.rs): Electron's
// storage-shell-preload.ts over Tauri events. The page may emit "ready" and one of a fixed
// set of action names, and listen for the view. No path or other value goes to the host.
(function () {
  'use strict';
  var T = function () { return window.__TAURI_INTERNALS__; };
  var ACTIONS = ['retry', 'locate', 'use-default', 'quit', 'cancel', 'retry-move', 'rollback', 'relaunch'];
  var emit = function (event, payload) {
    return T().invoke('plugin:event|emit', { event: event, payload: payload });
  };
  var listening = [];
  Object.defineProperty(window, 'storageShell', {
    configurable: false,
    writable: false,
    value: Object.freeze({
      // The host pushes the view on "ready": wait until the view listener is registered.
      ready: function () {
        Promise.all(listening).then(function () { return emit('cl:storage-shell-ready', null); }).catch(function () {});
      },
      act: function (name) {
        if (typeof name === 'string' && ACTIONS.indexOf(name) >= 0) emit('cl:storage-shell-act', name).catch(function () {});
      },
      onView: function (cb) {
        var handler = T().transformCallback(function (e) { cb(e && e.payload); });
        listening.push(T().invoke('plugin:event|listen', { event: 'cl:storage-shell-view', target: { kind: 'Any' }, handler: handler }));
      },
    }),
  });
})();
