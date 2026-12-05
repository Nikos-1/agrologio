// Το μήνυμα ενημέρωσης μέσα στη σελίδα, σε πραγματικό Electron με κρυφό παράθυρο.
// Τρέχει μετά το «node build-app.js»: npx electron tests/page-update.electron.js
const { app, BrowserWindow, ipcMain, protocol, net } = require('electron');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const APP_DIR = path.join(__dirname, '..', 'app');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'page-update-'));
app.setPath('userData', TMP);
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

// Δοκιμαστικό preload: η σελίδα βλέπει άδεια στοιχεία και τις κλήσεις ενημέρωσης του πραγματικού preload.js.
const BASE = `
  const { contextBridge, ipcRenderer } = require('electron');
  const native = {
    all: async () => ({ fields: {}, entries: {}, settings: {} }), get: async () => null, set: async () => true,
    del: async () => true, bulk: async () => true, backup: async () => true,
    cloudGet: async () => ({ dir: null, on: false, last: null, err: null }),
    info: async () => ({ version: '0.13.1', dbPath: 'x' }), systemDark: async () => false, onSystemTheme: () => {} };`;
const UPDATES = `
  Object.assign(native, {
    updateState: () => ipcRenderer.invoke('update:get'),
    onUpdate: cb => ipcRenderer.on('update:state', (_e, s) => cb(s)),
    updateLater: () => ipcRenderer.send('test:call', 'later'),
    updateShow: () => ipcRenderer.send('test:call', 'show'),
    updateInstall: () => ipcRenderer.send('test:call', 'install') });`;
const preload = (name, extra) => { const f = path.join(TMP, name); fs.writeFileSync(f, `${BASE}${extra}\n  contextBridge.exposeInMainWorld('katastixoNative', native);`); return f; };

const state = (status, percent = 0, collapsed = false) => ({ status, version: status === 'none' ? null : '0.14.0', percent, collapsed });
let current = state('downloading', 57);
const calls = [];
ipcMain.handle('update:get', () => current);
ipcMain.on('test:call', (_e, name) => calls.push(name));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, what) {
  for (const end = Date.now() + 10000; ; await sleep(50)) {
    if (await check()) return;
    if (Date.now() > end) throw new Error('δεν έγινε σε χρόνο: ' + what);
  }
}

async function open(preloadFile) {
  const win = new BrowserWindow({ show: false, width: 1200, height: 860, webPreferences: { preload: preloadFile, contextIsolation: true, nodeIntegration: false, sandbox: true } });
  await win.loadURL('app://agrologio/index.html');
  const js = (code) => win.webContents.executeJavaScript(code);
  await until(() => js(`!!document.querySelector('nav') && document.querySelector('#status').textContent !== 'Φόρτωση…'`), 'φόρτωση σελίδας');
  const view = () => js(`(() => {
    const seen = (s) => { const e = document.querySelector(s); return !!e && e.getClientRects().length > 0; };
    const text = (s) => document.querySelector(s)?.textContent.trim();
    return { banner: seen('#updBanner'), chip: seen('#updChip'), now: seen('#updNow'), later: seen('#updLater'), text: text('#updText'), chipText: text('#updChip') };
  })()`);
  const push = async (s) => { current = s; win.webContents.send('update:state', s); await sleep(150); return view(); };
  const click = async (selector) => { calls.length = 0; await js(`document.querySelector('${selector}').click()`); await sleep(150); return [...calls]; };
  return { win, js, view, push, click };
}

async function run() {
  assert.ok(fs.existsSync(path.join(APP_DIR, 'index.html')), 'τρέξε πρώτα: node build-app.js');
  protocol.handle('app', (req) => net.fetch(pathToFileURL(path.join(APP_DIR, decodeURIComponent(new URL(req.url).pathname))).toString()));
  const page = await open(preload('preload.js', UPDATES));

  // Μια σελίδα που φορτώνει ενώ ήδη κατεβαίνει ενημέρωση το δείχνει χωρίς να περιμένει νέο μήνυμα.
  await until(async () => (await page.view()).banner, 'μήνυμα στη φόρτωση');
  let v = await page.view();
  assert.strictEqual(v.text, 'Υπάρχει νέα έκδοση 0.14.0. Κατεβαίνει στο παρασκήνιο (57%).');
  assert.deepStrictEqual([v.later, v.now, v.chip], [true, true, false]);

  v = await page.push(state('ready', 100));
  assert.strictEqual(v.text, 'Υπάρχει νέα έκδοση 0.14.0. Είναι έτοιμη για εγκατάσταση.');
  assert.deepStrictEqual([v.banner, v.now], [true, true]);
  assert.deepStrictEqual(await page.click('#updNow'), ['install']);
  assert.deepStrictEqual(await page.click('#updLater'), ['later']);

  v = await page.push(state('ready', 100, true));
  assert.deepStrictEqual([v.banner, v.chip, v.chipText], [false, true, 'Νέα έκδοση 0.14.0']);
  assert.deepStrictEqual(await page.click('#updChip'), ['show']);

  v = await page.push(state('failed', 40));
  assert.strictEqual(v.text, 'Δεν κατέβηκε η νέα έκδοση 0.14.0. Θα ξαναδοκιμάσω αργότερα.');
  assert.deepStrictEqual([v.banner, v.later, v.now, v.chip], [true, true, false, false]);

  v = await page.push(state('downloading', 3));
  assert.deepStrictEqual([v.banner, v.now], [true, true]);

  v = await page.push(state('none'));
  assert.deepStrictEqual([v.banner, v.chip], [false, false]);

  // Η ένδειξη φαίνεται και όταν έχεις κατέβει στη σελίδα: το πάτημά της πάει εκεί που βγαίνει το μήνυμα.
  page.win.setSize(800, 300);
  await page.push(state('ready', 100, true));
  await sleep(300);
  await page.js('window.scrollTo(0, 100000)');
  assert.ok(await page.js('window.scrollY > 0'), 'η σελίδα της δοκιμής δεν κυλάει');
  await page.click('#updChip');
  assert.strictEqual(await page.js('window.scrollY'), 0);

  // Στο στενότερο παράθυρο που επιτρέπει το πρόγραμμα η ένδειξη δεν βγάζει τίποτα έξω από την οθόνη.
  page.win.setSize(420, 800);
  await page.push(state('ready', 100, true));
  await sleep(300);
  assert.strictEqual(await page.js('document.documentElement.scrollWidth <= window.innerWidth'), true, 'η σελίδα ξεχειλίζει');
  assert.strictEqual(await page.js(`document.querySelector('#themeBtn').getBoundingClientRect().right <= window.innerWidth`), true, 'το κουμπί θέματος βγήκε έξω');

  // Χωρίς τις κλήσεις ενημέρωσης (π.χ. άλλη έκδοση της σελίδας) δεν εμφανίζεται τίποτα.
  const plain = await open(preload('preload-plain.js', ''));
  v = await plain.view();
  assert.deepStrictEqual([v.banner, v.chip], [false, false]);
}

app.on('window-all-closed', () => {});
setTimeout(() => { console.error('page update test: timeout'); app.exit(1); }, 90000);
app.whenReady().then(run).then(() => { console.log('page update ok'); app.exit(0); }, (e) => { console.error('page update test failed:', e.message); app.exit(1); });
