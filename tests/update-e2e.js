// Πραγματική ενημέρωση από παλιά σε νέα έκδοση σε Windows, με τους πραγματικούς installers.
//   node tests/update-e2e.js prepare <έκδοση>                    (μόνο στο μηχάνημα του ελέγχου: αλλάζει το package.json)
//   node tests/update-e2e.js run <φάκελος-παλιάς> <φάκελος-νέας>
//   node tests/update-e2e.js first-run <πακεταρισμένο-πρόγραμμα>   (μόνο η δοκιμή της πρώτης εκκίνησης, και σε Linux)
// Η παλιά εγκαθίσταται, η νέα σερβίρεται από αυτό το script και το πρόγραμμα οδηγείται μέσω DevTools.
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const PORT = 8765, DEBUG = 9333, MARK = 'ΔΟΚΙΜΗ-ΕΝΗΜΕΡΩΣΗΣ';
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
const killApp = () => ps('Get-Process Agrologio -ErrorAction SilentlyContinue | Stop-Process -Force; Start-Sleep -Seconds 2');
function installedExe() {
  const programs = path.join(process.env.LOCALAPPDATA, 'Programs');
  for (const d of fs.existsSync(programs) ? fs.readdirSync(programs) : []) {
    const exe = path.join(programs, d, 'Agrologio.exe');
    if (fs.existsSync(exe)) return exe;
  }
  return null;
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

async function install(old) {
  killApp();
  fs.rmSync(path.join(process.env.LOCALAPPDATA, 'agrologio-updater'), { recursive: true, force: true });
  const setup = spawnSync(old.file, ['/S'], { timeout: 240000 });
  assert.strictEqual(setup.status, 0, 'ο installer της παλιάς έκδοσης απέτυχε');
  await until(() => installedVersion() === old.version, 120000, 'εγκατάσταση της ' + old.version);
}

// Εγκαθιστά την παλιά έκδοση από την αρχή, την ανοίγει με δικό της φάκελο δεδομένων και γράφει μια εγγραφή.
async function startOld(old, server, hold) {
  await install(old);
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'update-e2e-'));
  server.offline = false;
  server.hold = hold;
  spawn(installedExe(), flags(), { detached: true, stdio: 'ignore' }).unref();
  const page = await devtools();
  await page(`window.katastixoNative.set('fields', 'e2e', { name: '${MARK}', crop: 'olive' })`);
  return page;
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
    server.offline = true;
    await firstRun(installedExe());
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
  },
};

async function run(oldDir, newDir) {
  assert.strictEqual(process.platform, 'win32', 'τρέχει μόνο σε Windows');
  const old = installerIn(oldDir), fresh = installerIn(newDir);
  assert.notStrictEqual(old.version, fresh.version);
  const server = await serve(path.resolve(newDir));
  try {
    for (const [name, scenario] of Object.entries(scenarios)) {
      console.log(`— ${name} (${old.version} → ${fresh.version})`);
      await scenario(old, fresh, server);
      console.log('  εντάξει');
    }
  } catch (e) {
    console.error('απέτυχε:', e.message);
    console.error('--- agrologio.log ---\n' + appLog().slice(-4000));
    console.error('--- update-window.log ---\n' + windowLog());
    console.error('--- διεργασίες ---\n' + ps('Get-Process Agrologio, powershell, Agrologio-Setup* -ErrorAction SilentlyContinue | Format-Table Id, ProcessName, MainWindowTitle -AutoSize | Out-String'));
    console.error('εγκατεστημένη έκδοση:', installedVersion());
    process.exitCode = 1;
  } finally {
    server.hold = false;
    killApp();
    server.closeAllConnections(); server.close();
  }
}

const [command, a, b] = process.argv.slice(2);
if (command === 'prepare') prepare(a);
else if (command === 'run') run(a, b).then(() => process.exit(process.exitCode || 0), (e) => { console.error(e); process.exit(1); });
else if (command === 'first-run') firstRun(path.resolve(a)).then(() => { console.log('first run ok'); process.exit(0); }, (e) => { console.error('first run failed:', e.message); console.error(appLog()); process.exit(1); });
else { console.error('χρήση: node tests/update-e2e.js prepare <έκδοση> | run <παλιά> <νέα> | first-run <πρόγραμμα>'); process.exit(2); }
