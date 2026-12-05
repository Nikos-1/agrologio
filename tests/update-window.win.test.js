// Το πραγματικό παράθυρο με το πραγματικό Windows PowerShell. Σε άλλα συστήματα παραλείπεται.
// Ο φάκελος έχει επίτηδες ελληνικά, κενό και απόστροφο, όπως ο φάκελος ενός χρήστη.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { openUpdateWindow } = require('../update-helper');

const opts = { skip: process.platform !== 'win32' && 'μόνο σε Windows', timeout: 180000 };
const SCRIPT = path.join(__dirname, '..', 'update-window.ps1');
const BASE = { version: '0.14.0', percent: 100, relaunch: false };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, ms, what) {
  for (const end = Date.now() + ms; ; await sleep(200)) {
    if (check()) return;
    if (Date.now() > end) assert.fail('δεν έγινε σε χρόνο: ' + what);
  }
}
async function within(promise, ms) {
  let timer;
  try { return await Promise.race([promise, new Promise((r) => { timer = setTimeout(r, ms, 'still open'); })]); }
  finally { clearTimeout(timer); }
}

const folder = () => fs.mkdtempSync(path.join(os.tmpdir(), "Νίκος O'Brien "));
const argsFile = (dir) => path.join(dir, 'args.txt');
const read = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
const logOf = (dir) => read(path.join(dir, 'update-window.log'));
function fakeInstaller(dir, code = 0) {
  const file = path.join(dir, 'fake setup.cmd');
  fs.writeFileSync(file, `@echo off\r\n>>"%~dp0args.txt" echo %*\r\nexit ${code}\r\n`);
  return file;
}
const fakeApp = () => spawn(process.execPath, ['-e', 'setTimeout(() => {}, 170000)'], { stdio: 'ignore' });

async function withWindow(status, run) {
  const dir = folder(), app = fakeApp();
  const w = openUpdateWindow(status, { appName: 'Αγρολόγιο', dir, pid: app.pid, scriptSource: fs.readFileSync(SCRIPT, 'utf8'), timeoutMs: 60000 });
  try {
    assert.strictEqual(await w.shown, true, 'το παράθυρο δεν άνοιξε: ' + logOf(dir));
    await run({ w, dir, app });
  } finally {
    app.kill();
    w.send({ ...status, phase: 'cancelled' });
    await within(w.closed, 20000);
  }
}

const ps = (command) => spawnSync('powershell.exe', ['-NoProfile', '-Command', command], { encoding: 'utf8', timeout: 60000 }).stdout.trim();
// MainWindowTitle υπάρχει μόνο για παράθυρο που φαίνεται πραγματικά στην οθόνη.
const FIND = "Get-Process powershell -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -eq 'Γίνεται ενημέρωση' }";
const onScreen = () => until(() => ps(`@(${FIND}).Count`) === '1', 30000, 'ορατό παράθυρο');
const pressClose = () => ps(`${FIND} | ForEach-Object { [void]$_.CloseMainWindow() }`);

test('waits for the app to exit, then runs the installer with its arguments', opts, () =>
  withWindow({ ...BASE, phase: 'install' }, async ({ w, dir, app }) => {
    w.send({ ...BASE, phase: 'install', installer: fakeInstaller(dir), args: ['--updated', '/S'] });
    await sleep(3000);
    assert.strictEqual(fs.existsSync(argsFile(dir)), false, 'ο installer ξεκίνησε με την εφαρμογή ανοιχτή');
    app.kill();
    await until(() => read(argsFile(dir)).includes('/S'), 60000, 'installer');
    assert.match(read(argsFile(dir)), /--updated \/S/);
    assert.strictEqual(await within(w.closed, 30000), 'exit');
    assert.match(logOf(dir), /^\S+ installed\r?$/m);
  }));

test('keeps going after the process that opened it has exited', opts, async () => {
  const dir = folder(), installer = fakeInstaller(dir);
  const opener = `
    const [helper, dir, installer, script] = process.argv.slice(1);
    const status = { phase: 'install', version: '0.14.0', percent: 100, relaunch: false };
    const w = require(helper).openUpdateWindow(status, { appName: 'Αγρολόγιο', dir, pid: process.pid,
      scriptSource: require('node:fs').readFileSync(script, 'utf8'), timeoutMs: 60000 });
    w.shown.then((ok) => {
      if (!ok) process.exit(3);
      w.send({ ...status, installer, args: ['--updated', '/S', '--force-run'] });
      setTimeout(() => process.exit(0), 1000);
    });`;
  const r = spawnSync(process.execPath, ['-e', opener, path.join(__dirname, '..', 'update-helper.js'), dir, installer, SCRIPT], { stdio: 'ignore', timeout: 90000 });
  assert.strictEqual(r.status, 0, logOf(dir));
  await until(() => read(argsFile(dir)).includes('--force-run'), 60000, 'installer μετά το κλείσιμο: ' + logOf(dir));
  await until(() => /^\S+ installed\r?$/m.test(logOf(dir)), 30000, 'ολοκλήρωση');
});

test('reports a failed installer and stays open', opts, () =>
  withWindow({ ...BASE, phase: 'install' }, async ({ w, dir, app }) => {
    w.send({ ...BASE, phase: 'install', installer: fakeInstaller(dir, 1), args: ['--updated', '/S'] });
    app.kill();
    await until(() => /install failed 1\r?$/m.test(logOf(dir)), 60000, 'αποτυχία: ' + logOf(dir));
    assert.strictEqual(await within(w.closed, 3000), 'still open');
  }));

test('a vanished app during download is reported as failed', opts, () =>
  withWindow({ ...BASE, phase: 'download', percent: 40 }, async ({ w, dir, app }) => {
    app.kill();
    await until(() => /^\S+ failed\r?$/m.test(logOf(dir)), 30000, 'αποτυχία: ' + logOf(dir));
    assert.strictEqual(await within(w.closed, 3000), 'still open');
  }));

test('cancelled closes the window', opts, () =>
  withWindow({ ...BASE, phase: 'download', percent: 40 }, async ({ w }) => {
    w.send({ ...BASE, phase: 'cancelled' });
    assert.strictEqual(await within(w.closed, 30000), 'exit');
  }));

test('the window is on screen, and closing it during the download means cancel', opts, () =>
  withWindow({ ...BASE, phase: 'download', percent: 40 }, async ({ w }) => {
    await onScreen();
    pressClose();
    assert.strictEqual(await within(w.closed, 30000), 'cancel');
  }));

test('the window cannot be closed while installing', opts, () =>
  withWindow({ ...BASE, phase: 'install' }, async ({ w }) => {
    await onScreen();
    pressClose();
    assert.strictEqual(await within(w.closed, 3000), 'still open');
  }));
