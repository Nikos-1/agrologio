// Η εκκίνηση του παραθύρου ενημέρωσης, με ψεύτικο spawn: τρέχει σε κάθε σύστημα.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { openUpdateWindow, openedDuringInstall, reopenArgs } = require('../update-helper');

const SOURCE = "# Γίνεται ενημέρωση\r\nWrite-Host 'ok'\r\n";
const STATUS = { phase: 'download', version: '0.14.0', percent: 5, relaunch: false };
const APP = 'C:\\Users\\Νίκος\\AppData\\Local\\Programs\\Agrologio\\Agrologio.exe';

function fakeSpawn() {
  const spawned = [];
  const spawn = (file, args, options) => {
    const child = Object.assign(new EventEmitter(), { unrefd: false, killed: false, unref() { child.unrefd = true; }, kill() { child.killed = true; } });
    const arg = (name) => args[args.indexOf(name) + 1];
    spawned.push({ file, args, options, child, arg });
    return child;
  };
  return { spawn, spawned };
}
function open(extra = {}) {
  const dir = extra.dir || fs.mkdtempSync(path.join(os.tmpdir(), "Νίκος O'Brien "));
  const f = fakeSpawn();
  const logged = [];
  const w = openUpdateWindow(STATUS, { appName: 'Αγρολόγιο', appPath: APP, dir, pid: 4321, scriptSource: SOURCE, spawn: f.spawn, platform: 'win32', timeoutMs: 5000, log: (...a) => logged.push(a.join(' ')), ...extra });
  return { w, dir, logged, ...f, run: f.spawned[0] };
}
const finish = async (t) => { fs.writeFileSync(t.run.arg('-ShownFile'), ''); await t.w.shown; t.run.child.emit('exit', 0); };
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

test('writes the script with a BOM and the status atomically', async () => {
  const t = open();
  const script = fs.readFileSync(t.run.arg('-File'));
  assert.deepStrictEqual([...script.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.strictEqual(script.subarray(3).toString('utf8'), SOURCE);
  assert.deepStrictEqual(readJson(t.run.arg('-StatusFile')), STATUS);
  t.w.send({ ...STATUS, percent: 50 });
  assert.strictEqual(readJson(t.run.arg('-StatusFile')).percent, 50);
  assert.deepStrictEqual(fs.readdirSync(t.dir).filter((f) => f.endsWith('.tmp')), []);
  await finish(t);
});

test('spawns hidden powershell that starts the window, with the paths as separate arguments', async () => {
  const t = open();
  assert.match(t.run.file, /System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/);
  assert.deepStrictEqual(t.run.args.slice(0, 4), ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File']);
  assert.ok(t.run.args.includes('-Launch'));
  assert.strictEqual(t.run.arg('-AppName'), 'Αγρολόγιο');
  assert.strictEqual(t.run.arg('-AppPid'), '4321');
  assert.strictEqual(t.run.arg('-AppPath'), APP);
  for (const name of ['-File', '-StatusFile', '-ShownFile', '-LogFile']) assert.strictEqual(path.dirname(t.run.arg(name)), t.dir);
  assert.strictEqual(path.basename(t.run.arg('-LogFile')), 'update-window.log');
  // Όχι «detached»: το Windows PowerShell χωρίς κονσόλα κλείνει αμέσως.
  assert.deepStrictEqual(t.run.options, { stdio: 'ignore', windowsHide: true });
  assert.strictEqual(t.run.child.unrefd, true);
  await finish(t);
});

test('shown resolves true when the marker appears', async () => {
  const t = open();
  fs.writeFileSync(t.run.arg('-ShownFile'), '');
  assert.strictEqual(await t.w.shown, true);
  t.run.child.emit('exit', 0);
});

test('shown resolves false after the timeout, kills the child and tells a late window to leave', async () => {
  const t = open({ timeoutMs: 200 });
  assert.strictEqual(await t.w.shown, false);
  assert.strictEqual(t.run.child.killed, true);
  assert.strictEqual(readJson(t.run.arg('-StatusFile')).phase, 'cancelled');
  t.w.send({ ...STATUS, phase: 'install' });
  assert.strictEqual(readJson(t.run.arg('-StatusFile')).phase, 'cancelled');
});

test('shown is false when powershell cannot start or ends early', async () => {
  const a = open();
  a.run.child.emit('error', new Error('ENOENT'));
  assert.strictEqual(await a.w.shown, false);
  assert.strictEqual(await a.w.closed, 'exit');
  const b = open();
  b.run.child.emit('exit', 1);
  assert.strictEqual(await b.w.shown, false);
});

test('shown is false off Windows and nothing is started', async () => {
  const t = open({ platform: 'linux' });
  assert.strictEqual(await t.w.shown, false);
  assert.strictEqual(await t.w.closed, 'exit');
  assert.strictEqual(t.spawned.length, 0);
});

test('a folder that cannot be written means no window, not a crash', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'upd-')), 'a file');
  fs.writeFileSync(file, '');
  const t = open({ dir: path.join(file, 'sub') });
  assert.strictEqual(await t.w.shown, false);
  assert.strictEqual(t.spawned.length, 0);
});

test('exit code 10 means cancel', async () => {
  for (const [code, how] of [[10, 'cancel'], [0, 'exit'], [2, 'exit']]) {
    const t = open();
    fs.writeFileSync(t.run.arg('-ShownFile'), '');
    await t.w.shown;
    t.run.child.emit('exit', code);
    assert.strictEqual(await t.w.closed, how, 'exit ' + code);
  }
});

test('each window has its own status file', async () => {
  const a = open(), b = open({ dir: a.dir });
  assert.notStrictEqual(a.run.arg('-StatusFile'), b.run.arg('-StatusFile'));
  assert.notStrictEqual(a.run.arg('-ShownFile'), b.run.arg('-ShownFile'));
  await finish(a); await finish(b);
});

test('the window is waited for 30 seconds, for slow computers', async (c) => {
  c.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const t = open({ timeoutMs: undefined });
  let result = 'waiting';
  t.w.shown.then((ok) => { result = ok; });
  c.mock.timers.tick(29999);
  await Promise.resolve();
  assert.strictEqual(result, 'waiting');
  c.mock.timers.tick(1);
  assert.strictEqual(await t.w.shown, false);
});

test('how long the window took is written to the log', async () => {
  const a = open();
  await finish(a);
  assert.match(a.logged.join('\n'), /^update window shown after \d+ ms$/);
  const b = open({ timeoutMs: 100 });
  await b.w.shown;
  b.run.child.emit('exit', 1);
  assert.match(b.logged.join('\n'), /^update window not shown after \d+ ms$/);
  const c = open();
  c.run.child.emit('exit', 1);
  await c.w.shown;
  assert.match(c.logged.join('\n'), /^update window ended before it was shown, after \d+ ms$/);
});

const age = (file, ms) => { const when = new Date(Date.now() - ms); fs.utimesSync(file, when, when); };

test('old leftovers are removed, fresh ones stay', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-'));
  const make = (name, ms) => { const f = path.join(dir, name); fs.writeFileSync(f, '{}'); age(f, ms); };
  make('status-1-1.json', 7200000); make('status-1-1.json.tmp', 7200000); make('shown-1-1', 7200000);
  make('status-2-1.json', 60000); make('shown-2-1', 60000); make('keep.txt', 7200000);
  const t = open({ dir });
  const left = fs.readdirSync(dir);
  for (const gone of ['status-1-1.json', 'status-1-1.json.tmp', 'shown-1-1']) assert.ok(!left.includes(gone), gone);
  for (const kept of ['status-2-1.json', 'shown-2-1', 'keep.txt']) assert.ok(left.includes(kept), kept);
  await finish(t);
});

test('the window log never grows past 256 KB: the newest lines stay', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-'));
  const file = path.join(dir, 'update-window.log');
  const lines = Array.from({ length: 12000 }, (_, i) => `2026-12-05T21:00:00 line ${i} ${'x'.repeat(20)}`).join('\r\n') + '\r\n';
  fs.writeFileSync(file, lines);
  assert.ok(fs.statSync(file).size > 256 * 1024);
  const t = open({ dir });
  const after = fs.readFileSync(file, 'utf8');
  assert.ok(after.length <= 128 * 1024);
  assert.match(after, /^2026-12-05T21:00:00 line \d+ /);
  assert.match(after, /line 11999 x+\r\n$/);
  await finish(t);
});

function installing(version, ms = 0) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-'));
  const marker = path.join(dir, 'installing.json');
  if (version !== null) { fs.writeFileSync(marker, version); age(marker, ms); }
  return dir;
}
const asked = (dir) => fs.existsSync(path.join(dir, 'reopen'));

test('opened while another version is being installed: leave a note and step aside', () => {
  const dir = installing('{"version":"0.14.0"}', 2000);
  assert.strictEqual(openedDuringInstall(dir, '0.13.1'), true);
  assert.strictEqual(asked(dir), true);
});

test('the new version opened by the user while it is still being installed steps aside too', () => {
  const dir = installing('{"version":"0.14.0"}', 2000);
  assert.strictEqual(openedDuringInstall(dir, '0.14.0'), true);
  assert.strictEqual(asked(dir), true);
});

test('the new version opened by the installer itself starts', () => {
  const dir = installing('{"version":"0.14.0"}', 2000);
  assert.strictEqual(openedDuringInstall(dir, '0.14.0', { byInstaller: true }), false);
  assert.strictEqual(asked(dir), false);
  // Μια παλιά έκδοση κάνει στην άκρη όποιος κι αν την άνοιξε.
  assert.strictEqual(openedDuringInstall(dir, '0.13.1', { byInstaller: true }), true);
});

test('the program starts normally when no install is running', () => {
  for (const [why, dir] of [
    ['ξεχασμένο σημάδι', installing('{"version":"0.14.0"}', 31000)],
    ['ρολόι που γύρισε πίσω', installing('{"version":"0.14.0"}', -3600000)],
    ['χωρίς σημάδι', installing(null)],
    ['χαλασμένο σημάδι', installing('{"vers')],
    ['σημάδι χωρίς έκδοση', installing('{}')],
  ]) {
    assert.strictEqual(openedDuringInstall(dir, '0.13.1'), false, why);
    assert.strictEqual(asked(dir), false, why);
  }
  assert.strictEqual(openedDuringInstall(path.join(os.tmpdir(), 'δεν υπάρχει'), '0.13.1'), false);
});

test('the switches the program was started with are the ones it is opened again with', () => {
  assert.deepStrictEqual(reopenArgs([APP, '--updated', '--user-data-dir=C:\\Temp\\data dir', '--remote-debugging-port=9333', 'κάτι.xlsx']),
    ['--user-data-dir=C:\\Temp\\data dir', '--remote-debugging-port=9333']);
  assert.deepStrictEqual(reopenArgs([APP]), []);
  assert.deepStrictEqual(reopenArgs([APP, '--updated', '--smoke-test']), []);
});

test('every status tells the window with which switches to open the program again', async () => {
  const appArgs = ['--user-data-dir=C:\\Temp\\data dir'];
  const t = open({ appArgs });
  assert.deepStrictEqual(readJson(t.run.arg('-StatusFile')), { ...STATUS, appArgs });
  t.w.send({ ...STATUS, phase: 'install' });
  assert.deepStrictEqual(readJson(t.run.arg('-StatusFile')), { ...STATUS, phase: 'install', appArgs });
  await finish(t);
});
