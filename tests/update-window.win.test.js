// Το πραγματικό παράθυρο με το πραγματικό Windows PowerShell. Σε άλλα συστήματα παραλείπεται.
// Ο φάκελος έχει επίτηδες ελληνικά, κενό και απόστροφο, όπως ο φάκελος ενός χρήστη.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { openUpdateWindow, openedDuringInstall } = require('../update-helper');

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
function fakeInstaller(dir, code = 0, seconds = 0) {
  const file = path.join(dir, 'fake setup.cmd');
  const wait = seconds ? `ping -n ${seconds + 1} 127.0.0.1 >nul\r\n` : '';
  fs.writeFileSync(file, `@echo off\r\n>>"%~dp0args.txt" echo %*\r\n${wait}exit ${code}\r\n`);
  return file;
}
// Το «πρόγραμμα» που ξανανοίγει το παράθυρο: αφήνει ένα ίχνος ότι ξεκίνησε.
function fakeProgram(dir) {
  const file = path.join(dir, 'fake app.cmd');
  fs.writeFileSync(file, '@echo off\r\n>>"%~dp0started.txt" echo started\r\nexit 0\r\n');
  return file;
}
const started = (dir) => read(path.join(dir, 'started.txt')).includes('started');
const marker = (dir) => path.join(dir, 'installing.json');
const fakeApp = () => spawn(process.execPath, ['-e', 'setTimeout(() => {}, 170000)'], { stdio: 'ignore' });

async function withWindow(status, run, extra = () => ({})) {
  const dir = folder(), app = fakeApp();
  const w = openUpdateWindow(status, { appName: 'Αγρολόγιο', appPath: fakeProgram(dir), dir, pid: app.pid, scriptSource: fs.readFileSync(SCRIPT, 'utf8'), timeoutMs: 60000, ...extra(dir) });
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
const hasButton = (name) => ps(`Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$A = [System.Windows.Automation.AutomationElement]
$window = $A::FromHandle((${FIND} | Select-Object -First 1).MainWindowHandle)
$match = New-Object System.Windows.Automation.PropertyCondition($A::NameProperty, '${name}')
@($window.FindAll([System.Windows.Automation.TreeScope]::Descendants, $match)).Count`) === '1';
function psFile(dir, name, script) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, '﻿' + script);
  const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file], { encoding: 'utf8', timeout: 60000 });
  assert.strictEqual(r.status, 0, r.stderr);
  return r.stdout.trim();
}
const USER32 = `$u = Add-Type -Namespace Test -Name User32 -PassThru -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, int msg, IntPtr w, IntPtr l);
'@`;
// Κλικ σε κουμπί όπως από τον χρήστη: το παράθυρο ενεργοποιείται και το κουμπί πατιέται (BM_CLICK).
const clickButton = (dir, name) => psFile(dir, 'click.ps1', `$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
${USER32}
$A = [System.Windows.Automation.AutomationElement]
$handle = (${FIND} | Select-Object -First 1).MainWindowHandle
$match = New-Object System.Windows.Automation.PropertyCondition($A::NameProperty, '${name}')
$button = $A::FromHandle($handle).FindFirst([System.Windows.Automation.TreeScope]::Descendants, $match)
[void]$u::SetForegroundWindow($handle)
[void]$u::SendMessage([IntPtr]$button.Current.NativeWindowHandle, 0xF5, [IntPtr]::Zero, [IntPtr]::Zero)
'clicked'`);
// WM_QUERYENDSESSION στο παράθυρο, όπως όταν τα Windows ρωτούν πριν τερματίσουν. «1»: μπορείτε, «0»: περιμένετε.
const askToEndSession = (dir) => psFile(dir, 'ask.ps1', `${USER32}
${FIND} | ForEach-Object { $u::SendMessage($_.MainWindowHandle, 0x11, [IntPtr]::Zero, [IntPtr]::Zero).ToInt64() }`);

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
    // Ο έλεγχος τερματισμού έτρεξε χωρίς σφάλμα, το σημάδι έφυγε και κανείς δεν άνοιξε το πρόγραμμα.
    assert.match(logOf(dir), /shutdown blocked True\r?$/m);
    assert.doesNotMatch(logOf(dir), /shutdown check failed|shutdown waits|shutdown, not installing/);
    assert.strictEqual(fs.existsSync(marker(dir)), false);
    await sleep(2000);
    assert.strictEqual(started(dir), false);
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

test('after install now the download button says «Ακύρωση» and means cancel', opts, () =>
  withWindow({ ...BASE, phase: 'download', percent: 40, relaunch: true }, async ({ w }) => {
    await onScreen();
    assert.strictEqual(hasButton('Ακύρωση'), true);
    assert.strictEqual(hasButton('Κλείσιμο χωρίς ενημέρωση'), false);
    pressClose();
    assert.strictEqual(await within(w.closed, 30000), 'cancel');
  }));

test('clicking «Ακύρωση» closes the window and means cancel', opts, () =>
  withWindow({ ...BASE, phase: 'download', percent: 40, relaunch: true }, async ({ w, dir }) => {
    await onScreen();
    assert.strictEqual(clickButton(dir, 'Ακύρωση'), 'clicked');
    assert.strictEqual(await within(w.closed, 30000), 'cancel', logOf(dir));
  }));

test('clicking «Κλείσιμο» closes the window of a failed download', opts, () =>
  withWindow({ ...BASE, phase: 'failed' }, async ({ w, dir }) => {
    await onScreen();
    assert.strictEqual(clickButton(dir, 'Κλείσιμο'), 'clicked');
    assert.strictEqual(await within(w.closed, 30000), 'exit', logOf(dir));
  }));

test('the window prepares the shutdown check as soon as it shows', opts, () =>
  withWindow({ ...BASE, phase: 'download', percent: 10 }, async ({ dir }) => {
    await until(() => /shutdown order True\r?$/m.test(logOf(dir)), 30000, 'έλεγχος τερματισμού: ' + logOf(dir));
  }));

test('a shutdown asked while the installer runs waits until it ends', opts, () =>
  withWindow({ ...BASE, phase: 'install' }, async ({ w, dir, app }) => {
    w.send({ ...BASE, phase: 'install', installer: fakeInstaller(dir, 0, 15), args: ['--updated', '/S'] });
    app.kill();
    await until(() => read(argsFile(dir)).includes('/S'), 60000, 'installer: ' + logOf(dir));
    assert.strictEqual(askToEndSession(dir), '0', 'τα Windows δεν πήραν «περίμενε»: ' + logOf(dir));
    assert.match(logOf(dir), /shutdown waits for the installer\r?$/m);
    assert.strictEqual(await within(w.closed, 60000), 'exit');
    assert.match(logOf(dir), /^\S+ installed\r?$/m);
  }));

test('an install that fails after a held shutdown lets Windows go and opens nothing', opts, () =>
  withWindow({ ...BASE, phase: 'install', relaunch: true }, async ({ w, dir, app }) => {
    w.send({ ...BASE, relaunch: true, phase: 'install', installer: fakeInstaller(dir, 1, 15), args: ['--updated', '/S', '--force-run'] });
    app.kill();
    await until(() => read(argsFile(dir)).includes('/S'), 60000, 'installer: ' + logOf(dir));
    assert.strictEqual(askToEndSession(dir), '0', logOf(dir));
    assert.strictEqual(await within(w.closed, 60000), 'exit', 'το παράθυρο κρατά ακόμα τον τερματισμό');
    assert.match(logOf(dir), /install failed 1\r?$/m);
    assert.strictEqual(started(dir), false);
  }));

test('a failed installer after install now opens the program again', opts, () =>
  withWindow({ ...BASE, phase: 'install', relaunch: true }, async ({ w, dir, app }) => {
    w.send({ ...BASE, relaunch: true, phase: 'install', installer: fakeInstaller(dir, 1), args: ['--updated', '/S', '--force-run'] });
    app.kill();
    await until(() => started(dir), 60000, 'να ξανανοίξει: ' + logOf(dir));
    assert.match(logOf(dir), /install failed 1\r?$/m);
    assert.strictEqual(fs.existsSync(marker(dir)), false);
    assert.strictEqual(await within(w.closed, 3000), 'still open');
  }));

// Εδώ το «πρόγραμμα» είναι το node.exe με ένα script που γράφει ακριβώς όσα πήρε: διαβάζει τη γραμμή
// εντολής όπως κάθε πραγματικό πρόγραμμα, κάτι που ένα .cmd δεν κάνει σωστά με εισαγωγικά.
const SWITCHES = ['--user-data-dir=C:\\Temp\\data dir\\', '--remote-debugging-port=9333', '--note=a "b" c'];
const gotArgs = (dir) => read(path.join(dir, 'got.json'));
function recordingProgram(dir) {
  const script = path.join(dir, 'fake app.js');
  fs.writeFileSync(script, "require('node:fs').writeFileSync(require('node:path').join(__dirname, 'got.json'), JSON.stringify(process.argv.slice(2)));\n");
  return { appPath: process.execPath, appArgs: [script, ...SWITCHES] };
}
test('the program is opened again with the switches it was started with', opts, () =>
  withWindow({ ...BASE, phase: 'install', relaunch: true }, async ({ w, dir, app }) => {
    w.send({ ...BASE, relaunch: true, phase: 'install', installer: fakeInstaller(dir, 1), args: ['--updated', '/S', '--force-run'] });
    app.kill();
    await until(() => gotArgs(dir).endsWith(']'), 60000, 'να ξανανοίξει με τους διακόπτες: ' + logOf(dir));
    assert.deepStrictEqual(JSON.parse(gotArgs(dir)), SWITCHES);
  }, recordingProgram));

test('a failed installer after a plain close does not open the program', opts, () =>
  withWindow({ ...BASE, phase: 'install' }, async ({ w, dir, app }) => {
    w.send({ ...BASE, phase: 'install', installer: fakeInstaller(dir, 1), args: ['--updated', '/S'] });
    app.kill();
    await until(() => /install failed 1\r?$/m.test(logOf(dir)), 60000, 'αποτυχία: ' + logOf(dir));
    await sleep(3000);
    assert.strictEqual(started(dir), false);
  }));

for (const code of [0, 1]) {
  test(`a program opened during the install is opened when it ends (installer exit ${code})`, opts, () =>
    withWindow({ ...BASE, phase: 'install' }, async ({ w, dir, app }) => {
      w.send({ ...BASE, phase: 'install', installer: fakeInstaller(dir, code, 8), args: ['--updated', '/S'] });
      app.kill();
      await until(() => read(argsFile(dir)).includes('/S'), 60000, 'installer: ' + logOf(dir));
      assert.strictEqual(openedDuringInstall(dir, BASE.version, { byInstaller: true }), false, 'η έκδοση που ανοίγει ο εγκαταστάτης δεν πρέπει να κλείνει');
      assert.strictEqual(openedDuringInstall(dir, BASE.version), true, 'η νέα έκδοση που ανοίγει ο χρήστης πρέπει να περιμένει');
      assert.strictEqual(openedDuringInstall(dir, '0.13.1'), true, 'δεν υπάρχει σημάδι: ' + logOf(dir));
      assert.strictEqual(started(dir), false, 'άνοιξε πριν τελειώσει ο εγκαταστάτης');
      await until(() => started(dir), 60000, 'να ανοίξει μετά την εγκατάσταση: ' + logOf(dir));
      assert.strictEqual(fs.existsSync(marker(dir)), false);
      assert.strictEqual(fs.existsSync(path.join(dir, 'reopen')), false);
    }));
}

test('no installer starts once Windows asks the window to close', opts, () =>
  withWindow({ ...BASE, phase: 'install' }, async ({ w, dir, app }) => {
    w.send({ ...BASE, phase: 'install', installer: fakeInstaller(dir), args: ['--updated', '/S'] });
    await onScreen();
    assert.strictEqual(askToEndSession(dir), '1');
    app.kill();
    assert.strictEqual(await within(w.closed, 30000), 'exit');
    await sleep(2000);
    assert.strictEqual(fs.existsSync(argsFile(dir)), false, 'ξεκίνησε εγκαταστάτης σε τερματισμό');
    assert.match(logOf(dir), /shutdown, not installing/);
  }));

// Το UAC: το Start-Process περιμένει το «Ναι» και στο μεταξύ το παράθυρο δέχεται μηνύματα (και χτύπους του χρονομέτρου).
// Εδώ το «περιμένει» γίνεται με DoEvents για 8 δευτερόλεπτα πριν από την εκκίνηση. Ο εγκαταστάτης πρέπει να τρέξει μία φορά
// και το παράθυρο να μη σταματήσει με «call depth overflow».
test('a slow UAC prompt does not start the installer again or overflow', opts, async () => {
  const slowUac = fs.readFileSync(SCRIPT, 'utf8').replace('$script:installer = Start-Process',
    '$until = (Get-Date).AddSeconds(8); while ((Get-Date) -lt $until) { [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 20 }\n    $script:installer = Start-Process');
  assert.notStrictEqual(slowUac, fs.readFileSync(SCRIPT, 'utf8'), 'δεν βρέθηκε η εκκίνηση του εγκαταστάτη στο script');
  const dir = folder(), app = fakeApp();
  const w = openUpdateWindow({ ...BASE, phase: 'install' }, { appName: 'Αγρολόγιο', appPath: fakeProgram(dir), dir, pid: app.pid, scriptSource: slowUac, timeoutMs: 60000 });
  try {
    assert.strictEqual(await w.shown, true, 'το παράθυρο δεν άνοιξε: ' + logOf(dir));
    w.send({ ...BASE, phase: 'install', installer: fakeInstaller(dir), args: ['--updated', '/S'] });
    app.kill();
    assert.strictEqual(await within(w.closed, 60000), 'exit', 'το παράθυρο δεν έκλεισε: ' + logOf(dir));
    const runs = read(argsFile(dir)).split(/\r?\n/).filter(l => l.includes('/S'));
    assert.strictEqual(runs.length, 1, 'ο εγκαταστάτης έτρεξε ' + runs.length + ' φορές: ' + logOf(dir));
    assert.match(logOf(dir), /^\S+ installed\r?$/m);
    assert.doesNotMatch(logOf(dir), / error /);
  } finally { app.kill(); }
});
