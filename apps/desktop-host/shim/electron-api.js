// window.electronAPI for Cipherline Next (Rust host).
//
// Runs before any page script. Ported members forward to the host:
//   cl_call(method, args)  → src/bridge.rs (crypto, vault, files, channels…; the allow-list)
//   cl_host(action, args)  → src/main.rs  (windows, dialogs, clipboard, network, toasts, tray,
//                                           and the confirm-then-sign flows)
// Bytes cross as base64 and come back as the type preload.ts returned
// (Uint8Array or ArrayBuffer). Features this host does not have are honest
// "not available" answers, never fake successes. Members not listed read as
// `undefined` (the renderer's "no bridge" path); each one touched is reported
// once to the host log. PARITY.md is the full list.
(() => {
  'use strict';
  if (window.electronAPI) return;
  // The host prepends { platform, macOSMajor } (src/main.rs host_platform_script); taken once and removed.
  const HOST_PLATFORM = (() => {
    const p = globalThis.__CL_HOST_PLATFORM__;
    try { delete globalThis.__CL_HOST_PLATFORM__; } catch { /* not configurable: fine */ }
    const platform = p && (p.platform === 'mac' || p.platform === 'linux') ? p.platform : 'windows';
    const major = p && Number.isInteger(p.macOSMajor) && p.macOSMajor > 0 ? p.macOSMajor : null;
    return { platform, macOSMajor: platform === 'mac' ? major : null };
  })();
  const T = () => window.__TAURI_INTERNALS__;
  const invoke = (cmd, args) =>
    T().invoke(cmd, args).catch((e) => {
      throw e instanceof Error ? e : new Error(typeof e === 'string' ? e : JSON.stringify(e));
    });
  const clean = (args) => args.map((a) => (a === undefined ? null : a));
  const call = (method, ...args) => invoke('cl_call', { method, args: clean(args) });
  // File-store bytes cross raw (src/main.rs cl_bytes / cl_put), not as base64 inside JSON: an ArrayBuffer back from a
  // read, the request body for a write. The write's other arguments ride in a header as base64 JSON (paths need not
  // be ASCII); the bytes argument's own slot there is null.
  const bytesCall = (method, ...args) => invoke('cl_bytes', { method, args: clean(args) });
  const putCall = (method, at, ...args) => {
    const body = toU8(args[at]);
    const rest = clean(args.map((a, i) => (i === at ? null : a)));
    const headers = { 'cl-method': method, 'cl-args': toB64(new TextEncoder().encode(JSON.stringify(rest))) };
    return T().invoke('cl_put', body, { headers }).catch((e) => {
      throw e instanceof Error ? e : new Error(typeof e === 'string' ? e : JSON.stringify(e));
    });
  };
let frameMeterUntil = 0;
function startFrameMeter(ms) {
    const dur = Math.min(Math.max(Number(ms) || 60000, 5000), 300000);
    const running = frameMeterUntil > performance.now();
    frameMeterUntil = performance.now() + dur;
    if (running) return;
    let last = 0, gaps = [], winStart = performance.now();
    const flush = (now) => {
        if (gaps.length > 1) {
            const s = gaps.slice().sort((a, b) => a - b);
            const med = s[Math.floor(s.length / 2)];
            const p95 = s[Math.min(s.length - 1, Math.floor(s.length * 0.95))];
            const long = gaps.filter((g) => g > med * 2.5).length;
            const fps = (gaps.length * 1000) / Math.max(1, now - winStart);
            const d = `fps=${fps.toFixed(1)} p95=${p95.toFixed(1)}ms worst=${s[s.length - 1].toFixed(0)}ms long=${long} vis=${document.visibilityState === 'visible' ? 1 : 0}`;
            host('perfBreadcrumb', 'call:frames', d).catch(() => {});
        }
        gaps = [];
        winStart = now;
    };
    const tick = (now) => {
        if (last) gaps.push(now - last);
        last = now;
        if (now - winStart >= 2000) flush(now);
        if (now < frameMeterUntil) requestAnimationFrame(tick);
        else { flush(now); frameMeterUntil = 0; }
    };
    requestAnimationFrame(tick);
}
  const host = (action, ...args) => invoke('cl_host', { action, args: clean(args) });

  // CI smoke mode only (src/smoke_host.rs puts __CL_SMOKE__ in front of this file when the host decided so): watch
  // this page from the very start, and once it has painted, report to the host, which writes the report and quits.
  // Same verdict as Electron's smoke test: something painted and NO console error (uncaught errors, rejected
  // promises and CSP violations count), plus: the host bridge answered.
  if (window.__CL_SMOKE__ === true) {
    const errors = [];
    const push = (m) => { if (errors.length < 50) errors.push(String(m).slice(0, 2000)); };
    const text = (x) => {
      if (x instanceof Error) return x.stack || x.message;
      if (typeof x === 'string') return x;
      try { return JSON.stringify(x); } catch { return String(x); }
    };
    const consoleError = console.error;
    console.error = function (...a) { push(a.map(text).join(' ')); return consoleError.apply(this, a); };
    window.addEventListener('error', (e) => push('uncaught: ' + text(e.error || e.message)));
    window.addEventListener('unhandledrejection', (e) => push('unhandled rejection: ' + text(e.reason)));
    document.addEventListener('securitypolicyviolation', (e) => push('CSP: ' + e.violatedDirective + ' ' + e.blockedURI));
    // The app's own text: the shim's caption bar and debug log are not the app painting.
    const appChars = () => {
      if (!document.body) return 0;
      let n = document.body.innerText.trim().length;
      for (const id of ['cl-next-caption', 'cl-next-log']) {
        const el = document.getElementById(id);
        if (el) n -= el.innerText.trim().length;
      }
      return Math.max(0, n);
    };
    const t = setInterval(() => {
      const n = appChars();
      if (n === 0) return;
      clearInterval(t);
      const paintedMs = performance.now();
      // settle: a crash just after the first paint still counts
      setTimeout(async () => {
        const bridgeOk = await host('info').then((r) => !!r && r.host === 'cipherline-next', () => false);
        const mem = performance.memory;
        const u = new URL(location.href);
        host('smokeReport', {
          bodyChars: appChars(), errors, bridgeOk, paintedMs,
          url: u.origin + u.pathname,
          jsHeapMb: mem ? Math.round(mem.usedJSHeapSize / 104857.6) / 10 : null,
        }).catch(() => {});
      }, 2000);
    }, 250);
  }

  const toU8 = (data) => (data instanceof Uint8Array ? data
    : ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    : new Uint8Array(data instanceof ArrayBuffer ? data : data.buffer ?? data));
  const toB64 = (data) => {
    const u8 = toU8(data);
    // The engine's own encoder when it has one: no intermediate binary string.
    if (typeof u8.toBase64 === 'function') return u8.toBase64();
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
  };
  // On the page's main thread and hot (files, vault records, ~100 audio chunks a second): the engine's own decoder
  // when it has one, else a plain indexed copy. Never a per-byte callback.
  const fromB64 = typeof Uint8Array.fromBase64 === 'function'
    ? (b64) => Uint8Array.fromBase64(`${b64}`)
    : (b64) => {
      const s = atob(b64);
      const u8 = new Uint8Array(s.length);
      for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
      return u8;
    };
  const toAB = (b64) => fromB64(b64).buffer;

  const listen = (event, cb) => {
    let id = null;
    let dead = false;
    const handler = T().transformCallback((e) => { try { cb(e && 'payload' in e ? e.payload : undefined); } catch (err) { console.error(err); } });
    invoke('plugin:event|listen', { event, target: { kind: 'Any' }, handler })
      .then((eid) => { id = eid; if (dead) invoke('plugin:event|unlisten', { event, eventId: eid }).catch(() => {}); })
      .catch(() => {});
    return () => { dead = true; if (id != null) invoke('plugin:event|unlisten', { event, eventId: id }).catch(() => {}); };
  };
  const on = (event) => (cb) => listen(event, cb);
  const noSub = () => () => {};
  const fwd = (name) => (...a) => call(name, ...a);
  const act = (name) => (...a) => host(name, ...a);

  const FORWARDED = [
    // app + prefs
    'getDeviceName', 'getUserDataPath', 'getStartupFlags', 'setStartupFlags',
    'getProxySettings', 'setProxySettings', 'testProxy',
    'getMinimizeToTray', 'setMinimizeToTray', 'getStartMinimized', 'setStartMinimized',
    'getStartWithWindows', 'setStartWithWindows', 'getLoginItemState', 'getSystemIdleTime',
    // secure store
    'getLocalMasterKeyStatus', 'getBlobCacheKey', 'getSecureStoreCorruption', 'getKeyProtection',
    'ackKeyProtectionNotice', 'getKeyringStatus', 'secureGetMany', 'secureReplaceMany', 'secureDeleteMany',
    'getAvatarKey', 'setAvatarKey', 'listAvatarKeys',
    // identity / prekeys / account proofs
    'getLocalIdentity', 'getIdentityPub', 'ensureIdentityBundle', 'getLowestHeldOtpId', 'getRotationBundle',
    'getDeviceRegisterProof', 'getRecoveryCommitment', 'proveRecoveryKey',
    // DM envelopes
    'encryptMessage', 'encryptMessageV2', 'decryptMessage',
    // channels
    'encryptChannelMessage', 'decryptChannelMessage', 'decryptChannelMessages', 'setChannelKey', 'getChannelKey', 'getLatestChannelEpoch',
    'getLatestChannelEpochRotatesAt', 'listChannelEpochs', 'exportAllChannelKeys', 'installTransferredChannelKeys', 'getChannelKeyFingerprint', 'listChannelEpochFingerprints',
    'discardChannelKey', 'discardChannelKeyIfFingerprint', 'rotateChannelKey', 'setProtectedEpochs',
    // key fast paths: history links + invite key copies (src/key_links.rs)
    'makeHistoryLink', 'openHistoryLink', 'makeInviteCopy', 'openInviteCopy',
    // server key (src/server_key.rs): derived channel keys + the invite's #k= secret locked under the anchor key
    'serverKeyMint', 'serverKeyDeriveInstall', 'newInviteSecret', 'makeInviteAnchor', 'openInviteAnchor',
    // server rule sets (moderation): only prefixed rule-set bytes are signed (src/identity.rs sign_rule_set)
    'signRuleSet',
    // files (confined host-side)
    'readDir', 'deleteFile', 'registerDir', 'backupStagingDir', 'backupBeginWrite', 'backupCommit', 'backupAbort',
    'backupStat', 'listGifFiles', 'listCustomSounds', 'deleteCustomSound',
    'chunkEncryptBegin', 'chunkEncryptEnd', 'chunkEncryptAbort',
    // QR device link
    'linkBegin', 'linkBind', 'linkOpen', 'linkSeal', 'linkEnd',
  ];
  const ACTIONS = [
    'showOpenDialog', 'showSaveDialog', 'readClipboard', 'writeClipboard', 'fetchBinary', 'streamUpload', 'solvePow',
    'revealRecoveryKey', 'recoverWithKey', 'factoryResetSecureStore', 'signDeviceApproval', 'signLinkApproval',
    'notifShow', 'notifCloseAll', 'notifSetBadge', 'trayUpdateState', 'notifFlashTaskbar',
    // App language for the host's own words (tray, native dialogs): a code only (src/host_i18n.rs).
    'i18nSetLanguage',
    // Message-box spell check on the Windows checker (src/spell.rs): words in, verdicts out, nothing leaves the PC.
    'spellCheck', 'spellSuggest', 'spellAdd',
    'isMaximized', 'setContentProtection', 'openScreenRecordingSettings',
    'getRunningProcesses', 'setCustomGames', 'setIgnoredProcesses', 'setGameDetectionEnabled',
    'setGlobalHoldKey', 'syncGlobalShortcuts',
    'diagGetSystemInfo', 'diagSaveReport', 'diagRecordRendererCrash',
    // Renderer 0xC000001D containment: true = keep the camera on VP8 (src/crash_host.rs, cl_host::crash_strike).
    'cameraHwCrashStrike',
    // Google Drive backup (src/drive_host.rs + src/drive.rs): the token never leaves the host.
    'gdriveAuthStart', 'gdriveAuthStatus', 'gdriveDisconnect', 'gdriveResolveFolder', 'gdriveEnsureFolder',
    'gdriveResolveBackupTarget', 'gdriveLocateBackup', 'gdriveStatFile', 'gdriveFindFile', 'gdriveListFolder',
    'gdriveDeleteFolderFiles', 'gdriveUploadFile', 'gdriveDownloadFile',
  ];


  // ── Screen share ──────────────────────────────────────────────────────
  // WebView2 cannot be told which source a getDisplayMedia() call captures (its
  // own picker always shows), so the host captures the source picked in OUR
  // picker (Windows Graphics Capture, src/share.rs) and this hands the page a
  // MediaStreamTrackGenerator track fed with those frames. The handshake is
  // Electron's: getDisplayMedia → onShowScreensharePicker → the renderer answers
  // resolveDesktopSource(id) (its setDisplayMediaRequestHandler contract).
  const hlog = (line) => { host('log', String(line)).catch(() => {}); };
  // Page errors into the LOCAL host log (never sent anywhere): at most 40 lines a session, 300 chars each, so a
  // silent failure on the test PC (e.g. a call join that swallowed its error) leaves a trace. Error name, message
  // and an HTTP status only - no stack, no request or response bodies.
  {
    let left = 40;
    const brief = (v) => {
      if (v instanceof Error || (v && typeof v === 'object' && 'message' in v)) {
        const st = v && v.response && typeof v.response.status === 'number' ? ` status ${v.response.status}` : '';
        return `${v.name || 'Error'}: ${String(v.message).slice(0, 160)}${st}`;
      }
      return typeof v === 'string' ? v.slice(0, 160) : typeof v;
    };
    const fwd = (kind, parts) => {
      if (left <= 0) return;
      left -= 1;
      try { hlog(`page ${kind}: ${parts.map(brief).join(' | ').slice(0, 300)}`); } catch { /* never break the page */ }
    };
    const origError = console.error.bind(console);
    console.error = (...a) => { origError(...a); fwd('error', a); };
    window.addEventListener('error', (e) => fwd('uncaught', [e.error || e.message]));
    window.addEventListener('unhandledrejection', (e) => fwd('rejection', [e.reason]));
  }
  const share = (() => {
    const pickerSubs = new Set();
    let waiting = null; // { resolve, reject, timer }
    const buffers = new Map(); // session → ArrayBuffer (posted by the host)
    const bufferWaiters = new Map();
    const sessions = new Map(); // session → state
    const audioUnlisten = new Map();
    const wv = () => window.chrome && window.chrome.webview;

    const attach = () => {
      const w = wv();
      if (!w || attach.done) return;
      attach.done = true;
      w.addEventListener('sharedbufferreceived', (e) => {
        const d = e.additionalData;
        if (!d || d.cl !== 'share') return;
        const buf = e.getBuffer();
        buffers.set(d.session, buf);
        const k = bufferWaiters.get(d.session);
        if (k) { bufferWaiters.delete(d.session); k(buf); }
      });
      w.addEventListener('message', (e) => {
        if (typeof e.data !== 'string' || !e.data.startsWith('clf:')) return;
        const [, sid, slot] = e.data.split(':');
        onFrame(Number(sid), Number(slot));
      });
    };

    const onFrame = (sid, hint, replay = false) => {
      const s = sessions.get(sid);
      if (!s || s.ended) return;
      if (!replay) s.notified++;
      // A write is still in flight: remember where the newest frame is and send it the moment that write lands (put's completion),
      // instead of waiting for the next notification (up to one frame interval of dead time after every slow write).
      if (s.busy) { if (!replay) s.skippedBusy++; s.pendingHint = hint; return; }
      const buf = buffers.get(sid);
      if (!buf) { s.noBuffer++; return; }
      // Newest complete slot (the hint is only where to start: a skipped notification is fine).
      let best = null;
      for (let i = 0; i < s.slots; i++) {
        const slot = (hint + s.slots - i) % s.slots;
        const dv = s.views[slot] || (s.views[slot] = new DataView(buf, slot * s.slotSize, 32)); // one per slot, not per frame
        const seq = dv.getUint32(0, true);
        if (seq & 1) continue;
        const ts = dv.getFloat64(16, true);
        if (ts > s.lastTs && (!best || ts > best.ts)) best = { slot, seq, ts, dv };
      }
      if (!best) { s.noSlot++; return; }
      const { dv } = best;
      const w = dv.getUint32(4, true), h = dv.getUint32(8, true), fmt = dv.getUint32(12, true), len = dv.getUint32(24, true);
      let frame;
      const buildStart = performance.now();
      try {
        frame = new VideoFrame(new Uint8Array(buf, best.slot * s.slotSize + 32, len), {
          format: fmt === 1 ? 'NV12' : 'BGRX',
          codedWidth: w,
          codedHeight: h,
          timestamp: Math.round(best.ts),
          colorSpace: fmt === 1 ? { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false } : undefined,
        });
      } catch (err) {
        if (!s.warned) { s.warned = true; console.warn('[cipherline-next] share frame rejected', err); hlog(`share ${s.id} frame rejected ${w}x${h} fmt ${fmt} len ${len}: ${err && err.message}`); }
        return;
      }
      const buildMs = performance.now() - buildStart;
      s.buildSum += buildMs; s.buildN++; if (buildMs > s.buildMax) s.buildMax = buildMs;
      if (dv.getUint32(0, true) !== best.seq) { frame.close(); return; } // torn: the host rewrote it meanwhile
      s.lastTs = best.ts;
      s.width = w;
      s.height = h;
      s.frames++;
      put(s, frame);
    };

    // Windows Graphics Capture only delivers a frame when the content changes, so a
    // still screen or window would send nothing: a viewer who joins late, or asks for
    // a keyframe, would see nothing until something moves. Like Chromium's own
    // capturer, repeat the last frame while the source is still (≥ ~2 fps).
    const REPEAT_AFTER_MS = 500;
    const put = (s, frame, repeat = false) => {
      let keep = null;
      try { keep = frame.clone(); } catch { /* closed */ }
      if (s.last) { try { s.last.close(); } catch { /* closed */ } }
      s.last = keep;
      s.lastWriteAt = performance.now();
      s.outTs = Math.max(s.outTs ?? -1, frame.timestamp);
      if (repeat) s.repeats++;
      s.busy = true;
      const writeStart = performance.now();
      s.writer.write(frame).then(() => {
        const ms = performance.now() - writeStart;
        s.writeSum += ms; s.writeN++; if (ms > s.writeMax) s.writeMax = ms;
        s.busy = false;
        if (s.pendingHint !== null && !s.ended) { const h = s.pendingHint; s.pendingHint = null; onFrame(s.id, h, true); }
      }, () => { s.busy = false; end(s, 'writer'); });
    };
    const repeatLast = async (s) => {
      if (s.ended || s.busy || s.copying || !s.last || performance.now() - s.lastWriteAt < REPEAT_AFTER_MS) return;
      // A clone keeps the original timestamp, so copy the pixels into a new frame.
      const src = s.last;
      s.copying = true;
      let f;
      try {
        const buf = new Uint8Array(src.allocationSize());
        const layout = await src.copyTo(buf);
        if (s.ended || s.last !== src) return;
        f = new VideoFrame(buf, {
          format: src.format, codedWidth: src.codedWidth, codedHeight: src.codedHeight, layout,
          timestamp: Math.round(s.outTs + (performance.now() - s.lastWriteAt) * 1000),
          colorSpace: src.colorSpace ? src.colorSpace.toJSON() : undefined,
        });
      } catch { return; } finally { s.copying = false; }
      s.lastTs = Math.max(s.lastTs, f.timestamp); // a later real frame must still be newer
      put(s, f, true);
    };

    const end = (s, why) => {
      if (s.ended) return;
      s.ended = true;
      if (s.last) { try { s.last.close(); } catch { /* closed */ } s.last = null; }
      clearInterval(s.repeatTimer);
      sessions.delete(s.id);
      buffers.delete(s.id);
      host('shareVideoStop', s.id).catch(() => {});
      try { s.writer.close().catch(() => {}); } catch { /* closed */ }
      if (why === 'source_closed') {
        for (const t of s.tracks) {
          try { t.__clStop(); } catch { /* gone */ }
          try { t.dispatchEvent(new Event('ended')); } catch { /* gone */ }
        }
      }
    };
    // `reason` (source_closed | capture_failed) is for the log; the page hears about a failed capture from onShareCaptureNotice, just before this.
    listen('cl:share-ended', (p) => { const s = p && sessions.get(p.session); if (s) { hlog(`share ${s.id} ended by the host: ${p.reason}`); end(s, 'source_closed'); } });

    const n = (c) => (typeof c === 'number' ? c : c && typeof c === 'object' ? (c.max ?? c.ideal ?? c.exact) : undefined);

    // Make a generator track look like a capture to the page: settings, constraints, stop, clone.
    const dress = (s, t) => {
      const origStop = t.stop.bind(t);
      t.__clStop = origStop;
      s.tracks.add(t);
      t.stop = () => { origStop(); s.tracks.delete(t); if (!s.tracks.size) end(s, 'stopped'); };
      const origSettings = t.getSettings.bind(t);
      t.getSettings = () => ({
        ...origSettings(),
        width: s.width || s.srcWidth, height: s.height || s.srcHeight, frameRate: s.fps,
        aspectRatio: (s.width || s.srcWidth) / Math.max(1, s.height || s.srcHeight),
        displaySurface: s.kind === 'screen' ? 'monitor' : 'window', logicalSurface: true, cursor: 'always',
        deviceId: s.sourceId,
      });
      t.getCapabilities = () => ({
        width: { min: 2, max: s.maxWidth }, height: { min: 2, max: s.maxHeight }, frameRate: { min: 1, max: 240 },
        displaySurface: s.kind === 'screen' ? 'monitor' : 'window', deviceId: s.sourceId,
      });
      t.getConstraints = () => ({ ...s.constraints });
      t.applyConstraints = async (c) => {
        c = c || {};
        const fps = n(c.frameRate), mw = n(c.width), mh = n(c.height);
        if (fps) s.fps = fps;
        s.constraints = { ...s.constraints, ...c };
        await host('shareVideoConfigure', s.id, { fps: fps ?? null, maxWidth: mw ?? null, maxHeight: mh ?? null });
      };
      const origClone = t.clone.bind(t);
      t.clone = () => dress(s, origClone());
      try { Object.defineProperty(t, 'label', { value: s.label, configurable: true }); } catch { /* keep the generator's */ }
      // A track the page dropped without stop(): reap the capture when nothing is live.
      return t;
    };

    const startNative = async (sourceId, constraints, pick) => {
      attach();
      const v = (constraints && constraints.video) || {};
      const opts = { maxWidth: n(v.width) ?? null, maxHeight: n(v.height) ?? null, fps: n(v.frameRate) ?? 30 };
      const r = await host('shareVideoStart', sourceId, opts, (pick && pick.grantToken) ?? null, !!(pick && pick.withAudio));
      const buf = buffers.get(r.session) ?? await new Promise((res, rej) => {
        bufferWaiters.set(r.session, res);
        setTimeout(() => { if (bufferWaiters.delete(r.session)) rej(new Error('share buffer never arrived')); }, 5000);
      });
      void buf;
      const gen = new MediaStreamTrackGenerator({ kind: 'video' });
      const s = {
        id: r.session, sourceId, kind: sourceId.startsWith('screen:') ? 'screen' : 'window',
        label: sourceId.startsWith('screen:') ? `screen:${sourceId.split(':')[1]}` : `window:${sourceId.split(':')[1]}`,
        slotSize: r.slotSize, slots: r.slots, srcWidth: r.srcWidth, srcHeight: r.srcHeight,
        maxWidth: r.maxWidth, maxHeight: r.maxHeight, fps: opts.fps, constraints: { ...v },
        writer: gen.writable.getWriter(), tracks: new Set(), lastTs: -1, frames: 0, busy: false, ended: false,
      };
      Object.assign(s, { views: [], notified: 0, skippedBusy: 0, noBuffer: 0, noSlot: 0, repeats: 0, last: null, lastWriteAt: 0, pendingHint: null, buildSum: 0, buildN: 0, buildMax: 0, writeSum: 0, writeN: 0, writeMax: 0, prev: { notified: 0, frames: 0, skippedBusy: 0, repeats: 0 } });
      s.repeatTimer = setInterval(() => repeatLast(s), 250);
      sessions.set(s.id, s);
      dress(s, gen);
      hlog(`share ${s.id} start ${s.kind} src ${s.srcWidth}x${s.srcHeight} box ${s.maxWidth}x${s.maxHeight} fps ${s.fps}`);
      const stat = setInterval(() => {
        if (s.ended) { clearInterval(stat); hlog(`share ${s.id} ended after ${s.frames} frames`); return; }
        hlog(`share ${s.id} notified ${s.notified} delivered ${s.frames} repeats ${s.repeats} busy ${s.skippedBusy} nobuf ${s.noBuffer} noslot ${s.noSlot} last ${s.width}x${s.height}`);
        // Into the report's perf log (numbers only): per second over the last window - what the page was told, what it handed to the
        // encoder pipeline, what it dropped because a write was in flight, and what the frame build + write cost on the page thread.
        // This is the handoff between the host's capture and Chromium's encoder (owner reports 12-13: src_fps swung 1-90 while the host captured ~110/s).
        const d = (k) => Math.round((s[k] - s.prev[k]) / 5);
        const avg = (sum, n) => (n ? (sum / n).toFixed(1) : '0');
        host('perfBreadcrumb', 'call:share_handoff', `notified=${d('notified')}/s delivered=${d('frames')}/s busy_skipped=${d('skippedBusy')}/s repeats=${d('repeats')}/s build_ms=${avg(s.buildSum, s.buildN)} build_max=${s.buildMax.toFixed(0)} write_ms=${avg(s.writeSum, s.writeN)} write_max=${s.writeMax.toFixed(0)} ${s.width}x${s.height}`).catch(() => {});
        s.prev = { notified: s.notified, frames: s.frames, skippedBusy: s.skippedBusy, repeats: s.repeats };
        s.buildSum = s.buildN = s.buildMax = s.writeSum = s.writeN = s.writeMax = 0;
      }, 5000);
      // Safety net: every track gone (ended) without a stop() call → stop capturing.
      const reap = setInterval(() => {
        if (s.ended) return clearInterval(reap);
        for (const t of [...s.tracks]) if (t.readyState === 'ended') s.tracks.delete(t);
        if (!s.tracks.size) { clearInterval(reap); end(s, 'reaped'); }
      }, 2000);
      return gen;
    };

    const md = navigator.mediaDevices;
    if (HOST_PLATFORM.platform !== 'windows') hlog(`share: getDisplayMedia ${md ? typeof md.getDisplayMedia : 'no mediaDevices'}`);
    if (md && typeof md.getDisplayMedia === 'function') {
      const origGDM = md.getDisplayMedia.bind(md);
      md.getDisplayMedia = async (constraints) => {
        if (!pickerSubs.size) return origGDM(constraints);
        if (waiting) { clearTimeout(waiting.timer); waiting.reject(new DOMException('Superseded', 'AbortError')); }
        const picked = new Promise((resolve, reject) => {
          waiting = { resolve, reject, timer: setTimeout(() => { waiting = null; reject(new DOMException('No source was chosen', 'NotAllowedError')); }, 15000) };
        });
        for (const cb of pickerSubs) { try { cb(); } catch (e) { console.error(e); } }
        const pick = await picked;
        if (!pick) throw new DOMException('Permission denied', 'NotAllowedError');
        const sourceId = pick.sourceId;
        // macOS: WebKit captures; macOS's own picker (and its Screen Recording permission) chooses the source.
        // The renderer's pick only says "share", at the quality it asked for in the constraints.
        if (HOST_PLATFORM.platform === 'mac') {
          hlog('share: macOS picker');
          try { return await origGDM(constraints); } catch (err) { hlog(`share: macOS capture failed: ${err && err.name}`); throw err; }
        }
        try {
          const track = await startNative(sourceId, constraints, pick);
          return new MediaStream([track]);
        } catch (err) {
          // Consent said no (the user declined, or a grant was missing / not ours):
          // never fall back to the system picker for a capture the host refused.
          const denied = /denied_[a-z_]+/.exec(String(err && err.message || err));
          if (denied) {
            host('perfBreadcrumb', 'call:share_refused', denied[0]).catch(() => {}); // which of the host's checks said no: a fixed word
            throw new DOMException('Permission denied', 'NotAllowedError');
          }
          console.warn('[cipherline-next] native capture failed; using the system picker', err);
          hlog(`share native start failed: ${err && err.message}`);
          return origGDM(constraints);
        }
      };
    }

    return {
      onPicker(cb) { pickerSubs.add(cb); return () => pickerSubs.delete(cb); },
      async resolve(sourceId, withAudio, grantToken) {
        const w = waiting;
        waiting = null;
        if (!w) return sourceId ? 'no_request' : undefined;
        clearTimeout(w.timer);
        const ok = typeof sourceId === 'string' && /^(screen|window):\d+:\d+$/.test(sourceId);
        // The consent grant the page minted for this pick goes to the host with the start.
        w.resolve(ok ? { sourceId, withAudio: withAudio === true, grantToken: typeof grantToken === 'string' ? grantToken : null } : null);
        return sourceId ? 'ok' : undefined;
      },
      audioSub(kind, event, cb) {
        const prev = audioUnlisten.get(kind);
        if (prev) prev();
        const un = listen(event, cb);
        audioUnlisten.set(kind, un);
        return () => { un(); if (audioUnlisten.get(kind) === un) audioUnlisten.delete(kind); };
      },
      audioUnsub(kind) { const un = audioUnlisten.get(kind); if (un) { un(); audioUnlisten.delete(kind); } },
      stats: () => [...sessions.values()].map((s) => ({ id: s.id, frames: s.frames, width: s.width, height: s.height })),
    };
  })();
  window.__clShare = share;

  // ── webUtils.getPathForFile (Electron's preload file-path cache) ──────────
  // In the capture phase of a file-input change or a drop (before React sees it),
  // post the native File objects to the host with postMessageWithAdditionalObjects;
  // WebView2 gives the host each file's real path, the host allowlists it for
  // encryptFileToTemp and answers with the paths in order. Cached by
  // name + size + lastModified, which is what getPathForFile looks up.
  const _filePaths = new Map();
  const _fileKey = (f) => f.name + '\u0000' + f.size + '\u0000' + f.lastModified;
  const _pendingFiles = new Map();
  let _fileTok = 0;
  let _fileListening = false;
  const _resolveFiles = (files) => {
    const list = Array.from(files || []).filter((f) => typeof File !== 'undefined' && f instanceof File);
    const wv = window.chrome && window.chrome.webview;
    if (!list.length || !wv || typeof wv.postMessageWithAdditionalObjects !== 'function') return;
    if (!_fileListening) {
      _fileListening = true;
      listen('cl:file-paths', (m) => {
        const got = m && _pendingFiles.get(String(m.token));
        if (!got) return;
        _pendingFiles.delete(String(m.token));
        got.forEach((f, i) => { const p = m.paths && m.paths[i]; if (typeof p === 'string' && p) _filePaths.set(_fileKey(f), p); });
      });
    }
    const token = String(++_fileTok);
    _pendingFiles.set(token, list);
    try { wv.postMessageWithAdditionalObjects('cl-files:' + token, list); } catch { _pendingFiles.delete(token); }
  };
  try {
    window.addEventListener('change', (e) => { const t = e.target; if (t && t.tagName === 'INPUT' && t.type === 'file') _resolveFiles(t.files); }, true);
    window.addEventListener('drop', (e) => {
      // A drop on an app's drop zone gives no path to anybody: apps in Next take files by their button (see below).
      if (e.target && e.target.closest && e.target.closest('[data-cl-app-drop]')) return;
      _resolveFiles(e.dataTransfer && e.dataTransfer.files);
    }, true);
  } catch { /* no window yet */ }

  // ── Theme, before the page loads (preload.ts: the synchronous theme:get-sync) ──
  // The renderer's own server answers /__cl/boot-theme synchronously (static_server.rs, kept current by
  // theme_host.rs); from the dev server (another origin) that answer is not JSON, so the snapshot the host
  // put in front of this script at window creation is used. Then data-theme on <html> as early as it exists.
  const PRELOAD_THEME_IDS = ['dark', 'light', 'midnight', 'hc-dark', 'hc-light'];
  const PRELOAD_LIGHT_SCHEME_IDS = ['light', 'hc-light'];
  const PRELOAD_HIGH_CONTRAST_IDS = ['hc-dark', 'hc-light'];
  const bootThemeState = (() => {
    try {
      const x = new XMLHttpRequest();
      x.open('GET', '/__cl/boot-theme', false);
      x.send();
      if (x.status === 200 && (x.getResponseHeader('content-type') || '').includes('application/json')) return JSON.parse(x.responseText);
    } catch { /* fall back to the snapshot */ }
    try { return window.__clBootTheme || null; } catch { return null; }
  })();
  const bootThemeId = bootThemeState && typeof bootThemeState.id === 'string' && PRELOAD_THEME_IDS.includes(bootThemeState.id) ? bootThemeState.id : 'dark';
  const bootCustomTheme = bootThemeState && bootThemeState.pref === 'custom' && bootThemeState.custom && typeof bootThemeState.custom === 'object'
    ? JSON.parse(JSON.stringify(bootThemeState.custom)) : undefined;
  (() => {
    try {
      const mark = () => {
        const el = document.documentElement;
        if (!el) return false;
        if (!el.hasAttribute('data-theme')) {
          el.setAttribute('data-theme', bootThemeId);
          el.setAttribute('data-scheme', PRELOAD_LIGHT_SCHEME_IDS.includes(bootThemeId) ? 'light' : 'dark');
          if (PRELOAD_HIGH_CONTRAST_IDS.includes(bootThemeId)) el.setAttribute('data-contrast', 'high');
        }
        const g = bootCustomTheme && bootCustomTheme.boot && bootCustomTheme.boot.gradient;
        if (Array.isArray(g) && g.length === 3 && g.every((c) => typeof c === 'string' && /^#[0-9A-Fa-f]{6}$/.test(c))) {
          el.style.setProperty('--boot-custom-gradient', `linear-gradient(180deg,${g[0]} 0%,${g[1]} 45%,${g[2]} 100%)`);
          el.setAttribute('data-custom-theme', 'boot');
        }
        return true;
      };
      if (mark()) return;
      const mo = new MutationObserver(() => { if (mark()) mo.disconnect(); });
      mo.observe(document, { childList: true });
    } catch { /* no DOM yet: the engine sets it before React renders */ }
  })();

  const api = {
    platform: HOST_PLATFORM.platform,
    macOSMajor: HOST_PLATFORM.macOSMajor,
    isRustHost: true,
    hostInfo: () => host('info'),
    relaunchApp: () => host('relaunch'),
    // Settings → Storage → "Where your data is kept" (src/storage_host.rs). No path ever goes from here to the host:
    // folders come from a host dialog, and startMove takes only the token that dialog's preflight returned.
    // Windows only: on macOS WKWebView keeps the history outside the profile, so the card stays hidden there (removed below).
    storageLocation: {
      get: () => host('storageLocationGet'),
      choose: () => host('storageLocationChoose'),
      preflightDefault: () => host('storageLocationPreflightDefault'),
      startMove: (token) => host('storageLocationStartMove', String(token)),
      attachChoose: () => host('storageLocationAttachChoose'),
      attachConfirm: (token, recoveryKey) => host('storageLocationAttachConfirm', String(token), typeof recoveryKey === 'string' ? recoveryKey : null),
      detach: () => host('storageLocationDetach'),
      recheck: () => host('storageLocationRecheck'),
      restart: () => host('storageLocationRestart'),
      onStatus: (cb) => listen('cl:storage-status', (e) => { if (e && typeof e.reachable === 'boolean') cb(e); }),
      onMoveAborted: (cb) => listen('cl:storage-move-aborted', () => cb()),
    },
    // The safe copy of the message store (src/store_safety_host.rs; page side: src/utils/storeSafety.ts).
    storeSafety: {
      info: () => host('storeSafetyInfo'),
      opened: (created) => host('storeSafetyOpened', created === true),
      loaded: (report) => host('storeSafetyLoaded', { status: String(report && report.status), records: Number(report && report.records) }),
      retry: () => host('storeSafetyRetry'),
      accept: () => host('storeSafetyAccept'),
      seenNotice: () => host('storeSafetySeenNotice'),
      releaseHold: () => host('storeSafetyReleaseHold'),
      forget: () => host('storeSafetyForget'),
      showFolder: () => host('storeSafetyShowFolder'),
    },
    openExternal: (url) => host('openExternal', String(url)),
    paypalApprove: (url) => host('paypalApprove', String(url)),
    payRedirectWait: () => host('payRedirectWait'),
    payRedirectDone: () => host('payRedirectDone'),
    minimizeWindow: () => host('minimize'),
    maximizeWindow: () => host('maximize'),
    closeWindow: () => host('close'),

    // events
    onBeforeQuit: on('cl:before-quit'),
    onAppResumed: on('cl:resumed'),
    onOsResume: on('cl:resumed'),
    onPowerResumed: on('cl:resumed'),
    onWindowFocus: on('cl:window-focus'),
    onWindowBlur: on('cl:window-blur'),
    onWindowMinimize: on('cl:window-minimize'),
    onWindowHide: on('cl:window-hide'),
    onMaximizeChange: on('cl:maximize-change'),
    onNotificationClicked: on('cl:notification-clicked'),
    onNotificationReplied: on('cl:notification-replied'),
    onTraySetStatus: on('cl:tray-set-status'),
    onTrayToggleDnd: on('cl:tray-toggle-dnd'),
    onTrayLock: on('cl:tray-lock'),
    onTraySignOut: on('cl:tray-sign-out'),
    onUploadProgress: on('cl:upload-progress'),
    onEncryptProgress: on('cl:encrypt-progress'), // encryptFileToTemp: { encrypted, total }
    onWindowRestored: noSub,
    onOsPowerSignal: (cb) => listen('cl:power-signal', (s) => { if (typeof s === 'string') cb(s); }), // src/power_host.rs
    notifReplyReady: () => host('notifReplyReady'),
    onGameDetected: on('cl:game-detected'),
    onGlobalHoldState: (cb) => listen('cl:hold-state', (p) => cb(p && p.slot, p && p.down === true)),
    // Dry run: would this hold key work while another app has focus? (src/hotkeys.rs hold_key_support)
    checkGlobalHoldKey: (combo) => host('checkGlobalHoldKey', combo),
    // true while the focused window is an elevated program that hides the key state from the poll.
    onHoldKeyElevation: (cb) => listen('cl:hold-elevation', (p) => cb(!!(p && p.blocked === true))),
    getHoldKeyDiagnostics: () => host('getHoldKeyDiagnostics'),
    onGlobalShortcut: on('cl:global-shortcut'),
    onGameStopped: on('cl:game-stopped'),
    getCurrentGame: () => host('getCurrentGame'),
    onRichPresenceHeld: on('cl:rpc-held'), // src/rpc_host.rs: { name }

    // secureLocalStore — bytes cross the bridge as base64.
    secureKvOpen: (records) =>
      call('secureKvOpen', (Array.isArray(records) ? records : [])
        .filter((r) => r && typeof r.k === 'string' && r.b instanceof Uint8Array)
        .map((r) => ({ k: r.k, o: r.o ?? null, b: toB64(r.b) }))),
    secureKvSeal: async (records) =>
      (await call('secureKvSeal', records)).map((r) => ({ k: r.k, b: r.b == null ? null : fromB64(r.b) })),

    // files with bytes
    readFile: (p) => bytesCall('readFile', p),
    writeFile: (p, data) => putCall('writeFile', 1, p, data),
    writeBackupFile: (dir, name, data) => putCall('writeBackupFile', 2, dir, name, data),
    backupAppend: (id, data) => putCall('backupAppend', 1, id, data),
    backupWriteAt: (id, off, data) => putCall('backupWriteAt', 2, id, off, data),
    backupReadRange: (p, off, len) => bytesCall('backupReadRange', p, off, len),
    readGifFile: async (id) => new Uint8Array(await bytesCall('readGifFile', id)),
    writeGifFile: (id, data) => putCall('writeGifFile', 1, id, data),
    uploadCustomSound: (name, data) => putCall('uploadCustomSound', 1, name, data),
    readCustomSound: async (file) => new Uint8Array(await bytesCall('readCustomSound', file)),
    chunkEncryptWrite: (id, chunk) => putCall('chunkEncryptWrite', 1, id, chunk),
    saveFileAs: (opts, data) => host('saveFileAs', opts ?? {}, toB64(data)),
    clipboardWriteImage: (png) => host('clipboardWriteImage', toB64(png)),
    // WebView2 never exposes a File's disk path: '' sends uploads down the
    // in-page / chunked encryption paths, exactly as for a pasted image.
    getPathForFile: (file) => (file ? _filePaths.get(_fileKey(file)) || '' : ''),

    // ── Screen share (see the "Screen share" section above `api`) ───────
    getDesktopSources: (types, opts) => host('shareListSources', Array.isArray(types) ? types : [], opts ?? {}),
    // Consent is the user's own pick in our picker, as in Electron when main saw the click.
    captureMintGrant: (sourceId, audio) => host('captureMintGrant', sourceId, audio),
    captureContinueGrant: (sourceId, audio) => host('captureContinueGrant', sourceId, audio),
    resolveDesktopSource: (sourceId, withAudio, grantToken) => share.resolve(sourceId, withAudio, grantToken),
    onShowScreensharePicker: (cb) => share.onPicker(cb),
    getScreenCaptureAccess: async () => 'not-applicable', // as Electron off macOS
    isAudioCaptureSupported: () => host('isAudioCaptureSupported'),
    // Per-app share audio: the apps with an active WASAPI session, as opaque handles the host issued; the
    // start takes a handle + the share grant, never a pid or a name (src/app_audio.rs).
    listAudioApps: () => host('listAudioApps').catch(() => []),
    startAppAudioCapture: (handle, grantToken) => host('startAppAudioCapture', typeof handle === 'string' ? handle : '', grantToken ?? null),
    getOwnPid: () => host('getOwnPid'),
    getPidFromSourceId: (id) => host('getPidFromSourceId', String(id ?? '')),
    startWindowAudioCapture: (pid, mode, grantToken) => host('startWindowAudioCapture', Number(pid) || 0, mode === 'exclude' ? 'exclude' : 'include', grantToken ?? null),
    stopWindowAudioCapture: () => host('stopWindowAudioCapture'),
    onWindowAudioChunk: (cb) => share.audioSub('chunk', 'cl:audio-chunk', (p) => cb({ sampleRate: p.sampleRate, channels: p.channels, data: toAB(p.data) })),
    onWindowAudioProcessExited: (cb) => share.audioSub('exited', 'cl:audio-exited', () => cb()),
    // A failed START is synchronous (the start call answers false); this is a capture that ENDS mid-share (the
    // output device went away) or an app handle whose program is gone ('no-target'). Same payload as Electron.
    onWindowAudioFailed: (cb) => share.audioSub('failed', 'cl:audio-failed', (p) => cb({ reason: String((p && p.reason) ?? 'error') })),
    removeWindowAudioFailedListener: () => share.audioUnsub('failed'),
    removeWindowAudioChunkListener: () => share.audioUnsub('chunk'),
    removeWindowAudioProcessExitedListener: () => share.audioUnsub('exited'),
    getDisplayRefreshRates: () => host('getDisplayRefreshRates'),
    getScreenShareDiagnostics: (sourceId, sharedRect) => host('getScreenShareDiagnostics', sourceId ?? '', sharedRect ?? null),
    getWindowShareGeometry: (sourceId, windowOnly) => host('getWindowShareGeometry', sourceId ?? '', windowOnly === true),
    // Per-frame capture timing of the live (or last) share, kept by the host in a bounded ring (Electron parses
    // Chromium's log for it). `frames` (optional, an integer 10-300) = summarise the newest N frames.
    getScreenCaptureTiming: (frames) => host('getScreenCaptureTiming', frames !== undefined, frames === undefined ? null : frames).catch(() => null),
    // Electron → Next hand-over: the page's kv_enc rows, once, before hydrate
    // (src/utils/kvHandover.ts). Electron has no such member, so its page skips it.
    setHandoverCollector: () => {}, // Electron's half: Next never hands its profile on
    handoverTake: () => host('handoverTake').catch(() => null),
    handoverDone: (ok) => host('handoverDone', !!ok).catch(() => null),
    // HDR share (electron/hdr-share.ts). Electron ships it OFF and Next has no
    // HDR capture addon, so probe/start answer why not and the page uses SDR.
    hdrShare: {
      probe: (sourceId) => host('hdrShareProbe', sourceId ?? null),
      start: (sourceId) => host('hdrShareStart', sourceId ?? null),
      stop: async () => {},
      stats: async () => null,
      setFrameReceiver: () => {},
      onEnded: () => {},
    },
    getAudioOutputFacts: () => host('getAudioOutputFacts').catch(() => []),
    setCallMediaActive: (on) => host('setCallMediaActive', !!on).catch(() => {}),
    setShareActive: (on) => host('setShareActive', !!on).catch(() => {}),
    setCameraActive: (on) => host('setCameraActive', !!on).catch(() => {}),
    traySetCallSpeaking: (inCall, isSpeaking, isMuted, isDeafened) => host('traySetCallSpeaking', !!inCall, !!isSpeaking, !!isMuted, !!isDeafened).catch(() => {}),

    // Not in this build (each is the renderer's documented "not available" answer).
    attestSign: () => host('attestSign'),
    getStagingLockStatus: () => host('stagingLockStatus'),
    getPendingDeepLinkCode: () => host('deepLinkGetPending'),
    getPendingDeepLinkRef: () => host('deepLinkGetPendingRef'),
    peekAttributionClipboard: () => host('peekAttributionClipboard'),
    onDeepLinkInvite: on('cl:deep-link-invite'),
    onDeepLinkRef: on('cl:deep-link-ref'),
    // Theme share links (cipherline://theme#clth1.…): shape-checked by the host, previewed by the renderer.
    onDeepLinkTheme: on('cl:deep-link-theme'),
    getPendingDeepLinkTheme: () => host('deepLinkGetPendingTheme'),
    // Discover links (cipherline://discover/<name>): the page name is shape-checked by the host; the page opens the preview.
    onDeepLinkDiscover: on('cl:deep-link-discover'),
    getPendingDeepLinkDiscover: () => host('deepLinkGetPendingDiscover'),
    // The `#k=` secret of a cipherline://invite link, held in memory by the host for 10 minutes, taken once.
    takeDeepLinkInviteSecret: (code) => host('takeDeepLinkInviteSecret', code),

    // Theme (src/theme_host.rs; electron/theme-boot.ts + theme-custom-boot.ts contract).
    bootThemeId: bootThemeId,
    bootCustomTheme: bootCustomTheme,
    getTheme: () => host('themeGet'),
    setTheme: (pref) => host('themeSet', pref),
    setCustomTheme: (payload) => host('themeSetCustom', payload),
    previewTheme: (payload) => host('themePreview', payload),
    endThemePreview: () => host('themePreviewEnd'),
    // Night dive (src/hooks/useNightDive.ts): the caption buttons follow the darkened title bar. A boolean only.
    setNightDive: (active) => { if (typeof active === 'boolean') host('setNightDive', active).catch(() => {}); },
    onThemeChanged: (cb) => listen('cl:theme-changed', (state) => {
      const custom = state && state.pref === 'custom' && state.custom && typeof state.custom === 'object' ? JSON.parse(JSON.stringify(state.custom)) : undefined;
      cb({ id: String((state && state.id) ?? 'dark'), pref: String((state && (state.pref ?? state.id)) ?? 'dark'), ...(custom ? { custom } : {}) });
    }),
    // Interface size (Settings → Accessibility; electron/ui-scale.ts): get, set(step), change event.
    getUiScale: () => host('uiScaleGet'),
    setUiScale: (percent) => host('uiScaleSet', percent),
    onUiScaleChanged: (cb) => listen('cl:ui-scale-changed', (raw) => {
      if (!raw || typeof raw !== 'object') return;
      const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 100);
      cb({ percent: num(raw.percent), effective: num(raw.effective), max: num(raw.max), source: typeof raw.source === 'string' ? raw.source : 'set' });
    }),
    // Local history transfer between this account's own devices (src/near_host.rs → the near engine in a child copy of the exe).
    // Same members, fallbacks and events as preload.ts; ONLY the own-device transfer members exist (no proximity sign-in ones).
    nearProbe: () => host('nearProbe').catch(() => ({ available: false, bluetooth: 'unsupported', lan: false, biometric: 'unavailable', gate: 'native_confirm' })),
    nearGetState: () => host('nearGetState').catch(() => ({ seq: 0, role: null, state: 'idle' })),
    onNearState: on('cl:near-state'),
    nearApprove: () => host('nearApprove'),
    nearRefuse: () => host('nearRefuse').then(() => undefined, () => undefined),
    nearCancel: () => host('nearCancel').then(() => undefined, () => undefined),
    nearTransferSend: (opts) => host('nearTransferSend', opts).then(() => undefined),
    nearTransferReceive: () => host('nearTransferReceive').then(() => undefined),
    nearTransferResult: () => host('nearTransferResult').catch(() => null),
    nearTransferDiscard: () => host('nearTransferDiscard').then(() => undefined, () => undefined),
    nearTransferPause: () => host('nearTransferPause').then(() => undefined),
    nearTransferResume: () => host('nearTransferResume').then(() => undefined),
    nearTransferRequest: (opts) => host('nearTransferRequest', opts),
    nearOwnDeliver: (a) => host('nearOwnDeliver', a).catch(() => 'ignored'),
    onNearOwnOut: on('cl:near-own-out'),
    // K_xfer arrives as raw bytes (an ArrayBuffer, never a JS string) and is handed over as a Uint8Array the page zeroes after use.
    nearTransferKey: () => invoke('cl_near_key', {}).then((ab) => new Uint8Array(ab)),
    nearTransferKeepPartial: () => host('nearTransferKeepPartial'),
    // diagnostics only: the page's near:prepare rows (src/near_host.rs trace); never fails the transfer
    nearTrace: (fields) => host('nearTrace', fields).then(() => undefined, () => undefined),
    onNearGatePrompt: on('cl:near-gate-prompt'),
    nearGateSubmit: (ticket, value) => host('nearGateSubmit', ticket, value),
    nearGateCancel: (ticket) => host('nearGateCancel', ticket).then(() => undefined, () => undefined),
    // Auto-update (src/update_host.rs + src/update.rs): signed manifest, SHA-512-checked installer.
    onUpdateState: on('cl:update-state'),
    getUpdateState: () => host('updaterGetState'),
    checkForUpdatesNow: () => host('updaterCheckNow'),
    retryUpdate: () => host('updaterRetry'),
    quitAndInstall: () => host('updaterQuitAndInstall'),
    getUpdateChannel: () => host('updaterGetChannel'),
    setUpdateChannel: (channel) => host('updaterSetChannel', channel),
    onGpuProcessRestarted: on('cl:gpu-restarted'),
    reportGpuRecovery: (report) => host('reportGpuRecovery', report).then(() => undefined),
    onRendererResponsive: on('cl:renderer-responsive'),
    onRendererUnresponsive: on('cl:renderer-unresponsive'),
    perfRecord: (rows) => host('perfRecord', rows),
    perfBreadcrumb: (name, detail) => { host('perfBreadcrumb', name, detail).catch(() => {}); },
    // The 60-second capture also measures how smoothly the page paints: every 2 s one row with the frame rate,
    // the 95th-percentile and worst gap between frames, and how many frames took over 2.5x the typical gap
    // (a stutter you can see). requestAnimationFrame runs only for the capture, so it costs nothing otherwise.
    // The frame meter asks for every display frame for the whole capture (165 a second on a 165 Hz screen), which
    // is itself real page and GPU work. Outside a call the page passes { frames: false } and the capture measures
    // the app as it is; the log says the meter was off. An older page (no options) still gets the meter.
    perfStartCapture: (ms, opts) => host('perfStartCapture', ms).then(() => {
      if (opts && opts.frames === false) host('perfBreadcrumb', 'call:frames', 'off no call').catch(() => {});
      else startFrameMeter(ms);
    }),
    // Linux-only driver helpers: not applicable on Windows.
    getVideoEncodeDriverStatus: async () => ({ applicable: false }),
    getNvidiaVaapiStatus: async () => ({ applicable: false }),
    configureDesktopShortcuts: async () => false,
    installVideoEncodeDriver: async () => ({ applicable: false }),
    installNvidiaVaapiDriver: async () => ({ applicable: false }),
    reportLinuxHwEncodeFailure: async () => {},
    retryKeyringUnlock: async () => false, // Linux wallet only
    // Diagnostics ledger: crashes are recorded locally; nothing pending to review.
    diagGetPendingCrashes: () => host('diagGetPendingCrashes'),
    diagClearPendingCrashes: (sigs) => host('diagClearPendingCrashes', sigs ?? null).then(() => undefined),
    diagMarkCrashesSeen: (sigs) => host('diagMarkCrashesSeen', sigs ?? null).then(() => undefined),
    diagGetSuppressedUnclean: () => host('diagGetSuppressedUnclean'),
    diagUncleanPromptOutcome: (o) => host('diagUncleanPromptOutcome', o).then(() => undefined),
    perfGetLog: () => host('perfGetLog'),
    perfClear: () => host('perfClear').then(() => undefined),
    getProcessCpu: () => host('getProcessCpu'),
    onOsLockScreen: on('cl:os-lock'), // src/power_host.rs: lock or suspend
    // "Listening to / Watching" (src/media_host.rs + src/media.rs): the Windows media sessions, by Electron's rules.
    getNowPlaying: (opts) => host('mediaNowPlaying', { includeBrowser: opts?.includeBrowser === true, includeWatching: opts?.includeWatching === true }),
    isMusicPlaying: () => host('mediaMusicPlaying').then((v) => v === true, () => false),
    watchNowPlaying: (opts) => { host('mediaWatch', opts ? { includeBrowser: opts.includeBrowser === true, includeWatching: opts.includeWatching === true } : null).catch(() => {}); },
    onNowPlayingChanged: on('cl:now-playing-changed'),
    mediaStop: () => { host('mediaStop').catch(() => {}); },
    getCurrentGameArt: () => host('getCurrentGameArt').catch(() => null), // src/game_art_host.rs
    // Share helpers of the native capture pipeline (not used with the system picker).
    getShareCapturePath: async () => ({ viaPortal: false, restoreListed: false }), // as Electron off Linux
    getShareForegroundInfo: (sourceId) => host('getShareForegroundInfo', sourceId ?? null),
    getQuickShareForegroundSource: () => host('getQuickShareForegroundSource').catch(() => null),
    onSharePower: on('cl:share-power'),
    onShareGpuSched: on('cl:share-gpu-sched'),
    onShareCaptureNotice: on('cl:share-notice'), // {code: 'capture_fallback' | 'capture_failed'} (src/share_host.rs)
    // Desktop annotation overlay (src/annot_host.rs): Electron's overlay page in a
    // transparent, click-through, capture-excluded window over the shared screen/window.
    annotationOverlayShow: (sourceId) => host('annotShow', String(sourceId ?? '')).then(
      (r) => { host('log', 'annot show -> ' + JSON.stringify(r)).catch(() => {}); return r; },
      (e) => { host('log', 'annot show threw: ' + String(e && e.message || e)).catch(() => {}); throw e; }),
    annotationOverlayPush: (delta) => { host('annotPush', delta).catch(() => {}); },
    annotationOverlayHide: () => host('annotHide'),
    onAnnotationOverlayEnded: on('cl:annot-ended'),
    // Only paths the host resolved from a real File (see getPathForFile above).
    encryptFileToTemp: (filePath) => host('encryptFileToTemp', String(filePath ?? '')),
    onGdriveTransferProgress: on('cl:gdrive-progress'), // src/drive_host.rs: { kind, done, total }
    onReady: noSub,
    unlockStaging: (password) => host('stagingUnlock', password),
    relockStaging: () => host('stagingRelock'),
  };
  for (const name of FORWARDED) api[name] = fwd(name);
  for (const name of ACTIONS) api[name] = act(name);

  // Link embeds (src/embeds/, Electron's media-embed/ + unfurl/). The host visits links ON THIS DEVICE (guarded fetch:
  // https only, private ranges refused, DNS pinned per hop, no cookies, no referrer); the page only ever gets back a
  // same-origin media path (/__cl/media/<token>, streamed by src/static_server.rs) or a draft embed + picture bytes.
  // Arguments are forwarded as given: the host validates every one and rejects, never coerces.
  const pic = (p) => (p && typeof p.bytesB64 === 'string' ? { bytes: fromB64(p.bytesB64), mime: p.mime } : undefined);
  Object.assign(api, {
    youtubeOEmbed: (id) => host('youtubeOEmbed', id),
    // Music embeds: a Bandcamp page's player id ({ kind, id } | null), read on play from that artist's subdomain only.
    bandcampPlayer: (pageUrl) => host('bandcampPlayer', pageUrl),
    registerMedia: (url, kind) => host('registerMedia', url, kind),
    resolveClipMedia: (pageUrl) => host('resolveClipMedia', pageUrl),
    registerClipMedia: (pageUrl, mediaUrl) => host('registerClipMedia', pageUrl, mediaUrl),
    registerPostMedia: (pageUrl, mediaUrl) => host('registerPostMedia', pageUrl, mediaUrl),
    // The SENDER's frame grab: a fresh, byte-budgeted same-origin media path for the video file its own unfurler found.
    registerThumbMedia: (pageUrl, mediaUrl) => host('registerThumbMedia', pageUrl, mediaUrl),
    // The host returns pictures as base64 ({ bytesB64, mime }); the preload returned real Uint8Arrays ({ bytes, mime }).
    unfurlLink: (url) => host('unfurlLink', url).then((r) => {
      if (!r || r.ok !== true) return r;
      const out = { ok: true, embed: r.embed };
      const image = pic(r.image), icon = pic(r.icon);
      if (image) out.image = image;
      if (icon) out.icon = icon;
      if (Array.isArray(r.images)) { const images = r.images.map(pic).filter(Boolean); if (images.length) out.images = images; }
      if (r.snapshot === true) out.snapshot = true;
      if (r.snapshotable === true) out.snapshotable = true;
      if (r.copy && typeof r.copy === 'object') out.copy = r.copy;
      return out;
    }),
    // A page the unfurler read fine but that has no picture: the host snapshots it in a locked-down hidden window
    // (src/snapshot_host.rs) and only for a URL embed:unfurl just flagged. `token` names the job so the page can cancel it.
    snapshotPage: (url, token) => host('snapshotPage', url, token).then((r) => {
      if (!r || r.ok !== true || typeof r.bytesB64 !== 'string') return r;
      return { ok: true, bytes: fromB64(r.bytesB64), mime: r.mime, width: r.width, height: r.height, ms: r.ms };
    }),
    cancelPageSnapshot: (token) => host('cancelPageSnapshot', token),
    // The SENDER's copy of linked media from an EXPIRING link: the whole file, for a URL embed:unfurl just offered a copy of.
    fetchMediaCopy: (url, maxBytes) => host('fetchMediaCopy', url, maxBytes).then((r) => {
      if (!r || r.ok !== true || typeof r.bytesB64 !== 'string') return r;
      const { bytesB64, ...rest } = r;
      return { ...rest, bytes: fromB64(bytesB64) };
    }),
  });

  // In-chat apps (contract section 1; src/miniapps_host.rs + src/miniapps/ in the host): the same `miniapps` object as
  // Electron's preload, every call answering { ok, value } or { ok: false, code, message }. Keys, sealing, the
  // http://clapp.localhost scheme, the bundle cache and the CPU/memory monitor stay in the host; the renderer only sees
  // opened records and frame addresses (apps/desktop/src/miniapps/host.ts wraps this object).
  const mini = (name) => (a) => call(name, a === undefined ? null : a);
  const filesCall = (method, op, args) => {
    const bytes = args && args.bytes;
    if (bytes != null && typeof bytes === 'object') {
      const rest = Object.assign({}, args, { bytes: null });
      return putCall(method, 1, { op, args: rest }, bytes);
    }
    return call(method, { op, args: args === undefined ? null : args }).then((r) => (
      op === 'read' && r && r.ok === true && r.value && typeof r.value.bytes === 'string'
        ? { ok: true, value: { bytes: toAB(r.value.bytes), eof: r.value.eof === true } }
        : r));
  };
  Object.assign(api, {
    // The call in a window of its own (src/call_popout_host.rs): permission to open it, and keep it on top. Nothing of a
    // call passes here.
    callPopout: {
      ticket: () => host('callPopoutTicket'),
      state: () => host('callPopoutState'),
      control: (what, on) => { host('callPopoutControl', what, on === true).catch(() => {}); },
      onState: (cb) => listen('cl:call-popout', cb),
    },
    miniapps: {
      ensureRelease: mini('miniappsEnsureRelease'),
      frameOpen: mini('miniappsFrameOpen'),
      frameClose: mini('miniappsFrameClose'),
      frameVisible: mini('miniappsFrameVisible'),
      revoke: mini('miniappsRevoke'),
      seal: mini('miniappsSeal'),
      open: mini('miniappsOpen'),
      // The private inbox of forms (contract 16.4): file bytes cross as base64 both ways.
      inbox: (a) => {
        const args = { ...(a && a.args) };
        for (const k of ['bytes', 'sealed']) if (args[k] instanceof Uint8Array) args[k] = toB64(args[k]);
        return call('miniappsInbox', { op: a && a.op, args }).then((r) => {
          if (!r || r.ok !== true || !r.value) return r;
          const value = { ...r.value };
          for (const k of ['bytes', 'sealed']) if (typeof value[k] === 'string') value[k] = fromB64(value[k]);
          return { ok: true, value };
        });
      },
      cacheStatus: () => call('miniappsCacheStatus', null),
      cacheSetBudget: mini('miniappsCacheSetBudget'),
      cacheClear: () => call('miniappsCacheClear', null),
      // Shelf files cross as base64 (sealed bytes; the host never opens them).
      shelfPut: (a) => call('miniappsShelfPut', { install_id: a && a.install_id, name: a && a.name, sealed: a && a.sealed != null ? toB64(a.sealed) : null }),
      shelfGet: (a) => call('miniappsShelfGet', a).then((r) => (r && r.ok === true && r.value && typeof r.value.b64 === 'string' ? { ok: true, value: fromB64(r.value.b64) } : r)),
      shelfRemoveInstall: mini('miniappsShelfRemoveInstall'),
      // The helper connection (contract 37.1, src/miniapps/helper.rs): keys stay in the host, envelopes cross.
      helper: mini('miniappsHelper'),
      // Files and transfers (contract 32, src/miniapps/files/). Handles only; a path never reaches this page. Bytes going
      // to disk cross as the raw request body, bytes read come back as base64.
      files: (op, args) => filesCall('miniappsFiles', op, args),
      filesMany: (op, args) => filesCall('miniappsFilesMany', op, args),
      // Dropping a file on an app is not in Next yet (it needs a try on Windows first): the drop zone says so, and the
      // member adds files with the app's button.
      fileDrop: false,
      filesTakeDrop: () => Promise.resolve({ ok: false, code: 'MINIAPP_UNSUPPORTED', message: 'files are added with the button' }),
      onTransfer: (cb) => listen('cl:miniapps-transfer', (t) => { if (t && typeof t.id === 'string') cb(t); }),
      onFrameStopped: (cb) => listen('cl:miniapps-frame-stopped', (m) => { if (m && typeof m.frame_id === 'string' && typeof m.reason === 'string') cb({ frame_id: m.frame_id, reason: m.reason }); }),
      onPointerDown: (cb) => listen('cl:miniapps-pointer-down', (p) => { if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) cb({ x: p.x, y: p.y }); }),
      onPressKey: (cb) => listen('cl:miniapps-press-key', () => cb()),
      // The web slot (contract 9.7, src/miniapps/web_win.rs): a website an admin listed, in a WebView2 of its own. Nothing
      // of the page comes back here: a state, the address the member chose to share, a still picture.
      web: {
        open: mini('miniappsWebOpen'),
        set: mini('miniappsWebSet'),
        place: mini('miniappsWebPlace'),
        go: mini('miniappsWebGo'),
        close: mini('miniappsWebClose'),
        still: (a) => call('miniappsWebStill', a).then((r) => (r && r.ok === true && typeof r.value === 'string' ? { ok: true, value: fromB64(r.value) } : r)),
        address: mini('miniappsWebAddress'),
        picked: mini('miniappsWebPicked'),
        // No `snapshot` yet: the card picture (web_win.rs) has compiled and never run on Windows. Without the member the
        // renderer draws its stand-in picture. See tools/parity-known-gaps.txt.
        focus: mini('miniappsWebFocus'),
        // "Broken" while this computer has no network is "offline" for the member.
        onEvent: (cb) => listen('cl:miniapps-web-event', (e) => { if (e && typeof e.slot === 'string') cb(e.why === 'broken' && navigator.onLine === false ? { ...e, why: 'offline' } : e); }),
      },
      onFrameKey: (cb) => listen('cl:miniapps-frame-key', () => cb()),
      // `ui.openLink` (contract 33, src/miniapps/links.rs): the host checks and rebuilds the address again.
      openLink: (url) => call('miniappsOpenLink', url),
      // Esc while the keyboard is inside an app or video frame: the host says Esc went down, this page knows where
      // focus is (Electron reads `wc.focusedFrame.parent`). Esc in Cipherline's own page is that page's own business.
      onFrameEscape: (cb) => listen('cl:miniapps-frame-escape', () => { const a = document.activeElement; if (a && a.tagName === 'IFRAME') cb(); }),
    },
  });

  // Bot protocol v1, member side (src/app_crypto.rs on vendored cl_crypto::bot): the same `apps` object as Electron's
  // preload. Reply keys, root-key pins, identity/prekey secrets and channel keys stay in the host; errors keep the
  // `[BOTP:<CODE>]` prefix. Everything but setEnabled/isEnabled refuses until the renderer turns apps on.
  Object.assign(api, {
    apps: {
      setEnabled: (on) => call('appsSetEnabled', on === true),
      isEnabled: () => call('appsIsEnabled'),
      pinRoot: (appId, rootPubB64) => call('appsPinRoot', appId, rootPubB64),
      acceptRootChange: (appId, rootPubB64) => call('appsAcceptRootChange', appId, rootPubB64),
      certifiedDeviceKeys: (appId, devices) => call('appsCertifiedDeviceKeys', appId, devices),
      noteAppDevices: (deviceIds) => call('appsNoteAppDevices', deviceIds),
      sealInvocation: (req) => call('appsSealInvocation', req),
      sealVoiceKey: (req) => call('appsSealVoiceKey', req),
      bindInteraction: (pendingId, interactionId) => call('appsBindInteraction', pendingId, interactionId),
      discardPending: (pendingId) => call('appsDiscardPending', pendingId),
      openSelfFanout: (req) => call('appsOpenSelfFanout', req),
      openReply: (req) => call('appsOpenReply', req),
      makeInboxKey: (channelId, scope, epoch) => call('appsMakeInboxKey', channelId, scope, epoch),
      verifyInboxKey: (published) => call('appsVerifyInboxKey', published),
      openPost: (req) => call('appsOpenPost', req),
      rootFingerprint: (rootPubB64) => call('appsRootFingerprint', rootPubB64),
      createSealedWebhookKey: () => call('appsCreateSealedWebhookKey'),
      stripKeyFragments: (value) => call('appsStripKeyFragments', value),
    },
  });

  // "Import from Discord" (src/discord_import_host.rs, logic in src/discord_import/). The user's Discord BOT token is
  // sent to the host once (connect) and lives only in the encrypted vault: nothing here ever receives it back.
  Object.assign(api, {
    discordImport: {
      status: () => host('discordImportStatus'),
      connect: (token) => host('discordImportConnect', { token }),
      checkApp: () => host('discordImportCheckApp'),
      forget: () => host('discordImportForget'),
      listGuilds: () => host('discordImportListGuilds'),
      snapshot: (guildId) => host('discordImportSnapshot', { guildId }),
      image: (req) => host('discordImportImage', req),
      cancel: () => host('discordImportCancel'),
      history: (req) => host('discordImportHistory', req),
      // The host returns the bytes as base64 (bytesB64); the preload returned a Uint8Array.
      media: (req) => host('discordImportMedia', req).then((r) => (r && r.ok ? { ok: true, mime: r.mime, bytes: fromB64(r.bytesB64) } : r)),
      // An import is running in the background: quitting asks first (discord_import/quit_guard.rs).
      setRunning: (running) => host('discordImportSetRunning', { running: running === true }),
    },
  });


  // ── Title bar: what Electron's `titleBarOverlay` draws on Windows ──────────
  // main.ts: frame:false + titleBarOverlay { color #0B0F1E, symbolColor #F4F7FF,
  // height 34 }. The renderer draws no caption buttons on Windows (it relies on
  // that native overlay), so the host draws the same three here, top-right,
  // above the page. Hidden in fullscreen, like the native overlay.
  const mountCaption = () => {
    // macOS keeps its native traffic lights (Electron: titleBarStyle 'hiddenInset'); no drawn buttons.
    if (HOST_PLATFORM.platform !== 'windows') return;
    if (document.getElementById('cl-next-caption') || !document.body) return;
    const style = document.createElement('style');
    style.textContent = `
      #cl-next-caption{position:fixed;top:0;right:0;height:34px;display:flex;z-index:2147483647;
        -webkit-app-region:no-drag;app-region:no-drag;background:var(--cl-cap-bg,#0B0F1E);user-select:none}
      #cl-next-caption.cl-hidden{display:none}
      #cl-next-caption button{width:46px;height:34px;border:0;margin:0;padding:0;background:transparent;
        color:var(--cl-cap-fg,#F4F7FF);font:10px 'Segoe Fluent Icons','Segoe MDL2 Assets';display:flex;align-items:center;
        justify-content:center;cursor:default;outline:none}
      #cl-next-caption button:hover{background:color-mix(in srgb,var(--cl-cap-fg,#F4F7FF) 8%,transparent)}
      #cl-next-caption button:active{background:color-mix(in srgb,var(--cl-cap-fg,#F4F7FF) 14%,transparent)}
      #cl-next-caption button.cl-close:hover{background:#C42B1C;color:#fff}
      #cl-next-caption button.cl-close:active{background:#C83C31;color:#fff}
      #cl-next-caption.cl-blur button{color:color-mix(in srgb,var(--cl-cap-fg,#F4F7FF) 45%,transparent)}
      #cl-next-caption.cl-blur button:hover{color:var(--cl-cap-fg,#F4F7FF)}`;
    document.head.appendChild(style);
    const bar = document.createElement('div');
    bar.id = 'cl-next-caption';
    // Screen Lock (desktop utils/lockIsolation.ts) makes every other child of <body> inert. These
    // are the window's own buttons (Electron's are native, outside the page), so they stay live.
    bar.setAttribute('data-lock-exempt', '');
    const btn = (glyph, label, cls, onClick) => {
      const b = document.createElement('button');
      b.textContent = glyph; b.title = label; b.setAttribute('aria-label', label);
      if (cls) b.className = cls;
      b.tabIndex = -1;
      b.addEventListener('click', onClick);
      bar.appendChild(b);
      return b;
    };
    btn('', 'Minimize', '', () => host('minimize'));
    const max = btn('', 'Maximize', '', () => host('maximize'));
    btn('', 'Close', 'cl-close', () => host('close'));
    const setMax = (m) => { max.textContent = m ? '' : ''; max.title = m ? 'Restore' : 'Maximize'; max.setAttribute('aria-label', max.title); };
    document.body.appendChild(bar);
    // Preview-build test aid: Chromium's fake camera + mic (Ctrl+Alt+Shift+F12 toggles, then restarts).
    host('fakeMedia').then((on) => {
      if (!on) return;
      const tag = document.createElement('span');
      tag.textContent = 'FAKE MEDIA';
      tag.style.cssText = 'align-self:center;margin-right:8px;padding:2px 6px;border-radius:4px;font:700 10px system-ui;color:#0B0F1E;background:#FFC94D';
      bar.insertBefore(tag, bar.firstChild);
    }).catch(() => {});
    window.addEventListener('keydown', (e) => {
      if (e.key === 'F12' && e.ctrlKey && e.altKey && e.shiftKey) { e.preventDefault(); host('toggleFakeMedia').catch(() => {}); }
      if (e.key === 'F10' && e.ctrlKey && e.altKey && e.shiftKey) { e.preventDefault(); host('annotToggleCapturable').catch(() => {}); }
      if (e.key === 'F8' && e.ctrlKey && e.altKey && e.shiftKey) { e.preventDefault(); host('shareCycleCaptureMethod').then((m) => hlog('share capture method for the next share: ' + m), () => {}); }
      if (e.key === 'F9' && e.ctrlKey && e.altKey && e.shiftKey) { e.preventDefault(); host('rpcSelfTest').then((r) => hlog('rpc self-test started on ' + r.pipe), (err) => hlog('rpc self-test: ' + (err && err.message || err))); }
      if (e.key === 'F11' && e.ctrlKey && e.altKey && e.shiftKey) { e.preventDefault(); toggleLogPanel(); }
    }, true);
    host('isMaximized').then(setMax).catch(() => {});
    listen('cl:maximize-change', (m) => setMax(m === true));
    // Theme colours (Electron: the caption overlay's color / symbolColor, repainted on every theme change and preview).
    const HEX = /^#[0-9A-Fa-f]{6}$/;
    listen('cl:window-colors', (c) => {
      if (!c || !HEX.test(c.color) || !HEX.test(c.symbolColor)) return;
      bar.style.setProperty('--cl-cap-bg', c.color);
      bar.style.setProperty('--cl-cap-fg', c.symbolColor);
    });
    host('windowColors').catch(() => {});
    const setFs = (fs) => bar.classList.toggle('cl-hidden', fs === true);
    host('isFullScreen').then(setFs).catch(() => {});
    listen('cl:fullscreen-change', setFs);
    window.addEventListener('blur', () => bar.classList.add('cl-blur'));
    window.addEventListener('focus', () => bar.classList.remove('cl-blur'));
    // The page can replace <body> children wholesale; keep the bar mounted and on top.
    new MutationObserver(() => { if (bar.parentNode !== document.body || bar.nextSibling) document.body.appendChild(bar); })
      .observe(document.body, { childList: true });
  };
  // Preview-build test aid: the host log (counters and fixed words only) in a
  // panel, Ctrl+Alt+Shift+F11 — a windowed build has no console to read.
  let logTimer = 0;
  const toggleLogPanel = () => {
    const old = document.getElementById('cl-next-log');
    if (old) { old.remove(); clearInterval(logTimer); return; }
    const pre = document.createElement('pre');
    pre.id = 'cl-next-log';
    pre.style.cssText = 'position:fixed;left:8px;right:8px;bottom:8px;height:45vh;margin:0;padding:8px;overflow:auto;z-index:2147483646;'
      + 'background:rgba(5,8,18,.94);color:#cfe3ff;font:11px/1.35 Consolas,monospace;white-space:pre-wrap;border:1px solid #2a3a66;border-radius:6px';
    document.body.appendChild(pre);
    const refresh = () => host('logTail', 60).then((t) => { pre.textContent = String(t || '(empty)'); pre.scrollTop = pre.scrollHeight; }).catch((e) => { pre.textContent = 'logTail failed: ' + e; });
    refresh();
    logTimer = setInterval(refresh, 2000);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountCaption);
  else mountCaption();

  // Ctrl/Cmd + = / - / 0 step Settings → Accessibility → Interface size (page-zoom-lock.ts onShortcut).
  // WebView2's own zoom (Ctrl+wheel, its hotkeys) is off (Tauri's zoom_hotkeys_enabled default), so
  // accidental zoom stays blocked like Electron's lockPageZoom.
  window.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const k = e.key;
    const a = (k === '-' || k === '_' || k === 'Subtract' || e.code === 'NumpadSubtract') ? 'out'
      : (k === '=' || k === '+' || k === 'Add' || e.code === 'NumpadAdd') ? 'in'
      : (k === '0' && !e.shiftKey) ? 'reset' : null;
    if (!a) return;
    e.preventDefault();
    host('uiScaleStep', a).catch(() => {});
  }, true);

  // Reload: Ctrl/Cmd+R, Ctrl/Cmd+Shift+R and F5, as Electron's default menu (View → Reload / Force Reload) had it.
  // The host turns WebView2's browser keys off in release builds (main.rs lock_browser_input: no print dialog,
  // find bar or history steps over the app), which also took its reload key away; this puts back only that.
  // Bubble phase, after the page: a page that handles the key itself (preventDefault) keeps it.
  window.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.repeat || e.altKey) return;
    const mod = e.ctrlKey || e.metaKey;
    if (!((mod && (e.key === 'r' || e.key === 'R')) || (e.key === 'F5' && !mod && !e.shiftKey))) return;
    e.preventDefault();
    location.reload();
  });

  // Drag regions: WebView2 handles `-webkit-app-region: drag` natively (wry enables
  // non-client regions), so a mousedown only reaches the page when it didn't. In that
  // case start the move ourselves; the nearest drag/no-drag ancestor decides, as in Electron.
  const regionOf = (el) => {
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      const cs = getComputedStyle(n);
      const r = cs.getPropertyValue('-webkit-app-region') || cs.getPropertyValue('app-region');
      if (r === 'drag' || r === 'no-drag') return r;
    }
    return 'none';
  };
  window.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || e.defaultPrevented) return;
    if (regionOf(e.target) !== 'drag') return;
    if (e.detail === 2) { host('maximize').catch(() => {}); return; }
    host('startDrag').catch(() => {});
  }, true);

  // ── window.nativeShare: the share encoded in the HOST (src/share_encode.rs), Windows only ──
  // preload.ts's Linux bridge, same contract (apps/desktop/src/utils/nativeShareApi.ts), so the renderer's native
  // pipeline (nativeSharePipeline.ts) runs unchanged: a stand-in track, the E2EE worker replacing each stand-in frame
  // with the next access unit IN FRONT OF LiveKit's cryptor. Only used when Settings -> Advanced -> "Hardware screen
  // share (Cipherline Next)" is on; any failure here makes the page share the normal way.
  //
  // Access units arrive in a WebView2 shared buffer (a ring, one per session) with a `cla:<session>:<pos>:<len>`
  // message per record. Each record is copied out and handed to the worker through a MessagePort (the Linux helper's
  // stdout chunks travel the same way). A record overwritten before it was copied (the page stalled for seconds) is
  // dropped and reported as a gap: the injector then waits for the next IDR and asks for one.
  if (HOST_PLATFORM.platform === 'windows') {
    const nativeShare = (() => {
      const evSubs = new Set();
      const exitSubs = new Set();
      let cur = null; // { id, port, buf, head, size, gap, records, overruns }
      const rings = new Map(); // session -> { buf, head, size }
      let attached = false;
      const attach = () => {
        const w = window.chrome && window.chrome.webview;
        if (!w || attached) return;
        attached = true;
        w.addEventListener('sharedbufferreceived', (e) => {
          const d = e.additionalData;
          if (!d || d.cl !== 'nshare') return;
          rings.set(d.session, { buf: e.getBuffer(), head: Number(d.head) || 64, size: Number(d.size) || 0 });
        });
        w.addEventListener('message', (e) => {
          if (typeof e.data !== 'string' || !e.data.startsWith('cla:')) return;
          const [, sid, pos, len] = e.data.split(':');
          onRecord(Number(sid), Number(pos), Number(len));
        });
      };
      const onRecord = (sid, pos, len) => {
        const s = cur;
        if (!s || s.id !== sid || !s.port) return;
        const r = rings.get(sid);
        if (!r || !r.size || !(len > 0) || len > r.size) { s.gap = true; return; }
        const off = r.head + (pos % r.size);
        if (off + len > r.head + r.size) { s.gap = true; return; }
        const copy = new Uint8Array(len);
        copy.set(new Uint8Array(r.buf, off, len));
        // The writer's end AFTER our copy: more than a lap past this record's start = it was overwritten while we read.
        const end = Number(new DataView(r.buf, 0, 8).getBigUint64(0, true));
        if (end - pos > r.size) { s.gap = true; s.overruns++; return; }
        if (s.gap) { s.gap = false; try { s.port.postMessage({ gap: true }); } catch { /* worker gone */ } }
        s.records++;
        try { s.port.postMessage(copy.buffer, [copy.buffer]); } catch { /* worker gone */ }
      };
      listen('cl:native-share', (p) => {
        const s = cur;
        if (!s || !p || p.session !== s.id) return;
        if (p.event === 'fatal') {
          const reason = typeof p.reason === 'string' ? p.reason.slice(0, 160) : 'fatal';
          hlog(`native share ${s.id}: ${reason} (records ${s.records}, overruns ${s.overruns})`);
          for (const cb of [...exitSubs]) { try { cb({ code: 1, reason }); } catch { /* listener failed */ } }
          return;
        }
        for (const cb of [...evSubs]) { try { cb(p); } catch { /* listener failed */ } }
      });
      const stop = async () => {
        const s = cur;
        cur = null;
        if (s) {
          rings.delete(s.id);
          try { s.port.close(); } catch { /* closed */ }
        }
        await host('nativeShareStop').catch(() => {});
      };
      return Object.freeze({
        envFlag: false,
        available: async () => ({ helper: !!(window.chrome && window.chrome.webview) }),
        probe: (args) => host('nativeShareProbe', args ?? null),
        async start(args) {
          const a = args && typeof args === 'object' ? args : {};
          const g = a.grant && typeof a.grant === 'object' ? a.grant : null;
          if (!g || typeof g.sourceId !== 'string' || typeof g.token !== 'string') return { ok: false, error: 'no_grant' };
          attach();
          await stop();
          let r;
          try {
            r = await host('nativeShareStart', {
              grant: { sourceId: g.sourceId, token: g.token },
              width: Number(a.width) || 0, height: Number(a.height) || 0, fps: Number(a.fps) || 30, bitrateBps: Number(a.bitrateBps) || 0,
              capBps: Number(a.capBps) || 0,
            });
          } catch (err) { return { ok: false, error: String((err && err.message) || err).slice(0, 160) }; }
          if (!r || r.ok !== true) return { ok: false, error: String((r && r.error) || 'start_failed').slice(0, 160) };
          const ch = new MessageChannel();
          const s = { id: r.session, port: ch.port1, gap: false, records: 0, overruns: 0 };
          cur = s;
          // The worker's commands (idr / bitrate / preview / low / ack) go to the host, validated there. Acks (one per carried
          // access unit, frame-level backpressure) are coalesced: one call in flight at a time, carrying the newest.
          let ackBusy = false, ackNext = null;
          const sendAck = (m) => {
            if (ackBusy) { ackNext = m; return; }
            ackBusy = true;
            host('nativeShareCmd', s.id, m).catch(() => {}).finally(() => {
              ackBusy = false;
              const n = ackNext; ackNext = null;
              if (n && cur === s) sendAck(n);
            });
          };
          ch.port1.onmessage = (e) => {
            const m = e.data;
            if (cur !== s || !m || typeof m !== 'object' || typeof m.cmd !== 'string') return;
            if (m.cmd === 'ack') { sendAck(m); return; }
            host('nativeShareCmd', s.id, m).catch(() => {});
          };
          // bridgeNativePort (nativeShareDummy.ts) hands this port to the E2EE worker.
          window.postMessage({ kind: 'cl:native-share-port' }, location.origin, [ch.port2]);
          hlog(`native share ${s.id}: started ${r.srcWidth}x${r.srcHeight}`);
          return { ok: true };
        },
        stop,
        onEvent(cb) { evSubs.add(cb); return () => evSubs.delete(cb); },
        onExit(cb) { exitSubs.add(cb); return () => exitSubs.delete(cb); },
      });
    })();
    Object.defineProperty(window, 'nativeShare', { configurable: false, writable: false, value: nativeShare });
  }

  // ── window.audioEngine (preload.ts's second global) ──
  // The page's Strong now runs in its own Web Worker (utils/clAudioNative.ts, public/cl-audio-strong/), the same in
  // Electron and here, and no longer asks this bridge. Electron still exposes it and answers "addon-missing" because the
  // packaged app ships no addon any more; Next answers the same, without a host call.
  const audioEngine = Object.freeze({
    available: async () => ({ available: false, reason: 'addon-missing' }),
    open: async () => ({ ok: false, error: 'addon-missing' }),
    close: async () => ({ ok: true }),
  });
  Object.defineProperty(window, 'audioEngine', { configurable: false, writable: false, value: audioEngine });

  if (HOST_PLATFORM.platform !== 'windows') delete api.storageLocation; // see storageLocation above
  if (HOST_PLATFORM.platform !== 'windows') delete api.storeSafety; // no store on disk to guard, see src/store_safety_host.rs

  const missing = new Set();
  let flush = null;
  window.__clHostMissing = missing;
  const IGNORE = new Set(['then', 'toJSON', 'constructor', '$$typeof', 'nodeType']);

  Object.defineProperty(window, 'electronAPI', {
    configurable: false,
    writable: false,
    value: new Proxy(Object.freeze(api), {
      get(target, prop) {
        if (prop in target) return target[prop];
        if (typeof prop === 'string' && !IGNORE.has(prop) && !missing.has(prop)) {
          missing.add(prop);
          clearTimeout(flush);
          flush = setTimeout(() => host('missing', [...missing].sort().join(', ')).catch(() => {}), 2000);
        }
        return undefined;
      },
    }),
  });
})();
