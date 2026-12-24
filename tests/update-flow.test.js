// Η λογική των ενημερώσεων χωρίς Electron: ψεύτικος updater, ψεύτικο παράθυρο, ψεύτικη εφαρμογή.
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { createUpdateFlow } = require('../update-flow');

const tick = () => new Promise((r) => setImmediate(r));
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
const INSTALLER = 'C:\\pending\\Agrologio-Setup-0.14.0.exe';

function setup({ saveFails = false, sendFails = false } = {}) {
  const calls = [], windows = [], logged = [], clock = { ms: 1000000 };
  const updater = new EventEmitter();
  updater.quitAndInstall = (silent, run) => calls.push(`quitAndInstall ${silent} ${run}`);
  const ui = {
    state: null,
    notify(s) { this.state = s; },
    hideApp: () => calls.push('hideApp'),
    showApp: () => calls.push('showApp'),
    beforeInstall: () => { if (saveFails) throw new Error('ENOSPC'); calls.push('beforeInstall'); },
    quit: () => calls.push('quit'),
  };
  const openWindow = (status) => {
    const shown = deferred(), closed = deferred();
    const w = {
      first: status, sent: [], shown: shown.promise, closed: closed.promise,
      show: async (ok = true) => { shown.resolve(ok); await tick(); },
      close: async (how) => { closed.resolve(how); await tick(); },
      send(s) { if (sendFails && s.installer) throw new Error('EPERM'); w.sent.push(s); calls.push(`send ${s.phase}`); },
    };
    windows.push(w); calls.push(`open ${status.phase}`);
    return w;
  };
  const flow = createUpdateFlow({ updater, openWindow, ui, log: (...a) => logged.push(a.join(' ')), now: () => clock.ms });
  const available = (version = '0.14.0') => updater.emit('update-available', { version });
  const progress = (percent) => updater.emit('download-progress', { percent });
  const downloaded = (version = '0.14.0') => updater.emit('update-downloaded', { version, downloadedFile: INSTALLER });
  const fail = () => updater.emit('error', new Error('net::ERR_CONNECTION_RESET'));
  return { flow, updater, ui, calls, windows, logged, clock, available, progress, downloaded, fail };
}
const count = (calls, name) => calls.filter((c) => c.startsWith(name)).length;
const noInstall = (t) => { assert.strictEqual(count(t.calls, 'send install'), 0); assert.strictEqual(count(t.calls, 'quitAndInstall'), 0); };

test('progress and ready are reported', () => {
  const t = setup();
  t.available(); t.progress(57.8);
  assert.deepStrictEqual(t.flow.state(), { status: 'downloading', version: '0.14.0', percent: 57, collapsed: false });
  assert.deepStrictEqual(t.ui.state, t.flow.state());
  t.downloaded();
  assert.deepStrictEqual(t.flow.state(), { status: 'ready', version: '0.14.0', percent: 100, collapsed: false });
  assert.deepStrictEqual(t.ui.state, t.flow.state());
});

test('later collapses until show, also after download ends', () => {
  const t = setup();
  t.available(); t.flow.later();
  assert.strictEqual(t.ui.state.collapsed, true);
  t.downloaded();
  assert.strictEqual(t.ui.state.collapsed, true);
  t.flow.show();
  assert.strictEqual(t.ui.state.collapsed, false);
});

test('close with nothing pending is not held', () => {
  const t = setup();
  assert.strictEqual(t.flow.holdClose(), false);
  assert.deepStrictEqual(t.calls, []);
});

test('close while ready installs without relaunch', async () => {
  const t = setup();
  t.available(); t.downloaded();
  assert.strictEqual(t.flow.holdClose(), true);
  assert.strictEqual(t.windows[0].first.phase, 'install');
  assert.strictEqual(t.windows[0].first.installer, undefined);
  await t.windows[0].show();
  assert.deepStrictEqual(t.calls, ['hideApp', 'open install', 'beforeInstall', 'send install', 'quit']);
  assert.deepStrictEqual(t.windows[0].sent[0], { phase: 'install', version: '0.14.0', percent: 100, relaunch: false, installer: INSTALLER, args: ['--updated', '/S'] });
});

test('close while downloading waits, forwards progress, then installs', async () => {
  const t = setup();
  t.available(); t.progress(10);
  assert.strictEqual(t.flow.holdClose(), true);
  assert.deepStrictEqual(t.windows[0].first, { phase: 'download', version: '0.14.0', percent: 10, relaunch: false });
  await t.windows[0].show();
  t.progress(63.4);
  assert.deepStrictEqual(t.windows[0].sent.at(-1), { phase: 'download', version: '0.14.0', percent: 63, relaunch: false });
  assert.strictEqual(count(t.calls, 'quit'), 0);
  t.downloaded();
  assert.deepStrictEqual(t.calls.slice(-3), ['beforeInstall', 'send install', 'quit']);
});

test('a download that ends before the window appears is installed once it appears', async () => {
  const t = setup();
  t.available(); t.flow.holdClose(); t.downloaded();
  noInstall(t);
  await t.windows[0].show();
  assert.deepStrictEqual(t.calls.slice(-3), ['beforeInstall', 'send install', 'quit']);
});

test('install now relaunches', async () => {
  const t = setup();
  t.available(); t.downloaded(); t.flow.installNow();
  assert.strictEqual(t.windows[0].first.relaunch, true);
  await t.windows[0].show();
  assert.deepStrictEqual(t.windows[0].sent[0].args, ['--updated', '/S', '--force-run']);
});

test('cancel button quits without installing', async () => {
  const t = setup();
  t.available(); t.flow.holdClose(); await t.windows[0].show();
  await t.windows[0].close('cancel');
  assert.strictEqual(count(t.calls, 'quit'), 1);
  assert.strictEqual(t.flow.holdClose(), false);
  t.downloaded();
  noInstall(t);
});

test('a window that disappears during the download does not leave a hidden app', async () => {
  const t = setup();
  t.available(); t.flow.holdClose(); await t.windows[0].show();
  await t.windows[0].close('exit');
  assert.strictEqual(count(t.calls, 'quit'), 1);
  t.downloaded();
  noInstall(t);
});

test('window cannot open: ready installs silently', async () => {
  const t = setup();
  t.available(); t.downloaded(); t.flow.holdClose();
  await t.windows[0].show(false);
  assert.deepStrictEqual(t.calls.slice(-3), ['beforeInstall', 'quitAndInstall true false', 'quit']);
  assert.strictEqual(t.flow.holdClose(), false);
  assert.strictEqual(t.flow.reopen(), false);
});

// Το πραγματικό quitAndInstall κλείνει την εφαρμογή μόνο αν ξεκίνησε ο εγκαταστάτης.
const brokenInstaller = (t) => { t.updater.quitAndInstall = () => t.updater.emit('error', new Error("No update filepath provided, can't quit and install")); };

test('a silent installer that does not start still closes the hidden app', async () => {
  const t = setup();
  brokenInstaller(t);
  t.available(); t.downloaded(); t.flow.holdClose();
  await t.windows[0].show(false);
  assert.strictEqual(t.calls.at(-1), 'quit');
  assert.strictEqual(t.flow.holdClose(), false);
});

test('a silent installer that does not start after install now brings the app back', async () => {
  const t = setup();
  brokenInstaller(t);
  t.available(); t.downloaded(); t.flow.installNow();
  await t.windows[0].show(false);
  assert.strictEqual(t.calls.at(-1), 'showApp');
  assert.strictEqual(count(t.calls, 'quit'), 0);
  // Ο ακροατής που βάλαμε για τη στιγμή της εγκατάστασης δεν μένει πίσω.
  assert.strictEqual(t.updater.listenerCount('error'), 1);
});

test('cancel after install now brings the app back', async () => {
  const t = setup();
  t.available(); t.flow.installNow(); await t.windows[0].show();
  await t.windows[0].close('cancel');
  assert.strictEqual(t.calls.at(-1), 'showApp');
  assert.strictEqual(count(t.calls, 'quit'), 0);
  // Το παράθυρο έφυγε: δεν του γράφουμε άλλα.
  assert.strictEqual(count(t.calls, 'send cancelled'), 0);
  t.downloaded();
  noInstall(t);
  assert.strictEqual(t.flow.holdClose(), true);
});

test('a window lost after install now brings the app back', async () => {
  const t = setup();
  t.available(); t.flow.installNow(); await t.windows[0].show();
  await t.windows[0].close('exit');
  assert.strictEqual(t.calls.at(-1), 'showApp');
  assert.strictEqual(count(t.calls, 'quit'), 0);
});

test('window cannot open: closing during the download just quits', async () => {
  const t = setup();
  t.available(); t.flow.holdClose();
  await t.windows[0].show(false);
  assert.strictEqual(t.calls.at(-1), 'quit');
  assert.strictEqual(t.flow.holdClose(), false);
  noInstall(t);
});

test('window cannot open: install now during the download brings the app back', async () => {
  const t = setup();
  t.available(); t.flow.installNow();
  await t.windows[0].show(false);
  assert.strictEqual(t.calls.at(-1), 'showApp');
  assert.strictEqual(count(t.calls, 'quit'), 0);
  t.downloaded(); t.flow.installNow();
  await t.windows[1].show(false);
  assert.deepStrictEqual(t.calls.slice(-2), ['quitAndInstall true true', 'quit']);
});

test('download error while closing', async () => {
  const t = setup();
  t.available(); t.flow.holdClose(); await t.windows[0].show();
  t.fail();
  assert.deepStrictEqual(t.windows[0].sent.at(-1), { phase: 'failed', version: '0.14.0', percent: 0, relaunch: false });
  assert.strictEqual(t.calls.at(-1), 'quit');
  assert.strictEqual(count(t.calls, 'beforeInstall'), 0);
  assert.strictEqual(t.flow.holdClose(), false);
  noInstall(t);
});

test('a download that fails before the window appears is still reported there', async () => {
  const t = setup();
  t.available(); t.flow.holdClose(); t.fail();
  assert.strictEqual(count(t.calls, 'quit'), 0);
  await t.windows[0].show();
  assert.strictEqual(t.windows[0].sent.at(-1).phase, 'failed');
  assert.strictEqual(t.calls.at(-1), 'quit');
  noInstall(t);
});

test('download error after install now brings the app back', async () => {
  const t = setup();
  t.available(); t.flow.installNow(); await t.windows[0].show();
  t.fail();
  assert.deepStrictEqual(t.calls.slice(-2), ['send cancelled', 'showApp']);
  assert.strictEqual(t.ui.state.status, 'failed');
  assert.strictEqual(count(t.calls, 'quit'), 0);
  noInstall(t);
});

test('a failed download is tried again by the next check', () => {
  const t = setup();
  t.available(); t.fail();
  assert.strictEqual(t.flow.holdClose(), false);
  t.available();
  assert.strictEqual(t.flow.state().status, 'downloading');
});

test('reopen during download brings the app back', async () => {
  const t = setup();
  t.available(); t.flow.holdClose(); await t.windows[0].show();
  assert.strictEqual(t.flow.reopen(), true);
  assert.deepStrictEqual(t.calls.slice(-2), ['send cancelled', 'showApp']);
  await t.windows[0].close('exit');
  t.downloaded();
  assert.strictEqual(t.flow.state().status, 'ready');
  noInstall(t);
  assert.strictEqual(count(t.calls, 'quit'), 0);
});

test('reopen before the window appears cancels that close for good', async () => {
  const t = setup();
  t.available(); t.downloaded(); t.flow.holdClose();
  assert.strictEqual(t.flow.reopen(), true);
  await t.windows[0].show();
  noInstall(t);
  assert.strictEqual(t.flow.holdClose(), true);
});

test('reopen after the handover asks the window to open the app again', async () => {
  const t = setup();
  t.available(); t.downloaded(); t.flow.holdClose(); await t.windows[0].show();
  assert.strictEqual(t.flow.reopen(), true);
  assert.deepStrictEqual(t.windows[0].sent.at(-1), { phase: 'install', version: '0.14.0', percent: 100, relaunch: true, installer: INSTALLER, args: ['--updated', '/S', '--force-run'] });
  assert.strictEqual(count(t.calls, 'showApp'), 0);
  assert.strictEqual(count(t.calls, 'beforeInstall'), 1);
});

test('reopen while the app quits after a failed download changes nothing', async () => {
  const t = setup();
  t.available(); t.flow.holdClose(); await t.windows[0].show(); t.fail();
  const sent = t.windows[0].sent.length;
  assert.strictEqual(t.flow.reopen(), false);
  assert.strictEqual(t.windows[0].sent.length, sent);
});

test('a shutdown question stops installs at once', () => {
  const t = setup();
  t.available(); t.downloaded(); t.flow.systemShutdown(false);
  assert.strictEqual(t.flow.holdClose(), false);
  assert.deepStrictEqual(t.calls, []);
});

// Τα Windows δεν λένε ποτέ «ακυρώθηκε»: η ερώτηση απλώς παλιώνει.
test('a shutdown question that was cancelled stops counting after 30 seconds', () => {
  const t = setup();
  t.available(); t.downloaded(); t.flow.systemShutdown(false);
  t.clock.ms += 29000;
  assert.strictEqual(t.flow.holdClose(), false);
  t.clock.ms += 1001;
  assert.strictEqual(t.flow.holdClose(), true);
});

test('install now works at once after a cancelled shutdown', () => {
  const t = setup();
  t.available(); t.downloaded(); t.flow.systemShutdown(false);
  t.flow.installNow();
  assert.deepStrictEqual(t.calls, ['hideApp', 'open install']);
});

test('session end is final', () => {
  const t = setup();
  t.available(); t.downloaded(); t.flow.systemShutdown(true);
  t.clock.ms += 3600000;
  assert.strictEqual(t.flow.holdClose(), false);
  t.flow.installNow();
  assert.deepStrictEqual(t.calls, []);
});

test('a shutdown question while install now waits brings the app back', async () => {
  const t = setup();
  t.available(); t.flow.installNow(); await t.windows[0].show();
  t.flow.systemShutdown(false);
  assert.deepStrictEqual(t.calls.slice(-2), ['send cancelled', 'showApp']);
  assert.strictEqual(count(t.calls, 'quit'), 0);
  t.downloaded();
  noInstall(t);
});

test('shutdown while the window waits for the download closes without installing', async () => {
  const t = setup();
  t.available(); t.flow.holdClose(); await t.windows[0].show();
  t.flow.systemShutdown(false);
  assert.deepStrictEqual(t.calls.slice(-2), ['send cancelled', 'quit']);
  t.downloaded();
  noInstall(t);
});

test('a second close while handing over is let through', async () => {
  const t = setup();
  t.available(); t.downloaded(); t.flow.holdClose();
  assert.strictEqual(t.flow.holdClose(), false);
  await t.windows[0].show();
  assert.strictEqual(t.flow.holdClose(), false);
  assert.strictEqual(t.windows.length, 1);
});

test('if saving the data fails nothing is installed and the app can still be closed', async () => {
  const t = setup({ saveFails: true });
  t.available(); t.downloaded(); t.flow.holdClose(); await t.windows[0].show();
  assert.deepStrictEqual(t.calls.slice(-2), ['send cancelled', 'showApp']);
  noInstall(t);
  assert.strictEqual(t.flow.holdClose(), false);
  assert.match(t.logged.join('\n'), /ENOSPC/);
});

test('a window that cannot be told to install falls back to the silent installer', async () => {
  const t = setup({ sendFails: true });
  t.available(); t.downloaded(); t.flow.holdClose(); await t.windows[0].show();
  assert.deepStrictEqual(t.calls.slice(-2), ['quitAndInstall true false', 'quit']);
  assert.strictEqual(count(t.calls, 'send cancelled'), 1);
});

test('check errors with nothing downloading are ignored', () => {
  const t = setup();
  t.fail();
  assert.strictEqual(t.flow.state().status, 'none');
  t.available(); t.downloaded(); t.fail();
  assert.strictEqual(t.flow.state().status, 'ready');
});

test('finding the same version again keeps the downloaded update', () => {
  const t = setup();
  t.available(); t.downloaded(); t.available();
  assert.strictEqual(t.flow.state().status, 'ready');
  t.available('0.15.0');
  assert.deepStrictEqual(t.flow.state(), { status: 'downloading', version: '0.15.0', percent: 0, collapsed: false });
});

test('the installer hash from latest.yml goes to the window, to be checked before it runs', async () => {
  const t = setup();
  t.available();
  t.updater.emit('update-downloaded', { version: '0.14.0', downloadedFile: INSTALLER, files: [{ url: 'Agrologio-Setup-0.14.0.exe', sha512: 'abc==' }] });
  t.flow.holdClose();
  await t.windows[0].show();
  assert.strictEqual(t.windows[0].sent[0].sha512, 'abc==');
});
