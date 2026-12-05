// Η εκκίνηση του παραθύρου ενημέρωσης, με ψεύτικο spawn: τρέχει σε κάθε σύστημα.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { openUpdateWindow } = require('../update-helper');

const SOURCE = "# Γίνεται ενημέρωση\r\nWrite-Host 'ok'\r\n";
const STATUS = { phase: 'download', version: '0.14.0', percent: 5, relaunch: false };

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
  const w = openUpdateWindow(STATUS, { appName: 'Αγρολόγιο', dir, pid: 4321, scriptSource: SOURCE, spawn: f.spawn, platform: 'win32', timeoutMs: 5000, ...extra });
  return { w, dir, ...f, run: f.spawned[0] };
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
