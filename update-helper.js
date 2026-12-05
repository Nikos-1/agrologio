// Ανοίγει το παράθυρο «Γίνεται ενημέρωση» (update-window.ps1) με το Windows PowerShell και του
// γράφει την κατάσταση σε αρχείο. Το παράθυρο ζει και αφού κλείσει η εφαρμογή.
const fs = require('node:fs');
const path = require('node:path');

let opened = 0;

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
function openUpdateWindow(status, { appName, dir, pid, scriptSource, spawn = require('node:child_process').spawn, platform = process.platform, timeoutMs = 15000 }) {
  if (platform !== 'win32') return noWindow();
  const id = `${Date.now()}-${++opened}`;
  const script = path.join(dir, 'update-window.ps1');
  const statusFile = path.join(dir, `status-${id}.json`);
  const shownFile = path.join(dir, `shown-${id}`);
  let child;
  try {
    fs.mkdirSync(dir, { recursive: true });
    // Με BOM: αλλιώς το Windows PowerShell 5.1 διαβάζει λάθος τα ελληνικά του script.
    fs.writeFileSync(script, '\ufeff' + scriptSource.replace(/^\ufeff/, ''));
    writeStatus(statusFile, status);
    const exe = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    // Όχι «detached»: χωρίς κονσόλα το PowerShell κλείνει αμέσως (nodejs/node#51018). Αυτό το πρώτο
    // PowerShell ξεκινά με -Launch το παράθυρο σε δική του διεργασία, που μένει όταν κλείσει η εφαρμογή.
    child = spawn(exe, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Launch',
      '-AppName', appName, '-StatusFile', statusFile, '-ShownFile', shownFile,
      '-LogFile', path.join(dir, 'update-window.log'), '-AppPid', String(pid)], { stdio: 'ignore', windowsHide: true });
  } catch { return noWindow(); }

  let abandoned = false;
  const shown = new Promise((resolve) => {
    const done = (ok) => { clearInterval(poll); clearTimeout(limit); resolve(ok); };
    const poll = setInterval(() => { if (fs.existsSync(shownFile)) done(true); }, 100);
    const limit = setTimeout(() => {
      // Ένα παράθυρο που θα εμφανιστεί αργά πρέπει να φύγει: η εφαρμογή πήρε ήδη τον άλλο δρόμο.
      abandoned = true;
      try { writeStatus(statusFile, { ...status, phase: 'cancelled' }); } catch {}
      child.kill(); done(false);
    }, timeoutMs);
    child.once('error', () => done(false));
    child.once('exit', () => done(fs.existsSync(shownFile)));
  });
  const closed = new Promise((resolve) => {
    child.once('error', () => resolve('exit'));
    child.once('exit', (code) => resolve(code === 10 ? 'cancel' : 'exit'));
  });
  child.unref();
  return { shown, closed, send(next) { if (!abandoned) writeStatus(statusFile, next); } };
}

module.exports = { openUpdateWindow };
