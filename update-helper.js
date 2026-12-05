// Ανοίγει το παράθυρο «Γίνεται ενημέρωση» (update-window.ps1) με το Windows PowerShell και του
// γράφει την κατάσταση σε αρχείο. Το παράθυρο ζει και αφού κλείσει η εφαρμογή.
const fs = require('node:fs');
const path = require('node:path');

let opened = 0;

// Το «installing.json» το κρατά το παράθυρο όσο τρέχει ο εγκαταστάτης και το ανανεώνει συνέχεια.
const MARKER = 'installing.json', REOPEN = 'reopen', MARKER_FRESH_MS = 30000;
const LEFTOVER = /^(status-.*\.json(\.tmp)?|shown-.*)$/, LEFTOVER_MS = 60 * 60 * 1000;
const LOG = 'update-window.log', LOG_MAX = 256 * 1024;

// Ό,τι άφησε πίσω ένα παράθυρο που κόπηκε βίαια, και το log του όταν μεγαλώσει. Ποτέ δεν σταματά την ενημέρωση.
function tidy(dir) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch {}
  for (const name of names) {
    if (!LEFTOVER.test(name)) continue;
    const file = path.join(dir, name);
    try { if (Date.now() - fs.statSync(file).mtimeMs > LEFTOVER_MS) fs.rmSync(file, { force: true }); } catch {}
  }
  try {
    const file = path.join(dir, LOG);
    if (fs.statSync(file).size <= LOG_MAX) return;
    const tail = fs.readFileSync(file).subarray(-LOG_MAX / 2);
    fs.writeFileSync(file, tail.subarray(tail.indexOf(10) + 1));
  } catch {}
}

// true: αυτή τη στιγμή γίνεται εγκατάσταση. Αφήνουμε στο παράθυρο σημείωμα να ανοίξει το πρόγραμμα όταν τελειώσει.
// Περνά μόνο η νέα έκδοση όταν την ανοίγει ο ίδιος ο εγκαταστάτης («byInstaller»). Ένα ξεχασμένο σημάδι δεν μετράει.
function openedDuringInstall(dir, version, { byInstaller = false, now = Date.now() } = {}) {
  try {
    const marker = path.join(dir, MARKER);
    if (Math.abs(now - fs.statSync(marker).mtimeMs) > MARKER_FRESH_MS) return false;
    const installing = JSON.parse(fs.readFileSync(marker, 'utf8').replace(/^\ufeff/, '')).version;
    if (typeof installing !== 'string' || (installing === version && byInstaller)) return false;
    fs.writeFileSync(path.join(dir, REOPEN), '');
    return true;
  } catch { return false; }
}

// Οι διακόπτες με τους οποίους άνοιξε το πρόγραμμα (π.χ. --user-data-dir), για να ξανανοίξει με τους ίδιους.
// Το «--updated» το βάζει ο εγκαταστάτης για τη δική του εκκίνηση και το «--smoke-test» ανήκει στους ελέγχους.
const reopenArgs = (argv) => argv.slice(1).filter((a) => a.startsWith('--') && a !== '--updated' && a !== '--smoke-test');

// Σε προσωρινό αρχείο και μετά μετονομασία, ώστε το παράθυρο να μη διαβάζει ποτέ μισή κατάσταση.
// Όσο το διαβάζει (ή το κρατά το antivirus) η μετονομασία αποτυγχάνει για λίγο: ξαναδοκιμή.
function writeStatus(file, status) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(status));
  for (let i = 0; ; i++) {
    try { return fs.renameSync(tmp, file); }
    catch (e) {
      if (i >= 20 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
}

const noWindow = () => ({ shown: Promise.resolve(false), closed: Promise.resolve('exit'), send() {} });

// Επιστρέφει { shown, closed, send(status) }. «shown» false = δεν υπάρχει παράθυρο.
// Σε πολύ αργό υπολογιστή το PowerShell αργεί: το περιμένουμε 30 δευτερόλεπτα και γράφουμε στο log πόσο έκανε.
function openUpdateWindow(status, { appName, appPath = '', appArgs = [], dir, pid, scriptSource, spawn = require('node:child_process').spawn, platform = process.platform, log = () => {}, timeoutMs = 30000 }) {
  if (platform !== 'win32') return noWindow();
  const full = (s) => appArgs.length ? { ...s, appArgs } : s;
  const id = `${Date.now()}-${++opened}`;
  const script = path.join(dir, 'update-window.ps1');
  const statusFile = path.join(dir, `status-${id}.json`);
  const shownFile = path.join(dir, `shown-${id}`);
  let child;
  const started = Date.now();
  try {
    fs.mkdirSync(dir, { recursive: true });
    tidy(dir);
    // Με BOM: αλλιώς το Windows PowerShell 5.1 διαβάζει λάθος τα ελληνικά του script.
    fs.writeFileSync(script, '\ufeff' + scriptSource.replace(/^\ufeff/, ''));
    writeStatus(statusFile, full(status));
    const exe = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    // Όχι «detached»: χωρίς κονσόλα το PowerShell κλείνει αμέσως (nodejs/node#51018). Αυτό το πρώτο
    // PowerShell ξεκινά με -Launch το παράθυρο σε δική του διεργασία, που μένει όταν κλείσει η εφαρμογή.
    child = spawn(exe, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Launch',
      '-AppName', appName, ...(appPath ? ['-AppPath', appPath] : []), '-StatusFile', statusFile, '-ShownFile', shownFile,
      '-LogFile', path.join(dir, LOG), '-AppPid', String(pid)], { stdio: 'ignore', windowsHide: true });
  } catch (e) { log('update window did not start', e.message); return noWindow(); }

  let abandoned = false;
  const shown = new Promise((resolve) => {
    let settled = false;
    const done = (ok, what) => {
      if (settled) return;
      settled = true; clearInterval(poll); clearTimeout(limit);
      log(`update window ${ok ? 'shown' : what} after ${Date.now() - started} ms`);
      resolve(ok);
    };
    const poll = setInterval(() => { if (fs.existsSync(shownFile)) done(true); }, 100);
    const limit = setTimeout(() => {
      // Ένα παράθυρο που θα εμφανιστεί αργά πρέπει να φύγει: η εφαρμογή πήρε ήδη τον άλλο δρόμο.
      abandoned = true;
      try { writeStatus(statusFile, full({ ...status, phase: 'cancelled' })); } catch {}
      child.kill(); done(false, 'not shown');
    }, timeoutMs);
    const ended = () => done(fs.existsSync(shownFile), 'ended before it was shown,');
    child.once('error', ended);
    child.once('exit', ended);
  });
  const closed = new Promise((resolve) => {
    child.once('error', () => resolve('exit'));
    child.once('exit', (code) => resolve(code === 10 ? 'cancel' : 'exit'));
  });
  child.unref();
  return { shown, closed, send(next) { if (!abandoned) writeStatus(statusFile, full(next)); } };
}

module.exports = { openUpdateWindow, openedDuringInstall, reopenArgs };
