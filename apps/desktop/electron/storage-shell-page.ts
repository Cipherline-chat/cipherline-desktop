/**
 * The storage shell's page and words (shell: electron/storage-shell.ts).
 *
 * One self-contained HTML document, loaded as a data: URL under
 * `default-src 'none'` with the one inline script pinned by its hash. The
 * script renders a `ShellView` it gets from the preload bridge
 * (`window.storageShell`) and never touches HTML with a user string: every
 * path and message goes in through textContent.
 *
 * No `electron` import (storage-shell-page.test.ts).
 */
import * as nodeCrypto from 'crypto';
import type { MissingReason } from './storage-location';
import type { MoveErrorCode, MoveStage } from './storage-move';
import { SPLASH_TOKENS_CSS } from './splash-style';

export type ShellView =
    | {
        mode: 'missing';
        dir: string | null;
        reason: MissingReason;
        busy: null | 'retry' | 'locate' | 'default';
        /** A one-line result of the last action ("That folder doesn’t hold Cipherline data."). */
        notice: string | null;
    }
    | {
        mode: 'move';
        from: string;
        to: string;
        toDefault: boolean;
        stage: MoveStage;
        done: number;
        total: number;
        cancelling: boolean;
        error: { code: MoveErrorCode | 'unexpected'; text: string } | null;
        finished: { leftover: string | null } | null;
    };

export function formatBytes(n: number): string {
    if (!Number.isFinite(n) || n < 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    let v = n;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return `${i === 0 ? v : v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`;
}

export function missingReasonText(reason: MissingReason): string {
    switch (reason) {
        case 'missing-dir': return "The folder isn’t there. The drive may be unplugged, or the network share isn’t connected.";
        case 'timeout': return "The folder didn’t answer in time. The network share or drive may be offline.";
        case 'missing-marker': return "The folder is there, but it doesn’t hold your Cipherline data. The drive letter may now belong to a different drive.";
        case 'other-store': return 'The folder holds a different Cipherline data folder, not the one this computer was using.';
        case 'pointer-corrupt': return "Cipherline can’t read the setting that says where your data is.";
        case 'journal-corrupt': return "Cipherline can’t read the record of an earlier move.";
        case 'error': return "Cipherline couldn’t read the folder (it may be locked, or you may not have permission).";
        case 'ok': return '';
    }
}

export function moveErrorText(code: MoveErrorCode | 'unexpected'): string {
    switch (code) {
        case 'app-still-running': return "Cipherline didn’t close in time, so its files couldn’t be copied safely.";
        case 'source-missing': return "Your current data folder couldn’t be read. Is the drive or share still connected?";
        case 'target-not-empty': return 'The new folder already has files in it. Pick an empty folder.';
        case 'no-space': return "There isn’t enough free space in the new location.";
        case 'copy-failed': return "Copying to the new location failed. The drive or share may have disconnected, or it’s read-only.";
        case 'verify-failed': return "The copy didn’t match the original when it was read back, so it wasn’t used.";
        case 'switch-failed': return "Cipherline couldn’t save the new location setting.";
        case 'cancelled': return 'The move was cancelled.';
        case 'unexpected': return 'Something went wrong during the move.';
    }
}

export function stageText(stage: MoveStage, done: number, total: number): string {
    const half = total / 2;
    switch (stage) {
        case 'waiting': return 'Waiting for Cipherline to close…';
        case 'preparing': return 'Getting ready…';
        case 'copying': return `Copying… ${formatBytes(Math.min(done, half))} of ${formatBytes(half)}`;
        case 'verifying': return `Checking the copy… ${formatBytes(Math.max(0, Math.min(done - half, half)))} of ${formatBytes(half)}`;
        case 'switching': return 'Switching over…';
        case 'cleaning': return 'Removing the old copy…';
    }
}

/** Every string the page shows that does not come from the view itself. Passed to the script as data. */
function pageStrings(): Record<string, string> {
    return {
        missingTitle: "Can’t find your Cipherline data",
        missingLead: 'Your message history and this device’s keys are kept in a folder you chose:',
        missingSafe: 'Nothing has been deleted. Reconnect the drive or share, then try again.',
        retry: 'Try again',
        locate: 'Find the folder…',
        useDefault: 'Use the default location',
        quit: 'Quit',
        defaultTitle: 'Start fresh in the default location?',
        defaultBody1: 'Cipherline will open with an empty store in its default folder on this computer. You’ll sign in again, and this computer will be set up as a new device. Get your history back from a backup or from another device.',
        defaultBody2: 'The folder below is not touched. If it comes back, choose “Find the folder…” to switch to it again.',
        defaultConfirm: 'Use the default location',
        cancel: 'Cancel',
        moveTitle: 'Moving your Cipherline data',
        moveTitleBack: 'Moving your data back to the default folder',
        from: 'From',
        to: 'To',
        moveNote: 'Keep the drive or share connected. If this is interrupted, your data stays in the old folder and the move picks up again the next time you open Cipherline.',
        errorTitle: "The move didn’t finish",
        errorSafe: 'Your data is still in the old folder. Nothing was deleted.',
        tryAgain: 'Try again',
        keepOld: 'Keep the old location',
        doneTitle: 'All moved',
        doneBody: 'Opening Cipherline…',
        leftover: 'The old copy couldn’t be removed. It isn’t used any more, so you can delete it yourself:',
        open: 'Open Cipherline',
    };
}

const SCRIPT = `
(function () {
  var S = JSON.parse(document.getElementById('strings').textContent);
  var api = window.storageShell;
  var root = document.getElementById('root');
  var confirmDefault = false;
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function btn(label, kind, action, disabled) {
    var b = el('button', 'btn ' + kind, label);
    b.type = 'button';
    if (disabled) b.disabled = true;
    b.addEventListener('click', function () { action(); });
    return b;
  }
  function pathBox(p) { return el('div', 'path', p || '—'); }
  function act(name) { api.act(name); }
  function render(v) {
    root.textContent = '';
    var card = el('main', 'card');
    root.appendChild(card);
    var head = el('div', 'brand');
    head.appendChild(el('span', 'dot'));
    head.appendChild(el('span', 'name', 'Cipherline'));
    card.appendChild(head);
    if (v.mode === 'missing') {
      if (confirmDefault) {
        card.appendChild(el('h1', '', S.defaultTitle));
        card.appendChild(el('p', '', S.defaultBody1));
        card.appendChild(el('p', 'muted', S.defaultBody2));
        card.appendChild(pathBox(v.dir));
        var row0 = el('div', 'row');
        row0.appendChild(btn(S.cancel, 'ghost', function () { confirmDefault = false; render(v); }, !!v.busy));
        row0.appendChild(btn(S.defaultConfirm, 'warn', function () { act('use-default'); }, !!v.busy));
        card.appendChild(row0);
        return;
      }
      card.appendChild(el('h1', '', S.missingTitle));
      card.appendChild(el('p', '', S.missingLead));
      card.appendChild(pathBox(v.dir));
      card.appendChild(el('p', 'reason', v.reasonText));
      card.appendChild(el('p', 'muted', S.missingSafe));
      if (v.notice) card.appendChild(el('p', 'notice', v.notice));
      var row = el('div', 'row');
      row.appendChild(btn(v.busy === 'retry' ? S.retry + '…' : S.retry, 'primary', function () { act('retry'); }, !!v.busy));
      row.appendChild(btn(S.locate, 'ghost', function () { act('locate'); }, !!v.busy));
      card.appendChild(row);
      var row2 = el('div', 'row minor');
      row2.appendChild(btn(S.useDefault, 'link', function () { confirmDefault = true; render(v); }, !!v.busy));
      row2.appendChild(btn(S.quit, 'link', function () { act('quit'); }, false));
      card.appendChild(row2);
      return;
    }
    if (v.finished) {
      card.appendChild(el('h1', '', S.doneTitle));
      if (v.finished.leftover) {
        card.appendChild(el('p', '', S.leftover));
        card.appendChild(pathBox(v.finished.leftover));
        var r3 = el('div', 'row');
        r3.appendChild(btn(S.open, 'primary', function () { act('relaunch'); }, false));
        card.appendChild(r3);
      } else {
        card.appendChild(el('p', 'muted', S.doneBody));
      }
      return;
    }
    if (v.error) {
      card.appendChild(el('h1', '', S.errorTitle));
      card.appendChild(el('p', 'reason', v.error.text));
      card.appendChild(el('p', 'muted', S.errorSafe));
      var r4 = el('div', 'row');
      r4.appendChild(btn(S.tryAgain, 'primary', function () { act('retry-move'); }, false));
      r4.appendChild(btn(S.keepOld, 'ghost', function () { act('rollback'); }, false));
      card.appendChild(r4);
      return;
    }
    card.appendChild(el('h1', '', v.toDefault ? S.moveTitleBack : S.moveTitle));
    var grid = el('div', 'fromto');
    grid.appendChild(el('span', 'lbl', S.from)); grid.appendChild(pathBox(v.from));
    grid.appendChild(el('span', 'lbl', S.to)); grid.appendChild(pathBox(v.to));
    card.appendChild(grid);
    var bar = el('div', 'bar');
    var fill = el('div', 'fill');
    var pct = v.total > 0 ? Math.min(100, Math.round((v.done / v.total) * 100)) : 0;
    fill.style.width = pct + '%';
    if (v.total === 0) bar.className = 'bar busy';
    bar.appendChild(fill);
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-valuenow', String(pct));
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', '100');
    card.appendChild(bar);
    card.appendChild(el('p', 'stage', v.stageText));
    card.appendChild(el('p', 'muted', S.moveNote));
    var r5 = el('div', 'row');
    var canCancel = v.stage !== 'switching' && v.stage !== 'cleaning';
    r5.appendChild(btn(v.cancelling ? S.cancel + '…' : S.cancel, 'ghost', function () { act('cancel'); }, !canCancel || v.cancelling));
    card.appendChild(r5);
  }
  api.onView(render);
  api.ready();
})();
`;

const CSS = `
${SPLASH_TOKENS_CSS}
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  html, body { margin: 0; min-height: 100%; background: var(--cl-abyss); color: var(--cl-text);
    font-family: 'Nunito', ui-rounded, 'Segoe UI Variable Text', 'Segoe UI', system-ui, Ubuntu, Cantarell, sans-serif; }
  body { display: flex; align-items: center; justify-content: center; padding: 24px; }
  @media (max-height: 540px), (max-width: 500px) { body { padding: 12px; } .card { padding: 18px 18px 16px; } h1 { font-size: 19px; } }
  #root { width: 100%; max-width: 520px; }
  .card { background: var(--cl-deep); border: 1px solid var(--cl-border); border-radius: 18px; padding: 24px 26px 22px; }
  .brand { display: flex; align-items: center; gap: 8px; margin-bottom: 14px; color: var(--cl-muted); font-weight: 800; font-size: 13px; letter-spacing: .02em; }
  .dot { width: 10px; height: 10px; border-radius: 50%; background: var(--cl-lume); }
  h1 { font-family: 'Fredoka', 'Nunito', ui-rounded, 'Segoe UI', system-ui, sans-serif; font-weight: 500; font-size: 21px; margin: 0 0 10px; line-height: 1.25; }
  p { margin: 0 0 10px; font-size: 14px; line-height: 1.5; }
  .muted { color: var(--cl-muted); font-size: 13px; }
  .reason { color: var(--cl-glow); font-weight: 700; }
  .notice { color: var(--cl-glow); font-size: 13px; }
  .stage { font-weight: 700; margin-top: 10px; font-variant-numeric: tabular-nums; }
  .path { font-family: 'JetBrains Mono', ui-monospace, 'Cascadia Mono', Menlo, Consolas, monospace; font-size: 12.5px;
    background: var(--cl-sink); border: 1px solid var(--cl-border); border-radius: 10px; padding: 8px 10px; margin: 0 0 10px;
    overflow-wrap: anywhere; color: var(--cl-text); user-select: text; }
  .fromto { display: grid; grid-template-columns: auto 1fr; gap: 0 10px; align-items: start; }
  .fromto .lbl { color: var(--cl-faint); font-size: 12px; font-weight: 800; text-transform: uppercase; letter-spacing: .06em; padding-top: 9px; }
  .row { display: flex; gap: 10px; flex-wrap: wrap; margin-top: 16px; }
  .row.minor { margin-top: 8px; justify-content: space-between; }
  .btn { font: inherit; font-weight: 800; font-size: 14px; border-radius: 11px; padding: 9px 16px; cursor: pointer; border: 1px solid transparent; }
  .btn:disabled { opacity: .5; cursor: default; }
  .btn:focus-visible { outline: 2px solid var(--cl-lume); outline-offset: 2px; }
  .primary { background: var(--cl-lume); color: var(--cl-abyss); }
  .ghost { background: transparent; color: var(--cl-text); border-color: var(--cl-border); }
  .warn { background: var(--cl-glow); color: var(--cl-abyss); }
  .link { background: none; border: none; padding: 6px 2px; color: var(--cl-muted); font-weight: 700; text-decoration: underline; text-underline-offset: 3px; }
  .bar { height: 8px; border-radius: 99px; background: var(--cl-sink); border: 1px solid var(--cl-border); overflow: hidden; margin-top: 8px; }
  .fill { height: 100%; width: 0; background: var(--cl-lume); transition: width .25s ease-out; }
  .bar.busy .fill { width: 30% !important; animation: slide 1.2s ease-in-out infinite alternate; }
  @keyframes slide { from { transform: translateX(-10%); } to { transform: translateX(240%); } }
  @media (prefers-reduced-motion: reduce) { .fill { transition: none; } .bar.busy .fill { animation: none; } }
`;

export function scriptHash(): string {
    return nodeCrypto.createHash('sha256').update(SCRIPT, 'utf8').digest('base64');
}

export function storageShellHtml(): string {
    // `<` escaped so the JSON can never close the script element it sits in.
    const strings = JSON.stringify(pageStrings()).replace(/</g, '\\u003c');
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${scriptHash()}'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Cipherline</title>
<style>${CSS}</style>
</head>
<body>
<div id="root" aria-live="polite"></div>
<script type="application/json" id="strings">${strings}</script>
<script>${SCRIPT}</script>
</body>
</html>`;
}

/** What the page gets: the view plus the texts derived from it. */
export function viewForPage(v: ShellView): ShellView & { reasonText?: string; stageText?: string } {
    if (v.mode === 'missing') return { ...v, reasonText: missingReasonText(v.reason) };
    return { ...v, stageText: stageText(v.stage, v.done, v.total) };
}
