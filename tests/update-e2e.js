// Πραγματική ενημέρωση από παλιά σε νέα έκδοση σε Windows, με τους πραγματικούς installers.
//   node tests/update-e2e.js prepare <έκδοση>                    (μόνο στο μηχάνημα του ελέγχου: αλλάζει το package.json)
//   node tests/update-e2e.js run <φάκελος-παλιάς> <φάκελος-νέας> [<φάκελος-δημοσιευμένης>]
//   node tests/update-e2e.js first-run <πακεταρισμένο-πρόγραμμα>   (μόνο η δοκιμή της πρώτης εκκίνησης, και σε Linux)
// Η παλιά εγκαθίσταται, η νέα σερβίρεται από αυτό το script και το πρόγραμμα οδηγείται μέσω DevTools.
// «Δημοσιευμένη» είναι ο installer της τελευταίας έκδοσης που έχουν ήδη οι χρήστες, με τον δικό της κώδικα ενημέρωσης.
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const PORT = 8765, DEBUG = 9333, MARK = 'ΔΟΚΙΜΗ-ΕΝΗΜΕΡΩΣΗΣ';
// Οι διαδρομές του νέου installer (σχέδιο: docs/superpowers/specs/2026-12-08-business-tools-install-design.md).
const BT_PARENT = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Business Tools');
const BT_DIR = path.join(BT_PARENT, 'Agrologio');
const START_MENU = path.join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Business Tools');
// Φάκελος της επιλογής του χρήστη (με κενό στο όνομα, όπως συμβαίνει στην πράξη).
const CUSTOM_PARENT = path.join(process.env.SystemDrive || 'C:', '\\', 'Tools Test');
const CUSTOM_DIR = path.join(CUSTOM_PARENT, 'Agrologio');
let customDir = null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, ms, what) {
  for (const end = Date.now() + ms; ; await sleep(500)) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error('δεν έγινε σε χρόνο: ' + what);
  }
}
const read = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };

function prepare(version) {
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.ok(process.env.CI, 'Το «prepare» αλλάζει το package.json: τρέχει μόνο στο μηχάνημα του ελέγχου.');
  const file = path.join(__dirname, '..', 'package.json');
  const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
  pkg.version = version;
  pkg.build.publish = [{ provider: 'generic', url: `http://127.0.0.1:${PORT}/` }];
  fs.writeFileSync(file, JSON.stringify(pkg, null, 2) + '\n');
}

function installerIn(dir) {
  const name = fs.readdirSync(dir).find((f) => /^Agrologio-Setup-[\d.]+\.exe$/.test(f));
  assert.ok(name, 'δεν υπάρχει installer στον φάκελο ' + dir);
  return { file: path.resolve(dir, name), version: name.match(/Setup-([\d.]+)\.exe$/)[1] };
}

// Σερβίρει τη νέα έκδοση. Με «hold» ο installer κατεβαίνει σταγόνα σταγόνα μέχρι να αφεθεί.
function serve(dir) {
  const server = http.createServer(async (req, res) => {
    const name = path.basename(decodeURIComponent(new URL(req.url, 'http://localhost').pathname));
    const file = path.join(dir, name);
    // Χωρίς blockmap ο updater κατεβάζει ολόκληρο το αρχείο.
    if (server.offline || !name || name.endsWith('.blockmap') || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
    const data = fs.readFileSync(file);
    res.writeHead(200, { 'content-length': data.length, 'content-type': 'application/octet-stream' });
    if (!server.hold || !name.endsWith('.exe')) return res.end(data);
    let sent = Math.floor(data.length * 0.3);
    res.write(data.subarray(0, sent));
    while (server.hold && !res.destroyed && sent < data.length - 65536) { await sleep(1000); res.write(data.subarray(sent, sent + 1024)); sent += 1024; }
    res.end(data.subarray(sent));
  });
  return new Promise((resolve) => server.listen(PORT, '127.0.0.1', () => resolve(server)));
}

const ps = (command) => spawnSync('powershell.exe', ['-NoProfile', '-Command', command], { encoding: 'utf8', timeout: 60000 }).stdout.trim();
const running = () => Number(ps('@(Get-Process Agrologio -ErrorAction SilentlyContinue).Count'));
// Κλείνει ό,τι μπορεί να έμεινε από ένα σενάριο: το πρόγραμμα, εγκαταστάτες και παράθυρα ενημέρωσης.
const killApp = () => ps(`Get-Process Agrologio, 'Agrologio-Setup*' -ErrorAction SilentlyContinue | Stop-Process -Force
Get-CimInstance Win32_Process -Filter 'Name=''powershell.exe''' | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*update-window.ps1*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Seconds 2`);
const installers = () => Number(ps("@(Get-Process 'Agrologio-Setup*' -ErrorAction SilentlyContinue).Count"));
const shownWindows = () => Number(ps('@(Get-Process Agrologio -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 }).Count'));
function psFile(script) {
  const file = path.join(os.tmpdir(), 'update-e2e-press.ps1');
  fs.writeFileSync(file, '﻿' + script);
  return spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file], { encoding: 'utf8', timeout: 60000 }).stdout.trim();
}
// Πατά ένα κουμπί σε παράθυρο ή διάλογο των διεργασιών με αυτό το όνομα, όπως ο χρήστης, και γράφει τι βρήκε.
// true μόνο αν μετά το πάτημα το κουμπί έφυγε από την οθόνη.
function press(processName, label) {
  const out = psFile(`$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$u = Add-Type -Namespace Test -Name Click -PassThru -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, int msg, IntPtr w, IntPtr l);
'@
$A = [System.Windows.Automation.AutomationElement]
$Types = [System.Windows.Automation.ControlType]
function Find-Named {
  $ids = @(Get-Process ${processName} -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
  $match = New-Object System.Windows.Automation.PropertyCondition($A::NameProperty, '${label}')
  foreach ($w in $A::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)) {
    if ($ids -notcontains $w.Current.ProcessId) { continue }
    foreach ($e in $w.FindAll([System.Windows.Automation.TreeScope]::Subtree, $match)) { $e }
  }
}
$found = @(Find-Named)
if (-not $found.Count) { return }
foreach ($e in $found) { "found $($e.Current.ControlType.ProgrammaticName) class=$($e.Current.ClassName) handle=$($e.Current.NativeWindowHandle)" }
$button = @($found | Where-Object { $_.Current.ControlType -eq $Types::Button }) + $found | Select-Object -First 1
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$window = $button
while ($window -and $window.Current.ControlType -ne $Types::Window) { $window = $walker.GetParent($window) }
"window '$($window.Current.Name)' class=$($window.Current.ClassName)"
# Άλλα κουμπιά δέχονται το «Invoke» της προσβασιμότητας, άλλα μόνο κλικ σε ενεργό παράθυρο.
$ways = [ordered]@{
  invoke = { $button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() }
  click = {
    if (-not $button.Current.NativeWindowHandle) { throw 'the button has no window handle' }
    "activated $($u::SetForegroundWindow([IntPtr]$window.Current.NativeWindowHandle))"
    [void]$u::SendMessage([IntPtr]$button.Current.NativeWindowHandle, 0xF5, [IntPtr]::Zero, [IntPtr]::Zero)
  }
}
foreach ($way in $ways.Keys) {
  try { & $ways[$way] } catch { "$way error $($_.Exception.Message)"; continue }
  Start-Sleep -Seconds 3
  if (-not @(Find-Named).Count) { "pressed with $way"; return }
  "$way - the button is still there"
}`);
  if (out) console.log(`  «${label}»: ${out.replace(/\r?\n/g, ' | ')}`);
  return /^pressed with /m.test(out);
}
// Η παλιά εγκατάσταση του χρήστη (έκδοση 0.14.1 και πριν): %LOCALAPPDATA%\Programs\<όνομα>.
function legacyExe() {
  const programs = path.join(process.env.LOCALAPPDATA, 'Programs');
  for (const d of fs.existsSync(programs) ? fs.readdirSync(programs) : []) {
    const exe = path.join(programs, d, 'Agrologio.exe');
    if (fs.existsSync(exe)) return exe;
  }
  return null;
}
function installedExe() {
  for (const dir of [customDir, BT_DIR]) {
    const exe = dir && path.join(dir, 'Agrologio.exe');
    if (exe && fs.existsSync(exe)) return exe;
  }
  return legacyExe();
}
// Οι εγγραφές «Προσθαφαίρεση προγραμμάτων» του Αγρολογίου στις δοθείσες ρίζες του μητρώου.
const UNINSTALL = '\\Microsoft\\Windows\\CurrentVersion\\Uninstall';
const HKCU_UNINSTALL = 'HKCU:\\Software' + UNINSTALL;
const ALL_UNINSTALL = ['HKLM:\\SOFTWARE' + UNINSTALL, 'HKLM:\\SOFTWARE\\WOW6432Node' + UNINSTALL, HKCU_UNINSTALL];
const agrologioKeys = (roots) => `@(${roots.map((r) => `'${r}'`).join(',')} | ForEach-Object { Get-ChildItem -LiteralPath $_ -ErrorAction SilentlyContinue } | Where-Object { (Get-ItemProperty -LiteralPath $_.PSPath -ErrorAction SilentlyContinue).UninstallString -like '*Uninstall Agrologio*' })`;
// Καθαρίζει κάθε εγκατάσταση, παλιά ή νέα, ώστε κάθε σενάριο να ξεκινά από άδειο μηχάνημα.
function uninstallAll() {
  killApp();
  ps(`${agrologioKeys(ALL_UNINSTALL)} | ForEach-Object { $g = $_.PSChildName; Remove-Item -LiteralPath $_.PSPath -Recurse -Force; foreach ($h in 'HKLM:\\SOFTWARE', 'HKLM:\\SOFTWARE\\WOW6432Node', 'HKCU:\\Software') { Remove-Item -LiteralPath "$h\\$g" -Recurse -Force -ErrorAction SilentlyContinue } }`);
  for (const dir of [BT_PARENT, CUSTOM_PARENT, START_MENU]) fs.rmSync(dir, { recursive: true, force: true });
  const legacy = legacyExe();
  if (legacy) fs.rmSync(path.dirname(legacy), { recursive: true, force: true });
  customDir = null;
}
// Αρχεία και μεγέθη ενός φακέλου, για να φανεί αν το πρόγραμμα έγραψε κάτι δίπλα στα αρχεία του.
function tree(dir) {
  const out = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else out.push(`${path.relative(dir, p)}:${fs.statSync(p).size}`); } };
  walk(dir);
  return out.sort();
}
// Ό,τι πρέπει να ισχύει όταν το πρόγραμμα βρίσκεται στη νέα θέση και δεν έχει μείνει τίποτα της παλιάς.
function assertPerMachine() {
  assert.ok(fs.existsSync(path.join(BT_DIR, 'Agrologio.exe')), 'δεν υπάρχει εγκατάσταση στο ' + BT_DIR);
  assert.strictEqual(legacyExe(), null, 'έμεινε η παλιά εγκατάσταση στο ' + legacyExe());
  assert.strictEqual(ps(`${agrologioKeys([HKCU_UNINSTALL])}.Count`), '0', 'έμεινε εγγραφή της παλιάς εγκατάστασης στο μητρώο του χρήστη');
}
function installedVersion() {
  const exe = installedExe();
  if (!exe) return '';
  return ps(`$v = (Get-Item -LiteralPath '${exe.replace(/'/g, "''")}').VersionInfo; "$($v.ProductMajorPart).$($v.ProductMinorPart).$($v.ProductBuildPart)"`);
}

// Σύνδεση DevTools με τη σελίδα του προγράμματος.
async function devtools() {
  const target = await until(async () => {
    try { return (await (await fetch(`http://127.0.0.1:${DEBUG}/json/list`)).json()).find((t) => t.type === 'page' && t.url.startsWith('app://agrologio/index.html')); }
    catch { return null; }
  }, 90000, 'η σελίδα του προγράμματος');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('DevTools: δεν συνδέθηκε')); });
  let last = 0;
  const waiting = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); waiting.get(m.id)?.(m); };
  const run = (expression) => new Promise((resolve, reject) => {
    const id = ++last;
    const limit = setTimeout(() => reject(new Error('DevTools: καμία απάντηση')), 20000);
    waiting.set(id, (m) => {
      clearTimeout(limit); waiting.delete(id);
      if (m.error || m.result.exceptionDetails) reject(new Error('DevTools: ' + JSON.stringify(m.error || m.result.exceptionDetails)));
      else resolve(m.result.result.value);
    });
    ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
  });
  // Ο στόχος δείχνει ήδη τη νέα διεύθυνση όσο το παράθυρο έχει ακόμα το άδειο πρώτο του έγγραφο: περίμενε την ίδια τη σελίδα.
  await until(() => run(`location.protocol === 'app:' && document.readyState === 'complete' && !!window.katastixoNative`).catch(() => false), 60000, 'να φορτώσει η σελίδα');
  return run;
}

let dataDir = '';
const appLog = () => read(path.join(dataDir, 'agrologio.log'));
const windowLog = () => read(path.join(dataDir, 'update-window', 'update-window.log'));

const flags = () => [`--user-data-dir=${dataDir}`, `--remote-debugging-port=${DEBUG}`, '--remote-allow-origins=*', ...(process.platform === 'win32' ? [] : ['--no-sandbox'])];

// Πρώτη εκκίνηση (άδειος φάκελος δεδομένων): το κλείσιμο του παραθύρου κλείνει όντως το πρόγραμμα.
async function firstRun(exe) {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'update-e2e-'));
  const child = spawn(exe, flags(), { stdio: 'ignore' });
  let closed = false;
  child.on('exit', () => { closed = true; });
  try {
    const page = await devtools();
    if (process.platform === 'win32') closeLikeUser(); else await later(page, 'window.close()');
    await until(() => closed, 30000, 'να κλείσει το πρόγραμμα μετά το κλείσιμο του παραθύρου');
  } finally { if (!closed) child.kill('SIGKILL'); }
}

async function install(old, dir = null) {
  uninstallAll();
  customDir = dir;
  fs.rmSync(path.join(process.env.LOCALAPPDATA, 'agrologio-updater'), { recursive: true, force: true });
  // Το «/D=» πρέπει να είναι τελευταίο και χωρίς εισαγωγικά, γι' αυτό οι παράμετροι περνούν όπως είναι.
  const setup = spawnSync(old.file, dir ? ['/S', `/D=${dir}`] : ['/S'], { timeout: 240000, windowsVerbatimArguments: true });
  assert.strictEqual(setup.status, 0, 'ο installer της παλιάς έκδοσης απέτυχε');
  await until(() => installedVersion() === old.version, 120000, 'εγκατάσταση της ' + old.version);
}

// Ανοίγει το εγκατεστημένο πρόγραμμα με τον φάκελο δεδομένων του σεναρίου, όπως ένα διπλό κλικ.
function open() {
  const exe = installedExe();
  if (!exe) return;
  const child = spawn(exe, flags(), { detached: true, stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
}
const writeMark = (page) => page(`window.katastixoNative.set('fields', 'e2e', { name: '${MARK}', crop: 'olive' })`);

// Εγκαθιστά την παλιά έκδοση από την αρχή, την ανοίγει με δικό της φάκελο δεδομένων και γράφει μια εγγραφή.
async function startOld(old, server, hold) {
  await install(old);
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'update-e2e-'));
  server.offline = false;
  server.hold = hold;
  open();
  const page = await devtools();
  await writeMark(page);
  return page;
}
// Η πραγματική δημοσιευμένη έκδοση, με τον δικό της updater στραμμένο στον τοπικό server.
async function startPublished(published, fresh, server) {
  await install(published);
  fs.writeFileSync(path.join(path.dirname(installedExe()), 'resources', 'app-update.yml'),
    `provider: generic\nurl: http://127.0.0.1:${PORT}/\nupdaterCacheDirName: agrologio-updater\n`);
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'update-e2e-'));
  // Στην πρώτη εκκίνηση η 0.13.1 αφήνει ανοιχτό ένα κρυφό παράθυρο: ανοίγει μία φορά χωρίς διαδίκτυο και κλείνει με το ζόρι.
  server.offline = true;
  server.hold = false;
  open();
  await devtools();
  await sleep(5000);
  killApp();
  server.offline = false;
  open();
  const page = await devtools();
  await writeMark(page);
  await until(() => appLog().includes(`New version ${fresh.version} has been downloaded`), 180000, 'λήψη από τη δημοσιευμένη');
  return page;
}
// Πριν από την 0.14.0 το μήνυμα ήταν διάλογος των Windows· από εκεί και πέρα είναι μέσα στη σελίδα.
const asksWithDialog = (published) => published.version.localeCompare('0.14.0', undefined, { numeric: true }) < 0;
// Η γραμμή εντολής του προγράμματος που τρέχει (όχι των βοηθητικών του διεργασιών).
const commandLines = () => ps("(Get-CimInstance Win32_Process -Filter 'Name=''Agrologio.exe''' | Where-Object { $_.CommandLine -notlike '*--type=*' }).CommandLine");
// Η νέα έκδοση ανοίγει τα στοιχεία που έγραψε η προηγούμενη.
async function opensWithData(server) {
  killApp();
  server.offline = true;
  open();
  const page = await devtools();
  const row = await page(`window.katastixoNative.get('fields', 'e2e').then((r) => JSON.stringify(r))`);
  assert.ok(String(row).includes(MARK), 'η νέα έκδοση δεν δείχνει τα στοιχεία: ' + row);
  killApp();
}
async function waitInstalled(fresh) {
  await until(() => installedVersion() === fresh.version && installers() === 0, 300000, 'έκδοση ' + fresh.version);
  assertPerMachine();
}
// Κλείσιμο όπως το κάνει ο χρήστης (Χ, Alt+F4): WM_CLOSE στο παράθυρο. Το window.close() από τη σελίδα
// καταστρέφει το παράθυρο χωρίς να περάσει από τον έλεγχο της ενημέρωσης, και η σελίδα δεν το καλεί ποτέ.
function closeLikeUser() {
  const sent = ps('@(Get-Process Agrologio -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { $_.CloseMainWindow() } | Where-Object { $_ }).Count');
  assert.ok(Number(sent) > 0, 'δεν βρέθηκε παράθυρο του προγράμματος για να κλείσει');
}
const banner = (page) => page(`document.querySelector('#updBanner').hidden ? '' : document.querySelector('#updText').textContent`);
const later = (page, code) => page(`setTimeout(() => { ${code} }, 200); true`);

async function updated(fresh) {
  await until(() => /^\S+ installed\r?$/m.test(windowLog()), 300000, 'το παράθυρο να γράψει «installed»');
  await until(() => installedVersion() === fresh.version, 60000, 'έκδοση ' + fresh.version);
  assert.strictEqual(path.dirname(installedExe()), BT_DIR, 'η ενημέρωση άλλαξε φάκελο εγκατάστασης');
  const db = fs.readFileSync(path.join(dataDir, 'katastixo.sqlite'));
  assert.ok(db.includes(Buffer.from(MARK)), 'χάθηκαν τα στοιχεία');
}
async function staysClosed() {
  await sleep(15000);
  assert.strictEqual(running(), 0, 'το πρόγραμμα ξανάνοιξε ενώ ο χρήστης το έκλεισε');
}

const scenarios = {
  async 'πρώτη εκκίνηση'(old, fresh, server) {
    await install(old);
    assert.strictEqual(installedExe(), path.join(BT_DIR, 'Agrologio.exe'), 'ο installer χωρίς παράμετρο δεν έβαλε το πρόγραμμα στο ' + BT_DIR);
    const shortcuts = fs.existsSync(START_MENU) ? fs.readdirSync(START_MENU).filter((f) => f.endsWith('.lnk')) : [];
    assert.ok(shortcuts.length > 0, 'δεν υπάρχει συντόμευση στο μενού Έναρξη\\Business Tools');
    const before = tree(BT_DIR);
    server.offline = true;
    await firstRun(installedExe());
    assert.deepStrictEqual(tree(BT_DIR), before, 'το πρόγραμμα έγραψε αρχεία μέσα στον φάκελο εγκατάστασης');
  },
  async 'φάκελος της επιλογής του χρήστη'(old, fresh, server) {
    await install(old, CUSTOM_DIR);
    assert.ok(fs.existsSync(path.join(CUSTOM_DIR, 'Agrologio.exe')), 'δεν εγκαταστάθηκε στον φάκελο που ζητήθηκε: ' + CUSTOM_DIR);
    assert.ok(!fs.existsSync(BT_DIR), 'εγκαταστάθηκε και στον προεπιλεγμένο φάκελο');
    // Η ενημέρωση δεν ξαναρωτά: ο installer κρατά τον φάκελο που έχει γραφτεί στο μητρώο.
    const setup = spawnSync(fresh.file, ['/S'], { timeout: 240000 });
    assert.strictEqual(setup.status, 0, 'ο installer της νέας έκδοσης απέτυχε');
    await until(() => installedVersion() === fresh.version && installers() === 0, 240000, 'ενημέρωση στον φάκελο της επιλογής του χρήστη');
    assert.ok(fs.existsSync(path.join(CUSTOM_DIR, 'Agrologio.exe')), 'η ενημέρωση έφυγε από τον φάκελο της επιλογής του χρήστη');
    assert.ok(!fs.existsSync(BT_DIR), 'η ενημέρωση πήγε στον προεπιλεγμένο φάκελο αντί για τον φάκελο της επιλογής του χρήστη');
  },
  async 'κλείσιμο όσο κατεβαίνει'(old, fresh, server) {
    const page = await startOld(old, server, true);
    await until(async () => { const t = await banner(page); return t.includes(fresh.version) && t.includes('Κατεβαίνει'); }, 120000, 'μήνυμα λήψης');
    closeLikeUser();
    await until(() => windowLog().includes('phase download'), 60000, 'παράθυρο κατά τη λήψη');
    assert.ok(running() > 0, 'το πρόγραμμα έκλεισε πριν τελειώσει η λήψη');
    server.hold = false;
    await updated(fresh);
    await staysClosed();
  },
  async 'κλείσιμο με έτοιμη ενημέρωση'(old, fresh, server) {
    const page = await startOld(old, server, false);
    await until(() => appLog().includes('update downloaded ' + fresh.version), 180000, 'λήψη');
    assert.ok((await banner(page)).includes(fresh.version), 'δεν φαίνεται το μήνυμα');
    closeLikeUser();
    await updated(fresh);
    await staysClosed();
  },
  async 'Εγκατάσταση τώρα'(old, fresh, server) {
    const page = await startOld(old, server, false);
    await until(() => appLog().includes('update downloaded ' + fresh.version), 180000, 'λήψη');
    await later(page, "document.querySelector('#updNow').click()");
    await updated(fresh);
    await until(() => running() > 0, 90000, 'το πρόγραμμα να ξανανοίξει');
    // Με αυτό το σημάδι η νέα έκδοση καταλαβαίνει ότι την άνοιξε ο εγκαταστάτης και δεν κάνει στην άκρη.
    await until(() => commandLines().includes('--updated'), 30000, 'ο εγκαταστάτης να ανοίξει το πρόγραμμα με «--updated»: ' + commandLines());
  },
  async '«Ακύρωση» μετά το «Εγκατάσταση τώρα»'(old, fresh, server) {
    const page = await startOld(old, server, true);
    await until(async () => (await banner(page)).includes('Κατεβαίνει'), 120000, 'μήνυμα λήψης');
    await later(page, "document.querySelector('#updNow').click()");
    await until(() => windowLog().includes('phase download'), 60000, 'παράθυρο κατά τη λήψη');
    await until(() => press('powershell', 'Ακύρωση'), 60000, 'το κουμπί «Ακύρωση»');
    await until(() => shownWindows() > 0, 60000, 'να ξαναφανεί το πρόγραμμα');
    assert.ok((await banner(page)).includes(fresh.version), 'χάθηκε το μήνυμα της νέας έκδοσης');
    assert.strictEqual(installedVersion(), old.version);
  },
  async 'άνοιγμα την ώρα της εγκατάστασης'(old, fresh, server) {
    await startOld(old, server, false);
    await until(() => appLog().includes('update downloaded ' + fresh.version), 180000, 'λήψη');
    const marker = path.join(dataDir, 'update-window', 'installing.json');
    closeLikeUser();
    await until(() => fs.existsSync(marker) && running() === 0, 60000, 'να κλείσει το πρόγραμμα για την εγκατάσταση');
    const noticed = () => appLog().includes('opened during an install');
    for (let tries = 0; tries < 5 && !noticed(); tries++) {
      open();
      for (let i = 0; i < 20 && !noticed(); i++) await sleep(500);
    }
    assert.ok(noticed(), 'το άνοιγμα την ώρα της εγκατάστασης δεν καταγράφηκε');
    await updated(fresh);
    // Το πρόγραμμα ανοίγει μόνο του, αν και το κλείσιμο δεν ζητούσε επανεκκίνηση.
    assert.match(windowLog(), /program opened again/);
    await until(() => running() > 0, 90000, 'το πρόγραμμα να ανοίξει μετά την εγκατάσταση');
    // Ανοίγει όπως ήταν: με τους ίδιους διακόπτες, άρα στον ίδιο φάκελο δεδομένων.
    const page = await devtools();
    const row = await page(`window.katastixoNative.get('fields', 'e2e').then((r) => JSON.stringify(r))`);
    assert.ok(String(row).includes(MARK), 'το πρόγραμμα άνοιξε σε άλλον φάκελο δεδομένων: ' + row);
  },
};

// Η αναβάθμιση όσων έχουν σήμερα το πρόγραμμα: ο κώδικας ενημέρωσης είναι ο δικός τους, όχι αυτού του PR.
const publishedScenarios = {
  async 'από τη δημοσιευμένη: «Αργότερα» και κλείσιμο'(published, fresh, server) {
    const page = await startPublished(published, fresh, server);
    if (asksWithDialog(published)) await until(() => press('Agrologio', 'Αργότερα'), 120000, 'ο διάλογος της δημοσιευμένης');
    else await page(`document.querySelector('#updLater').click()`);
    await sleep(3000);
    assert.strictEqual(installedVersion(), published.version, 'η εγκατάσταση ξεκίνησε πριν κλείσει το πρόγραμμα');
    closeLikeUser();
    await waitInstalled(fresh);
    await opensWithData(server);
  },
  async 'από τη δημοσιευμένη: «Επανεκκίνηση τώρα»'(published, fresh, server) {
    const page = await startPublished(published, fresh, server);
    if (asksWithDialog(published)) await until(() => press('Agrologio', 'Επανεκκίνηση τώρα'), 120000, 'ο διάλογος της δημοσιευμένης');
    else await later(page, "document.querySelector('#updNow').click()");
    await waitInstalled(fresh);
    await until(() => running() > 0, 90000, 'το πρόγραμμα να ξανανοίξει');
    await opensWithData(server);
  },
};

async function run(oldDir, newDir, publishedDir) {
  assert.strictEqual(process.platform, 'win32', 'τρέχει μόνο σε Windows');
  const old = installerIn(oldDir), fresh = installerIn(newDir);
  const published = publishedDir ? installerIn(publishedDir) : null;
  assert.notStrictEqual(old.version, fresh.version);
  const server = await serve(path.resolve(newDir));
  const all = [...Object.entries(scenarios).map(([name, s]) => [name, s, old]),
    ...(published ? Object.entries(publishedScenarios).map(([name, s]) => [name, s, published]) : [])];
  try {
    for (const [name, scenario, from] of all) {
      console.log(`— ${name} (${from.version} → ${fresh.version})`);
      await scenario(from, fresh, server);
      console.log('  εντάξει');
    }
  } catch (e) {
    console.error('απέτυχε:', e.message);
    console.error('--- agrologio.log ---\n' + appLog().slice(-4000));
    console.error('--- update-window.log ---\n' + windowLog());
    console.error('--- διεργασίες ---\n' + ps('Get-Process Agrologio, powershell, Agrologio-Setup* -ErrorAction SilentlyContinue | Format-Table Id, ProcessName, MainWindowTitle -AutoSize | Out-String'));
    console.error('εγκατεστημένη έκδοση:', installedVersion(), '· θέση:', installedExe());
    process.exitCode = 1;
  } finally {
    server.hold = false;
    killApp();
    server.closeAllConnections(); server.close();
  }
}

const [command, a, b, c] = process.argv.slice(2);
if (command === 'prepare') prepare(a);
else if (command === 'run') run(a, b, c).then(() => process.exit(process.exitCode || 0), (e) => { console.error(e); process.exit(1); });
else if (command === 'first-run') firstRun(path.resolve(a)).then(() => { console.log('first run ok'); process.exit(0); }, (e) => { console.error('first run failed:', e.message); console.error(appLog()); process.exit(1); });
else { console.error('χρήση: node tests/update-e2e.js prepare <έκδοση> | run <παλιά> <νέα> [<δημοσιευμένη>] | first-run <πρόγραμμα>'); process.exit(2); }
