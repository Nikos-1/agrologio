// Αγρολόγιο: Electron main process. Data lives in a local SQLite file (sql.js).
const { app, BrowserWindow, ipcMain, dialog, shell, Menu, nativeTheme, session, protocol, net } = require('electron');
const { pathToFileURL } = require('url');
const path = require('path');
const fs = require('fs');
const initSqlJs = require('sql.js/dist/sql-wasm.js');
const { autoUpdater } = require('electron-updater');
const { createUpdateFlow } = require('./update-flow');
const { openUpdateWindow, openedDuringInstall, reopenArgs } = require('./update-helper');
const { resolveBackupDir } = require('./backup-location');

// Greek locale for the whole program (date fields DD/MM/YYYY, numbers with comma)
app.commandLine.appendSwitch('lang', 'el');
// The data folder is fixed by name, so renaming the program in the build settings can never "lose" the data.
if (!app.commandLine.hasSwitch('user-data-dir')) app.setPath('userData', path.join(app.getPath('appData'), 'Αγρολόγιο'));
const logFile = () => path.join(app.getPath('userData'), 'agrologio.log');
const log = (...a) => {
  try {
    const f = logFile();
    // The log never grows past 1 MB: the older half is dropped.
    try { if (fs.statSync(f).size > 1024 * 1024) { const b = fs.readFileSync(f); fs.writeFileSync(f, b.subarray(b.length >> 1)); } } catch {}
    fs.appendFileSync(f, new Date().toISOString() + ' ' + a.map(String).join(' ') + '\n');
  } catch {}
};

// The page is served from app://agrologio/ instead of file://, so a page script could never read other files on the computer.
const APP_ORIGIN = 'app://agrologio';
const APP_DIR = path.join(__dirname, 'app');
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
function serveApp() {
  protocol.handle('app', req => {
    const u = new URL(req.url);
    if (u.host !== 'agrologio') return new Response('', { status: 404 });
    const file = path.normalize(path.join(APP_DIR, decodeURIComponent(u.pathname)));
    if (!file.startsWith(APP_DIR + path.sep)) return new Response('', { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });
}
// Only the program's own page may talk to the main process.
// (URL.origin is "null" for custom schemes, so the address is compared as text.)
const trusted = e => { try { return String(e.senderFrame.url).startsWith(APP_ORIGIN + '/'); } catch { return false; } };
const handle = (ch, fn) => ipcMain.handle(ch, (e, ...a) => { if (!trusted(e)) throw new Error('not allowed'); return fn(e, ...a); });

const COLLECTIONS = ['fields', 'entries', 'settings', 'photos'];
// --smoke-test (used by the release workflow with an empty --user-data-dir): start, load the page, exit 0. No dialogs, no updates.
const SMOKE = app.commandLine.hasSwitch('smoke-test');
let SQL, db, dbPath;
// Photos live in a file of their own (pdb), so saving an entry does not write every photo to the disk again.
let pdb, photosPath;

// Antivirus or OneDrive can hold a file for a moment: try again a few times before giving up.
function renameRetry(from, to) {
  for (let i = 0; ; i++) {
    try { fs.renameSync(from, to); return; }
    catch (e) { if (i >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100 * (i + 1)); }
  }
}
// Write a whole database to disk safely: temp file, flush to disk, then replace.
function writeDb(d, file) {
  const tmp = file + '.tmp';
  const fd = fs.openSync(tmp, 'w');
  const buf = Buffer.from(d.export());
  try {
    // writeSync may write only part of the buffer: keep going until every byte is on disk.
    try { for (let off = 0; off < buf.length;) off += fs.writeSync(fd, buf, off, buf.length - off); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    if (fs.statSync(tmp).size !== buf.length) throw new Error('short write ' + tmp);
    renameRetry(tmp, file);
  } catch (e) { try { fs.unlinkSync(tmp); } catch {} throw e; }
}
const persist = () => writeDb(db, dbPath);
const persistPhotos = () => writeDb(pdb, photosPath);

// Backups live in Documents\Business Tools\Agrologio\Αντίγραφα (moved there from <userData>\backups on first use, see backup-location.js).
// With --user-data-dir (tests) they stay inside that folder, so tests never write to the real Documents.
// When Documents is synced by OneDrive they stay in <userData>\backups instead (the daily OneDrive copy is the one in the cloud).
// backupDir() never throws: if the folder cannot be made it falls back to <userData>\backups, which is always writable
// (the database itself lives there), so a locked or protected Documents folder can never stop the program from starting.
let backupDirPath = null;
const localBackups = () => path.join(app.getPath('userData'), 'backups');
const backupDir = () => {
  if (!backupDirPath) {
    let documents = null;
    try { documents = app.getPath('documents'); } catch (e) { log('documents folder', e.message); }
    try { backupDirPath = resolveBackupDir({ userData: app.getPath('userData'), documents, keepInUserData: app.commandLine.hasSwitch('user-data-dir'), cloudRoots: oneDriveRoots(), log }); }
    catch (e) { log('backups folder', e.code || e.message); backupDirPath = localBackups(); }
    log('backups in', backupDirPath);
  }
  try { fs.mkdirSync(backupDirPath, { recursive: true }); }
  catch (e) { log('backups folder', backupDirPath, e.code || e.message); backupDirPath = localBackups(); try { fs.mkdirSync(backupDirPath, { recursive: true }); } catch (e2) { log('backups folder', backupDirPath, e2.code || e2.message); } }
  return backupDirPath;
};
// Every folder that can hold copies: the chosen one and <userData>\backups (used when the chosen one refuses a copy).
const backupDirs = () => [...new Set([backupDir(), localBackups()].map(d => path.resolve(d)))];
function backupFiles(ext) {
  const out = [];
  for (const dir of backupDirs()) { try { for (const f of fs.readdirSync(dir)) if (f.endsWith(ext)) out.push({ f, dir, file: path.join(dir, f), t: fs.statSync(path.join(dir, f)).mtimeMs }); } catch {} }
  return out.sort((a, b) => b.t - a.t);
}
// A backup that could not be made is never fatal: it is logged and the user is told once per run (after the window is up).
let backupWarned = false, backupWarnWin = null, backupWarnPending = null;
function warnBackup(what, err) {
  log('backup failed:', what, err && (err.code || err.message));
  if (SMOKE || backupWarned) return;
  backupWarned = true;
  backupWarnPending = { what, code: err && (err.code || err.message) || '' };
  showBackupWarning();
}
function showBackupWarning() {
  if (!backupWarnPending || !backupWarnWin || backupWarnWin.isDestroyed()) return;
  const { what, code } = backupWarnPending; backupWarnPending = null;
  dialog.showMessageBox(backupWarnWin, { type: 'warning', title: 'Αγρολόγιο', buttons: ['Εντάξει', 'Άνοιγμα φακέλου αντιγράφων'], defaultId: 0, cancelId: 0,
    message: 'Δεν έγινε ' + what + '.',
    detail: 'Τα στοιχεία σου είναι ασφαλή και το πρόγραμμα δουλεύει κανονικά. Δεν γράφτηκε μόνο το αντίγραφο στον φάκελο:\n' + backupDir() +
      (code ? '\n\nΑιτία: ' + code : '') + '\n\nΣυνήθως φταίει το OneDrive που κρατάει το αρχείο ή η «Ελεγχόμενη πρόσβαση σε φακέλους» του Windows Defender. Θα ξαναδοκιμάσει σε μία ώρα.' })
    .then(r => { if (r.response === 1) shell.openPath(backupDir()); }).catch(() => {});
}
const stamp = () => { const d = new Date(), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`; };
// Copy the current file into backups/ under `prefix-…`; keep the newest `keep` copies of that kind only (never touches other files).
// If the backups folder refuses the copy (OneDrive lock, Controlled Folder Access), it goes to <userData>\backups instead.
function backupFile(prefix, name, keep) {
  if (!fs.existsSync(dbPath) || fs.statSync(dbPath).size === 0) return;
  let dir = backupDir();
  try { fs.copyFileSync(dbPath, path.join(dir, `${prefix}-${name}.sqlite`)); }
  catch (e) {
    if (path.resolve(dir) === path.resolve(localBackups())) throw e;
    log('backup copy', dir, e.code || e.message, '- trying', localBackups());
    dir = localBackups(); fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(dbPath, path.join(dir, `${prefix}-${name}.sqlite`));
  }
  // The photos of that moment go with the copy, under the same name (so a restore of an older copy also gets its photos).
  try { copyPhotosTo(path.join(dir, `${prefix}-${name}.photos`)); } catch (e) { log('photos copy', prefix, e.code || e.message); }
  const mine = fs.readdirSync(dir).filter(f => f.startsWith(prefix + '-') && f.endsWith('.sqlite')).map(f => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.t - a.t);
  for (const o of mine.slice(keep)) { fs.rmSync(path.join(dir, o.f), { force: true }); fs.rmSync(path.join(dir, o.f.replace(/\.sqlite$/, '.photos')), { force: true }); }
}

// A daily copy in the user's OneDrive (or another folder they pick), so a broken computer does not take the data with it.
// Settings live in userData/cloud.json, outside the database, so a restore never changes them.
const cloudCfgPath = () => path.join(app.getPath('userData'), 'cloud.json');
function cloudCfg() { try { const c = JSON.parse(fs.readFileSync(cloudCfgPath(), 'utf8')); return c && typeof c === 'object' ? c : {}; } catch { return {}; } }
function cloudSave(c) { try { fs.writeFileSync(cloudCfgPath(), JSON.stringify(c)); } catch (e) { log('cloud cfg', e.code || e.message); } }
function oneDriveRoots() { return ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial'].map(k => process.env[k]).filter(Boolean); }
function oneDriveDir() { for (const k of ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial']) { const d = process.env[k]; try { if (d && fs.statSync(d).isDirectory()) return d; } catch {} } return null; }
function cloudDir(c = cloudCfg()) { if (c.dir) return c.dir; const o = oneDriveDir(); return o ? path.join(o, 'Αγρολόγιο') : null; }
const CLOUD_PREFIX = 'Αγρολόγιο-';
// One copy of the photos next to the daily copies (not .sqlite, so it is never offered as a copy of the data). Rewritten only when photos changed.
const CLOUD_PHOTOS = 'Αγρολόγιο-φωτογραφίες.photos', BACKUP_PHOTOS = 'φωτογραφίες.photos';
function copyPhotosTo(dest) {
  const src = photosPath || path.join(app.getPath('userData'), 'katastixo-photos.sqlite');
  if (!fs.existsSync(src) || fs.statSync(src).size === 0) return;
  try { if (fs.existsSync(dest) && fs.statSync(dest).mtimeMs >= fs.statSync(src).mtimeMs) return; } catch {}
  const tmp = dest + '.tmp';
  try { fs.copyFileSync(src, tmp); renameRetry(tmp, dest); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
}
// Photos from another file (an older copy where they were kept with the data, or the photos copy next to a restored one): added, never removed.
function mergePhotos(src) {
  const r = src.exec('SELECT id, data FROM photos')[0]; if (!r || !r.values.length) return 0;
  const ins = pdb.prepare('INSERT OR IGNORE INTO photos (id, data) VALUES (?, ?)');
  for (const v of r.values) ins.run(v); ins.free(); persistPhotos(); return r.values.length;
}
const photoSchema = d => d.run(`CREATE TABLE IF NOT EXISTS photos (id TEXT PRIMARY KEY, data TEXT NOT NULL CHECK (json_valid(data)), updated_at TEXT NOT NULL DEFAULT (datetime('now')))`);
function openPhotos() {
  photosPath = path.join(app.getPath('userData'), 'katastixo-photos.sqlite');
  pdb = fs.existsSync(photosPath) ? tryOpen(photosPath) : null;
  if (!pdb && fs.existsSync(photosPath) && fs.statSync(photosPath).size > 0) {
    const aside = photosPath.replace(/\.sqlite$/, `-χαλασμένο-${stamp()}.sqlite`);
    try { fs.renameSync(photosPath, aside); log('damaged photos kept as', aside); } catch (e) { log('could not move damaged photos', e.code || e.message); }
  }
  if (!pdb) for (const o of backupFiles('.photos')) { pdb = tryOpen(o.file); if (pdb) { log('photos from copy', o.file); break; } }
  if (!pdb) pdb = new SQL.Database();
  photoSchema(pdb); persistPhotos();
}
// Photos still inside the data file (before 0.13.0, or a restored older copy): moved to the photos file, then the data file is made small again.
function movePhotosOut() {
  if (mergePhotos(db) === 0) return;
  db.run('DELETE FROM photos'); db.exec('VACUUM'); persist(); log('photos moved to', photosPath);
}
// On by default when OneDrive is there; the user can turn it off in Ρυθμίσεις.
const cloudOn = c => c.on ?? !!oneDriveDir();
function cloudCopy() {
  const c = cloudCfg(); if (!cloudOn(c) || SMOKE) return;
  const dir = cloudDir(c); if (!dir || !fs.existsSync(dbPath) || fs.statSync(dbPath).size === 0) return;
  for (const f of (() => { try { return fs.readdirSync(dir); } catch { return []; } })()) if (f.startsWith(CLOUD_PREFIX) && f.endsWith('.tmp')) { try { fs.rmSync(path.join(dir, f), { force: true }); } catch {} }
  try {
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, `${CLOUD_PREFIX}${stamp().slice(0, 10)}.sqlite`), tmp = dest + '.tmp';
    try { fs.copyFileSync(dbPath, tmp); renameRetry(tmp, dest); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
    copyPhotosTo(path.join(dir, CLOUD_PHOTOS));
    const mine = fs.readdirSync(dir).filter(f => f.startsWith(CLOUD_PREFIX) && f.endsWith('.sqlite')).map(f => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.t - a.t);
    for (const o of mine.slice(14)) fs.rmSync(path.join(dir, o.f), { force: true });
    c.last = new Date().toISOString(); delete c.err;
  } catch (e) { c.err = e.code || e.message; log('cloud copy', c.err); }
  cloudSave(c);
}
const cloudInfo = () => { const c = cloudCfg(); return { dir: cloudDir(c), on: cloudOn(c), last: c.last || null, err: c.err || null }; };

// Open a database file; null if it is empty or not a valid SQLite database.
function tryOpen(file) {
  try {
    const buf = fs.readFileSync(file); if (!buf.length) return null;
    const d = new SQL.Database(buf);
    const ok = d.exec('PRAGMA integrity_check')[0]?.values[0][0] === 'ok';
    if (!ok) { d.close(); return null; }
    return d;
  } catch { return null; }
}

// The data file is damaged or empty: offer the newest good copy. The damaged file is moved aside only after the user chooses,
// so «Έξοδος» leaves everything exactly as it was and the next start asks again (it never opens an empty database on its own).
async function recoverDb() {
  const keepBroken = () => {
    let broken = dbPath.replace(/\.sqlite$/, `-χαλασμένο-${stamp()}.sqlite`);
    for (let i = 2; fs.existsSync(broken); i++) broken = dbPath.replace(/\.sqlite$/, `-χαλασμένο-${stamp()}-${i}.sqlite`);
    try { fs.renameSync(dbPath, broken); log('damaged db kept as', broken); } catch (e) { log('could not move damaged db', e.code || e.message); }
    return broken;
  };
  // A finished write that was not yet renamed (power cut between the two steps) is the newest copy there is.
  const cands = [];
  try { const t = dbPath + '.tmp'; if (fs.existsSync(t)) cands.push({ file: t, t: fs.statSync(t).mtimeMs, tmp: true }); } catch {}
  try { cands.push(...backupFiles('.sqlite')); } catch (e) { log('backups list', e.code || e.message); }
  for (const c of cands) {
    const d = tryOpen(c.file); if (!d) continue;
    const when = new Date(c.t).toLocaleString('el-GR');
    const r = await dialog.showMessageBox({ type: 'warning', title: 'Αγρολόγιο', buttons: ['Επαναφορά', 'Έξοδος'], defaultId: 0, cancelId: 1,
      message: 'Το αρχείο των στοιχείων σου είναι κατεστραμμένο.',
      detail: `Βρέθηκε ${c.tmp ? 'πρόσφατη αποθήκευση' : 'αντίγραφο ασφαλείας'} της ${when}. Με «Επαναφορά» το πρόγραμμα ανοίγει με αυτό και το χαλασμένο αρχείο φυλάγεται δίπλα.\n\nΜε «Έξοδος» δεν αλλάζει τίποτα.` });
    if (r.response !== 0) { d.close(); app.exit(0); return null; }
    keepBroken();
    return d;
  }
  const r = await dialog.showMessageBox({ type: 'warning', title: 'Αγρολόγιο', buttons: ['Ξεκίνα με κενό αρχείο', 'Έξοδος'], defaultId: 1, cancelId: 1,
    message: 'Το αρχείο των στοιχείων σου είναι κατεστραμμένο και δεν βρέθηκε αντίγραφο ασφαλείας.',
    detail: 'Αν έχεις αντίγραφο (.json), ξεκίνα με κενό αρχείο και φέρ\' το από Ρυθμίσεις → Αντίγραφο ασφαλείας. Το χαλασμένο αρχείο θα φυλαχτεί δίπλα.\n\nΜε «Έξοδος» δεν αλλάζει τίποτα.' });
  if (r.response !== 0) { app.exit(0); return null; }
  keepBroken();
  return new SQL.Database();
}

async function openDb() {
  SQL = await initSqlJs({ locateFile: f => path.join(__dirname, 'node_modules/sql.js/dist', f) });
  dbPath = path.join(app.getPath('userData'), 'katastixo.sqlite');
  backupDir(); // first: moves the old backups folder, so the recovery below sees every copy in one place
  if (fs.existsSync(dbPath)) { db = tryOpen(dbPath) || await recoverDb(); if (!db) return false; }
  else db = new SQL.Database();
  createSchema();
  backupOnNewVersion();
  seedOnce();
  persist();
  openPhotos(); movePhotosOut();
  // An empty database is never copied over a daily backup (it would push a good copy out).
  const hasData = db.exec('SELECT (SELECT count(*) FROM fields) + (SELECT count(*) FROM entries)')[0].values[0][0] > 0;
  if (hasData) { try { backupFile('ημερήσιο', stamp().slice(0, 10), 7); copyPhotosTo(path.join(backupDir(), BACKUP_PHOTOS)); } catch (e) { warnBackup('το ημερήσιο αντίγραφο ασφαλείας', e); } cloudCopy(); }
  // The program may stay open for days: refresh the day's copy every hour and on exit too.
  const daily = () => { try { const n = db.exec('SELECT (SELECT count(*) FROM fields) + (SELECT count(*) FROM entries)')[0].values[0][0]; if (n > 0) { backupFile('ημερήσιο', stamp().slice(0, 10), 7); try { copyPhotosTo(path.join(backupDir(), BACKUP_PHOTOS)); } catch (e) { log('photos backup', e.code || e.message); } cloudCopy(); } } catch (e) { warnBackup('το ημερήσιο αντίγραφο ασφαλείας', e); } };
  if (!SMOKE) { setInterval(daily, 60 * 60 * 1000).unref?.(); app.on('before-quit', daily); }
  return true;
}

// Run one change; if it cannot be written to disk, undo it in memory too, so nothing half-saved is left behind.
const dbOf = c => c === 'photos' ? pdb : db;
function writeChange(c, id, apply) {
  const d = dbOf(c);
  const prev = d.exec(`SELECT data FROM ${c} WHERE id = ?`, [id])[0]?.values[0][0];
  apply(d);
  try { c === 'photos' ? persistPhotos() : persist(); }
  catch (err) {
    if (prev === undefined) d.run(`DELETE FROM ${c} WHERE id = ?`, [id]);
    else d.run(`INSERT OR REPLACE INTO ${c} (id, data, updated_at) VALUES (?, ?, datetime('now'))`, [id, prev]);
    throw new Error('Δεν γράφτηκε στον δίσκο (' + (err.code || err.message) + ')');
  }
  return true;
}

function createSchema() {
  db.run('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)');
  for (const c of COLLECTIONS) db.run(`CREATE TABLE IF NOT EXISTS ${c} (id TEXT PRIMARY KEY, data TEXT NOT NULL CHECK (json_valid(data)), updated_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  // Read-only SQL views over the documents, for querying with any SQLite tool
  db.exec(`DROP VIEW IF EXISTS v_fields; CREATE VIEW v_fields AS SELECT id, json_extract(data,'$.name') AS name, json_extract(data,'$.crop') AS crop,
    json_extract(data,'$.stremmata') AS stremmata, json_extract(data,'$.plants') AS plants, json_extract(data,'$.variety') AS variety FROM fields;
  DROP VIEW IF EXISTS v_entries; CREATE VIEW v_entries AS SELECT id, json_extract(data,'$.kind') AS kind, json_extract(data,'$.fieldId') AS field_id,
    json_extract(data,'$.date') AS entry_date, json_extract(data,'$.season') AS season, json_extract(data,'$.task') AS task,
    json_extract(data,'$.incomeKind') AS income_kind, json_extract(data,'$.amount') AS income_amount, json_extract(data,'$.note') AS note FROM entries;
  DROP VIEW IF EXISTS v_cost_lines; CREATE VIEW v_cost_lines AS SELECT e.id AS entry_id, json_extract(e.data,'$.fieldId') AS field_id, json_extract(e.data,'$.date') AS entry_date,
    json_extract(l.value,'$.cat') AS category, json_extract(l.value,'$.qty') AS qty, json_extract(l.value,'$.price') AS price, json_extract(l.value,'$.amount') AS amount
    FROM entries e, json_each(e.data,'$.lines') l;`);
}

// After an update: keep a copy of the database as it was under the previous version (last 5 kept).
function backupOnNewVersion() {
  const row = db.exec("SELECT value FROM meta WHERE key = 'app_version'")[0];
  const prev = row && row.values[0][0], now = app.getVersion();
  // Never fatal: a failed copy here used to stop the program from opening after an update.
  if (prev !== now) { try { backupFile('katastixo-before', `${now}-from-${prev || 'old'}`, 5); } catch (e) { warnBackup('το αντίγραφο ασφαλείας πριν από την ενημέρωση', e); } }
  db.run("INSERT OR REPLACE INTO meta (key, value) VALUES ('app_version', ?)", [now]);
}

// Only on the very first run: load the bundled snapshot of the web version's data. Never again (also not after a wipe).
function seedOnce() {
  const done = db.exec("SELECT value FROM meta WHERE key = 'seeded'")[0];
  if (done) return;
  const empty = db.exec('SELECT count(*) FROM fields')[0].values[0][0] === 0;
  const seedFile = path.join(__dirname, 'seed.json');
  if (empty && fs.existsSync(seedFile)) {
    const seed = JSON.parse(fs.readFileSync(seedFile, 'utf8'));
    const ins = db.prepare('INSERT OR REPLACE INTO ' + 'fields' + ' (id, data) VALUES (?, ?)');
    for (const [id, d] of Object.entries(seed.fields || {})) ins.run([id, JSON.stringify(d)]);
    ins.free();
    const ie = db.prepare('INSERT OR REPLACE INTO entries (id, data) VALUES (?, ?)');
    for (const [id, d] of Object.entries(seed.entries || {})) ie.run([id, JSON.stringify(d)]);
    ie.free();
    if (seed.settings) db.run('INSERT OR REPLACE INTO settings (id, data) VALUES (?, ?)', ['main', JSON.stringify(seed.settings)]);
  }
  db.run("INSERT OR REPLACE INTO meta (key, value) VALUES ('seeded', datetime('now'))");
}

const check = c => { if (!COLLECTIONS.includes(c)) throw new Error('unknown collection ' + c); return c; };

handle('db:all', () => {
  const out = {};
  // Photos are fetched one by one when shown (db:get), not all at start.
  for (const c of COLLECTIONS.filter(x => x !== 'photos')) {
    out[c] = {};
    const r = db.exec(`SELECT id, data FROM ${c}`)[0];
    if (r) for (const [id, data] of r.values) out[c][id] = JSON.parse(data);
  }
  return out;
});
handle('db:get', (_e, c, id) => { check(c); const v = dbOf(c).exec(`SELECT data FROM ${c} WHERE id = ?`, [String(id)])[0]?.values[0][0]; return v === undefined ? null : JSON.parse(v); });
handle('db:set', (_e, c, id, data) => {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('bad document');
  check(c); id = String(id);
  return writeChange(c, id, d => d.run(`INSERT INTO ${c} (id, data, updated_at) VALUES (?, ?, datetime('now')) ON CONFLICT(id) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at`, [id, JSON.stringify(data)]));
});
// Many writes at once (backup import, KML), saved to disk once. If the disk write fails, nothing of it stays.
handle('db:bulk', (_e, ops) => {
  if (!Array.isArray(ops)) throw new Error('bad ops');
  const ph = ops.filter(o => o && o.c === 'photos'), rest = ops.filter(o => !o || o.c !== 'photos');
  // Photos first (they are only added or removed with their entry), then the data in one go.
  const run = (d, list) => {
    d.run('BEGIN');
    for (const o of list) {
      const c = check(o.c), id = String(o.id);
      if (o.del) d.run(`DELETE FROM ${c} WHERE id = ?`, [id]);
      else {
        if (!o.data || typeof o.data !== 'object' || Array.isArray(o.data)) throw new Error('bad document');
        d.run(`INSERT INTO ${c} (id, data, updated_at) VALUES (?, ?, datetime('now')) ON CONFLICT(id) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at`, [id, JSON.stringify(o.data)]);
      }
    }
    d.run('COMMIT');
  };
  if (ph.length) {
    const before = pdb.export();
    try { run(pdb, ph); persistPhotos(); }
    catch (err) { try { pdb.close(); } catch {} pdb = new SQL.Database(before); throw new Error('Δεν γράφτηκε στον δίσκο (' + (err.code || err.message) + ')'); }
  }
  if (rest.length) {
    const before = db.export();
    try { run(db, rest); persist(); }
    catch (err) { try { db.close(); } catch {} db = new SQL.Database(before); throw new Error('Δεν γράφτηκε στον δίσκο (' + (err.code || err.message) + ')'); }
  }
  return true;
});
handle('db:backup', (_e, prefix) => { backupFile(String(prefix).replace(/[^\p{L}\p{N}-]/gu, '').slice(0, 40) || 'χειροκίνητο', stamp(), 5); return true; });
handle('db:delete', (_e, c, id) => { check(c); id = String(id); return writeChange(c, id, d => d.run(`DELETE FROM ${c} WHERE id = ?`, [id])); });
const SAVE_TYPES = ['pdf', 'xlsx', 'json', 'kmz', 'kml', 'csv'];
handle('file:save', async (e, filename, bytes) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  // Only the kinds of file the program makes, and never a folder path from the page.
  filename = path.basename(String(filename)).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
  const ext = path.extname(filename).slice(1).toLowerCase();
  if (!SAVE_TYPES.includes(ext)) throw new Error('Δεν επιτρέπεται αρχείο .' + ext);
  const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('documents'), filename), filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
  if (r.canceled || !r.filePath) return { ok: false };
  const out = path.extname(r.filePath).toLowerCase() === '.' + ext ? r.filePath : r.filePath + '.' + ext;
  const tmp = out + '.tmp'; fs.writeFileSync(tmp, Buffer.from(bytes)); fs.renameSync(tmp, out); r.filePath = out;
  shell.showItemInFolder(r.filePath);
  return { ok: true, path: r.filePath };
});
// Wipe: replace the database with a brand-new, empty one (no seed).
handle('db:reset', () => {
  backupFile('πριν-τη-διαγραφή', stamp(), 5);
  // The new empty database replaces the old one only once it is on disk (a full disk leaves everything as it was).
  const old = db;
  db = new SQL.Database();
  try {
    createSchema();
    db.run("INSERT OR REPLACE INTO meta (key, value) VALUES ('seeded', datetime('now'))");
    db.run("INSERT OR REPLACE INTO meta (key, value) VALUES ('app_version', ?)", [app.getVersion()]);
    persist();
  } catch (err) { try { db.close(); } catch {} db = old; throw new Error('Δεν γράφτηκε στον δίσκο (' + (err.code || err.message) + ')'); }
  try { old.close(); } catch {}
  try { const op = pdb; pdb = new SQL.Database(); photoSchema(pdb); persistPhotos(); try { op.close(); } catch {} } catch (e) { log('photos wipe', e.code || e.message); }
  return true;
});
// Windows light/dark theme, for the "Σύμφωνα με το σύστημα" appearance option
handle('theme:dark', () => nativeTheme.shouldUseDarkColors);
nativeTheme.on('updated', () => { for (const w of BrowserWindow.getAllWindows()) w.webContents.send('theme:changed', nativeTheme.shouldUseDarkColors); });
handle('app:info', () => ({ version: app.getVersion(), dbPath }));
handle('cloud:get', () => cloudInfo());
handle('cloud:set', (_e, on) => { const c = cloudCfg(); c.on = !!on; cloudSave(c); if (on) cloudCopy(); return cloudInfo(); });
handle('cloud:pick', async e => {
  const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), { title: 'Φάκελος για το αντίγραφο', properties: ['openDirectory', 'createDirectory'], defaultPath: cloudDir() || app.getPath('documents') });
  if (!r.canceled && r.filePaths[0]) { const c = cloudCfg(); c.dir = r.filePaths[0]; c.on = true; cloudSave(c); cloudCopy(); }
  return cloudInfo();
});

// Αρχείο → Επαναφορά από αντίγραφο…: the newest copies with their date and size; the current data is kept as a copy first.
async function restoreFromBackup() {
  const win = BrowserWindow.getAllWindows()[0];
  const files = backupFiles('.sqlite');
  const list = [];
  for (const o of files) {
    if (list.length >= 5) break;
    const d = tryOpen(o.file); if (!d) continue;
    let n = [0, 0]; try { n = d.exec('SELECT (SELECT count(*) FROM fields), (SELECT count(*) FROM entries)')[0].values[0]; } catch {}
    d.close();
    const kind = o.f.startsWith('ημερήσιο') ? 'ημερήσιο' : o.f.startsWith('πριν-τη-διαγραφή') ? 'πριν από διαγραφή' : o.f.startsWith('katastixo-before') ? 'πριν από ενημέρωση' : o.f.startsWith('πριν-την-επαναφορά') ? 'πριν από επαναφορά' : 'χειροκίνητο';
    list.push({ ...o, label: `${new Date(o.t).toLocaleString('el-GR', { dateStyle: 'short', timeStyle: 'short' })} · ${n[0]} ${n[0] === 1 ? 'αγροτεμάχιο' : 'αγροτεμάχια'}, ${n[1]} ${n[1] === 1 ? 'καταχώριση' : 'καταχωρίσεις'} (${kind})` });
  }
  // «Άλλο αρχείο…» opens any copy, e.g. the OneDrive one on a new computer.
  const r = await dialog.showMessageBox(win, { type: 'question', title: 'Επαναφορά από αντίγραφο', buttons: [...list.map(o => o.label), 'Άλλο αρχείο…', 'Άκυρο'], cancelId: list.length + 1, defaultId: list.length + 1, noLink: false,
    message: list.length ? 'Ποιο αντίγραφο να ανοίξει;' : 'Δεν υπάρχει ακόμα αντίγραφο σε αυτόν τον υπολογιστή.', detail: 'Τα σημερινά στοιχεία φυλάγονται πρώτα ως αντίγραφο «πριν από επαναφορά», οπότε μπορείς να γυρίσεις πίσω.' });
  if (r.response > list.length) return;
  let file;
  if (r.response === list.length) {
    const o = await dialog.showOpenDialog(win, { title: 'Αντίγραφο Αγρολογίου', defaultPath: cloudDir() || app.getPath('documents'), filters: [{ name: 'Αντίγραφο Αγρολογίου', extensions: ['sqlite'] }], properties: ['openFile'] });
    if (o.canceled || !o.filePaths[0]) return;
    file = o.filePaths[0];
  } else file = list[r.response].file;
  const pick = { f: path.basename(file) };
  const nd = tryOpen(file);
  if (!nd) return dialog.showErrorBox('Αγρολόγιο', 'Το αντίγραφο δεν ανοίγει.');
  // Only a copy of Αγρολόγιο (it has the fields and entries tables), never any other .sqlite file.
  const tables = (() => { try { return nd.exec("SELECT name FROM sqlite_master WHERE type = 'table'")[0]?.values.map(v => v[0]) || []; } catch { return []; } })();
  if (!tables.includes('fields') || !tables.includes('entries')) { try { nd.close(); } catch {} return dialog.showErrorBox('Αγρολόγιο', 'Αυτό το αρχείο δεν είναι αντίγραφο του Αγρολογίου.'); }
  backupFile('πριν-την-επαναφορά', stamp(), 5);
  const old = db; db = nd;
  try { createSchema(); persist(); } catch (err) { db = old; try { nd.close(); } catch {} return dialog.showErrorBox('Αγρολόγιο', 'Δεν έγινε η επαναφορά: ' + (err.code || err.message)); }
  try { old.close(); } catch {}
  try { movePhotosOut(); for (const n of [path.basename(file).replace(/\.sqlite$/i, '.photos'), CLOUD_PHOTOS, BACKUP_PHOTOS]) { const side = path.join(path.dirname(file), n); const sp = fs.existsSync(side) && tryOpen(side); if (sp) { mergePhotos(sp); sp.close(); } } } catch (e) { log('restore photos', e.code || e.message); }
  log('restored from', pick.f);
  for (const w of BrowserWindow.getAllWindows()) w.webContents.reload();
}

function lockDownSession() {
  // The program needs no camera, microphone, location or notifications.
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1200, height: 860, minWidth: 420, title: 'Αγρολόγιο', backgroundColor: '#f2f4ee',
    icon: path.join(__dirname, 'app', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  // Only web links open, and only in the normal browser. The window itself never leaves the app page
  // (a file dropped on the window by mistake must not replace the app).
  // Links open in the normal browser: only https, never with a user name or password in them. The page's own links
  // (Google Maps/Earth) open at once; any other site asks first.
  const KNOWN = /^(www\.google\.com|maps\.google\.com|earth\.google\.com|www\.aade\.gr|www\.opekepe\.gr|open-meteo\.com)$/i;
  const openWeb = url => {
    let u; try { u = new URL(url); } catch { return; }
    if (u.protocol !== 'https:' || u.username || u.password) return;
    if (KNOWN.test(u.hostname) || dialog.showMessageBoxSync(win, { type: 'question', buttons: ['Άνοιγμα', 'Άκυρο'], defaultId: 1, cancelId: 1, title: 'Αγρολόγιο', message: `Να ανοίξει στον browser η σελίδα ${u.hostname};` }) === 0) shell.openExternal(u.href);
  };
  win.webContents.setWindowOpenHandler(({ url }) => { openWeb(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (ev, url) => { if (url !== win.webContents.getURL()) { ev.preventDefault(); openWeb(url); } });
  win.webContents.on('will-attach-webview', ev => ev.preventDefault());
  // Right click: cut / copy / paste in Greek.
  win.webContents.on('context-menu', (_e, p) => {
    const items = p.isEditable
      ? [{ label: 'Αποκοπή', role: 'cut', enabled: p.editFlags.canCut }, { label: 'Αντιγραφή', role: 'copy', enabled: p.editFlags.canCopy }, { label: 'Επικόλληση', role: 'paste', enabled: p.editFlags.canPaste }, { type: 'separator' }, { label: 'Επιλογή όλων', role: 'selectAll' }]
      : p.selectionText ? [{ label: 'Αντιγραφή', role: 'copy' }] : [];
    if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
  });
  if (SMOKE) {
    // Release check: the page must load and show its title, then the program closes with code 0.
    const fail = (why) => { console.error('smoke test failed:', why); app.exit(2); };
    setTimeout(() => fail('timeout'), 60000);
    win.webContents.on('did-fail-load', (_e, code, desc) => fail(desc || code));
    win.webContents.on('render-process-gone', (_e, d) => fail('renderer ' + d.reason));
    win.webContents.on('did-finish-load', async () => {
      try {
        // The page must render and its data must load from the database (a refused or broken database call fails the check).
        const why = await win.webContents.executeJavaScript(`new Promise(r=>{const t0=Date.now();(function f(){const st=document.querySelector('#status')?.textContent||'',b=document.body.innerText;
          if(/Σφάλμα/.test(st))return r('load error: '+st);
          if(document.querySelector('nav')&&document.title.includes('Αγρολόγιο')&&!/Φορτώνω/.test(b))return r('');
          if(Date.now()-t0>20000)return r('page did not load its data');setTimeout(f,250)})()})`);
        if (why) return fail(why);
        console.log('smoke test ok', app.getVersion()); app.exit(0);
      } catch (e) { fail(e.message); }
    });
  }
  // Closing with an update waiting: the update takes the close over and shows its own window (update-flow.js).
  win.on('close', ev => { if (flow?.holdClose()) ev.preventDefault(); });
  // Windows is shutting down or the user is signing out: never start an installer then.
  // The first event is only Windows asking, and the user may still cancel; the second one is final.
  win.on('query-session-end', () => flow?.systemShutdown(false));
  win.on('session-end', () => flow?.systemShutdown(true));
  win.webContents.once('did-finish-load', () => { backupWarnWin = win; showBackupWarning(); });
  win.loadURL(APP_ORIGIN + '/index.html');
  return win;
}

// Automatic updates from GitHub Releases (Nikos-1/agrologio). Data in userData is never touched by an update.
// The download is automatic; the user chooses when it is installed (the rules are in update-flow.js).
let manualCheck = false, updateTimer = null, flow = null, mainWindow = null;
const NO_UPDATE = { status: 'none', version: null, percent: 0, collapsed: false };
const updateDir = () => path.join(app.getPath('userData'), 'update-window');
handle('update:get', () => flow ? flow.state() : NO_UPDATE);
handle('update:later', () => { flow?.later(); });
handle('update:show', () => { flow?.show(); });
handle('update:install', () => { flow?.installNow(); });

function setupUpdates(win) {
  if (!app.isPackaged) return;
  mainWindow = win;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.disableWebInstaller = true;
  autoUpdater.logger = { info: m => log('update', m), warn: m => log('update warn', m), error: m => log('update error', m), debug: () => {} };
  let scriptSource = '';
  // Without the script there is simply no window: updates are then installed silently.
  try { scriptSource = fs.readFileSync(path.join(__dirname, 'update-window.ps1'), 'utf8'); } catch (e) { log('update window script', e.message); }
  flow = createUpdateFlow({
    updater: autoUpdater,
    openWindow: status => openUpdateWindow(status, { appName: 'Αγρολόγιο', appPath: process.execPath, appArgs: reopenArgs(process.argv), dir: updateDir(), pid: process.pid, scriptSource, log }),
    ui: {
      notify: s => { if (!win.isDestroyed()) win.webContents.send('update:state', s); },
      hideApp: () => win.hide(),
      showApp: () => { win.show(); win.focus(); },
      beforeInstall: persist,
      quit: () => app.quit()
    },
    log
  });
  autoUpdater.on('update-not-available', () => {
    if (manualCheck) dialog.showMessageBox({ type: 'info', title: 'Αγρολόγιο', message: 'Έχετε την τελευταία έκδοση (' + app.getVersion() + ').' });
    manualCheck = false;
  });
  autoUpdater.on('update-available', () => {
    if (manualCheck) revealUpdate();
    manualCheck = false;
  });
  autoUpdater.on('error', err => {
    log('update error', err && err.stack || err);
    if (manualCheck) {
      const msg = String(err && err.message || err);
      const preparing = /latest\.yml/.test(msg) && /404/.test(msg);
      dialog.showMessageBox({ type: preparing ? 'info' : 'warning', title: 'Αγρολόγιο',
        message: preparing ? 'Η νέα έκδοση ετοιμάζεται ακόμα.' : 'Δεν έγινε έλεγχος για ενημερώσεις.',
        detail: preparing ? 'Δοκιμάστε ξανά σε λίγα λεπτά.' : 'Ελέγξτε τη σύνδεση στο διαδίκτυο και δοκιμάστε ξανά.\n\n' + msg.split('\n')[0].slice(0, 200) });
    }
    manualCheck = false;
  });
  autoUpdater.on('update-downloaded', info => { log('update downloaded', info.version); clearInterval(updateTimer); });
  const check = () => autoUpdater.checkForUpdates().catch(() => {});
  setTimeout(check, 5000);
  updateTimer = setInterval(check, 6 * 60 * 60 * 1000);
}
// The message is at the top of the page: bring it into view.
function revealUpdate() {
  flow.show();
  mainWindow.webContents.executeJavaScript('scrollTo(0, 0)').catch(() => {});
}
function checkUpdatesNow() {
  if (!app.isPackaged) return dialog.showMessageBox({ message: 'Ο έλεγχος ενημερώσεων λειτουργεί μόνο στο εγκατεστημένο πρόγραμμα.' });
  if (['downloading', 'ready'].includes(flow?.state().status)) return revealUpdate();
  manualCheck = true; autoUpdater.checkForUpdates().catch(() => {});
}

Menu.setApplicationMenu(Menu.buildFromTemplate([
  { label: 'Αρχείο', submenu: [
    { label: 'Επαναφορά από αντίγραφο…', click: () => restoreFromBackup().catch(e => { log('restore', e.code || e.message); dialog.showErrorBox('Αγρολόγιο', 'Δεν έγινε η επαναφορά: ' + (e.code || e.message)); }) },
    { label: 'Άνοιγμα φακέλου δεδομένων', click: () => shell.showItemInFolder(dbPath) },
    { label: 'Άνοιγμα φακέλου αντιγράφων', click: () => shell.openPath(backupDir()) },
    { type: 'separator' }, { label: 'Έξοδος', role: 'quit' } ] },
  { label: 'Προβολή', submenu: [ { label: 'Ανανέωση', role: 'reload' }, { label: 'Μεγέθυνση', role: 'zoomIn' }, { label: 'Σμίκρυνση', role: 'zoomOut' }, { label: 'Κανονικό μέγεθος', role: 'resetZoom' }, { type: 'separator' }, { label: 'Πλήρης οθόνη', role: 'togglefullscreen' } ] },
  { label: 'Βοήθεια', submenu: [ { label: 'Έλεγχος για ενημερώσεις', click: checkUpdatesNow }, { type: 'separator' }, { label: 'Σχετικά', click: async () => { const r = await dialog.showMessageBox({ title: 'Αγρολόγιο', message: 'Αγρολόγιο ' + app.getVersion(), buttons: ['Εντάξει', 'Άνοιγμα φακέλου δεδομένων'], defaultId: 0, cancelId: 0, detail: 'Τα στοιχεία αποθηκεύονται τοπικά στο αρχείο:\n' + dbPath + '\n\nΤα αυτόματα αντίγραφα είναι στον φάκελο:\n' + backupDir() }); if (r.response === 1) shell.showItemInFolder(dbPath); } } ] }
]));

// Any other web contents (should never exist) may not navigate or open windows either.
app.on('web-contents-created', (_e, wc) => {
  wc.on('will-navigate', (ev, url) => { if (!url.startsWith(APP_ORIGIN + '/')) ev.preventDefault(); });
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
});

if (!app.requestSingleInstanceLock()) app.quit();
// Opened while an update is being installed: step aside at once, the update window opens the program when the install ends.
// Only the installer's own start of the new version goes through (it passes --updated).
else if (app.isPackaged && !SMOKE && openedDuringInstall(updateDir(), app.getVersion(), { byInstaller: process.argv.includes('--updated') })) { log('opened during an install: it will open when the install ends'); app.quit(); }
else {
  // Opened again while an update was running: the program comes back, now or when the install ends.
  app.on('second-instance', () => { if (flow?.reopen()) return; const w = BrowserWindow.getAllWindows()[0]; if (w) { if (w.isMinimized()) w.restore(); w.focus(); } });
  app.whenReady().then(() => { serveApp(); return openDb(); }).then(async ok => { if (ok) { lockDownSession(); const win = createWindow(); if (!SMOKE) setupUpdates(win); } }).catch(async err => {
    log('start failed', err && err.stack || err);
    if (SMOKE) { console.error('smoke test failed:', err && err.stack || err); return app.exit(3); }
    // A version that cannot start must still be able to replace itself with a newer one.
    if (app.isPackaged) {
      try {
        const r = await autoUpdater.checkForUpdates();
        if (r && r.isUpdateAvailable && r.downloadPromise) { await r.downloadPromise; return autoUpdater.quitAndInstall(true, true); }
      } catch (e) { log('update after failed start', e && e.message || e); }
    }
    dialog.showErrorBox('Το Αγρολόγιο δεν μπόρεσε να ξεκινήσει', 'Δοκίμασε να το ανοίξεις ξανά. Αν συνεχίζει, στείλε αυτό το μήνυμα:\n\n' + String(err && err.message || err).slice(0, 300));
    app.quit();
  });
  app.on('window-all-closed', () => app.quit());
}
