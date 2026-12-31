// Υπολογισμοί της σελίδας χωρίς browser: το script της σελίδας τρέχει σε vm με ψεύτικο DOM,
// και οι συναρτήσεις υπολογισμού δοκιμάζονται με λίγα στοιχεία κάθε φορά.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'web', 'agrologio.html'), 'utf8');
const src = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).sort((a, b) => b.length - a.length)[0];

// Ό,τι ζητήσει η σελίδα από το DOM παίρνει ένα «τίποτα» που δεν σκάει.
function stub() {
  const f = function () {};
  return new Proxy(f, {
    get: (t, k) => {
      if (k === Symbol.toPrimitive) return () => '';
      if (k === Symbol.iterator) return function* () {};
      if (k === 'then') return undefined;
      if (k === 'length') return 0;
      if (k === 'value' || k === 'textContent' || k === 'innerHTML') return '';
      if (k === 'checked' || k === 'hidden') return false;
      if (k === 'children') return [];
      return S0;
    },
    apply: () => S0, construct: () => S0, set: () => true, has: () => true, defineProperty: () => true,
  });
}
const S0 = stub();

function load(today = '2026-12-24') {
  const RD = Date, fixed = new RD(today + 'T10:00:00').getTime();
  class D extends RD { constructor(...a) { if (!a.length) super(fixed); else super(...a); } static now() { return fixed; } }
  const base = { console, setTimeout: () => 0, clearTimeout: () => 0, setInterval: () => 0, queueMicrotask: () => 0, Intl, Date: D, Math, JSON, Map, Set, Promise, Proxy, Symbol, Object, Array, String, Number,
    isFinite, parseFloat, parseInt, encodeURIComponent, document: S0, localStorage: { getItem: () => null, setItem: () => {} }, navigator: S0, location: S0, history: S0,
    matchMedia: () => ({ matches: false, addEventListener() {} }), MouseEvent: function () {}, Event: function () {}, Blob: function () {}, URL: S0, fetch: () => Promise.reject(new Error('offline')),
    requestAnimationFrame: () => 0, getComputedStyle: () => S0, HTMLElement: function () {}, HTMLInputElement: { prototype: {} }, addEventListener: () => {} };
  const missing = {};
  for (let i = 0; i < 60; i++) {
    const c = { ...base, ...missing }; c.window = c; c.self = c; c.globalThis = c; vm.createContext(c);
    try { vm.runInContext(src, c, { filename: 'agrologio.html' }); return (code) => vm.runInContext(code, c); }
    catch (e) { const m = /^(\w+) is not defined/.exec(e.message); if (!m) throw e; missing[m[1]] = S0; }
  }
  throw new Error('page script did not load');
}

const setData = (run, fields, entries) => run(`S.settings={...DEFAULT_SETTINGS,subsidy:{olive:0,vine:0}};
  S.fields=new Map(Object.entries(${JSON.stringify(fields)}));S.entries=new Map(Object.entries(${JSON.stringify(entries)}));S.extra=new Map();memo.clear();`);
const olive = (name) => ({ name, crop: 'olive', stremmata: 10, createdAt: 1 });

test('waiting kilos for a milling count only the harvest year being milled', () => {
  const run = load();
  setData(run, { A: olive('A'), B: olive('B') }, {
    old: { kind: 'work', fieldId: 'A', season: 2025, date: '2025-12-20', task: 'Συγκομιδή', kgFruit: 2000, lines: [] },
    a: { kind: 'work', fieldId: 'A', season: 2026, date: '2026-11-20', task: 'Συγκομιδή', kgFruit: 1000, lines: [] },
    b: { kind: 'work', fieldId: 'B', season: 2026, date: '2026-11-20', task: 'Συγκομιδή', kgFruit: 1000, lines: [] },
  });
  assert.strictEqual(run(`waitingKg('A','2026-11-22')`), 1000);
  assert.deepStrictEqual(JSON.parse(run(`JSON.stringify(jointShares(['A','B'],'2026-11-22').map(x=>x.share))`)), [0.5, 0.5]);
});

test('an income after the harvest does not start the next year', () => {
  const run = load();
  setData(run, { A: olive('A') }, {
    h: { kind: 'work', fieldId: 'A', season: 2026, date: '2026-12-10', task: 'Συγκομιδή', kgFruit: 500, harvestDone: true, lines: [] },
    i: { kind: 'income', fieldId: 'A', season: 2027, date: '2026-12-15', incomeKind: 'subsidy', amount: 300 },
  });
  assert.strictEqual(run(`gapAt('A','2026-12-20')?.y`), 2026);
  assert.strictEqual(run(`startInfo('A').state`), 'ready');
});

test('a farm-wide oil sale sees the same stock as the Overview (its year first, then older years)', () => {
  const run = load();
  setData(run, { A: olive('A'), B: olive('B') }, {
    mA: { kind: 'work', fieldId: 'A', season: 2025, date: '2025-12-01', task: 'Άλεση', kgOil: 200, storedKg: 200, lines: [] },
    mB: { kind: 'work', fieldId: 'B', season: 2026, date: '2026-12-01', task: 'Άλεση', kgOil: 200, storedKg: 200, lines: [] },
    sB: { kind: 'income', fieldId: 'B', season: 2026, date: '2026-12-05', incomeKind: 'oil', qty: 150, amount: 750 },
  });
  const left = JSON.parse(run(`JSON.stringify(oilLeftSeason(2026))`));
  assert.strictEqual(left.left, 250);
  assert.strictEqual(left.older, 200);
  run(`S.entries.set('f',{kind:'income',fieldId:FARM,season:2026,date:'2026-12-20',incomeKind:'oil',qty:100,amount:500});memo.clear()`);
  const stock = run(`stats().reduce((a,s)=>a+Math.max(0,s.oilStock||0),0)`);
  assert.strictEqual(Math.round(stock), 150);
  assert.strictEqual(JSON.parse(run(`JSON.stringify(oilLeftSeason(2026))`)).left, 150);
});

test('the log counts farm-wide sales only of the years in the filter', () => {
  const run = load();
  setData(run, { A: olive('A') }, {
    h: { kind: 'work', fieldId: 'A', season: 2026, date: '2026-11-20', task: 'Συγκομιδή', kgFruit: 500, harvestDone: true, lines: [] },
    f1: { kind: 'income', fieldId: '__farm', season: 2024, date: '2024-12-01', incomeKind: 'oil', qty: 100, amount: 500 },
    f2: { kind: 'income', fieldId: '__farm', season: 2026, date: '2026-12-01', incomeKind: 'oil', qty: 100, amount: 600 },
  });
  const sum = (season) => run(`logItems({field:'',season:'${season}',kind:'',task:'',cat:'',q:'',worker:''}).filter(x=>x.e.kind==='income').reduce((a,x)=>a+x.i*x.pf,0)`);
  assert.strictEqual(sum('closed'), 600);
  assert.strictEqual(sum('2024'), 500);
});

test('a subsidy for the whole farm is split per στρέμμα over the fields of that crop and year', () => {
  const run = load();
  setData(run, { A: olive('A'), B: { ...olive('B'), stremmata: 30 }, V: { name: 'V', crop: 'vine', stremmata: 5, createdAt: 1 } }, {
    a: { kind: 'work', fieldId: 'A', season: 2027, date: '2026-12-01', task: 'Κλάδεμα', lines: [] },
    b: { kind: 'work', fieldId: 'B', season: 2027, date: '2026-12-02', task: 'Κλάδεμα', lines: [] },
    s: { kind: 'income', fieldId: '__farm', season: 2027, date: '2026-12-20', incomeKind: 'subsidy', subCrop: 'olive', amount: 400 },
  });
  const st = JSON.parse(run(`JSON.stringify(stats().filter(s=>s.season===2027).map(s=>[s.fieldId,s.subsidy]))`));
  assert.deepStrictEqual(Object.fromEntries(st), { A: 100, B: 300, V: 0 });
  // Not a farm sale: it is not counted again in the farm total.
  assert.strictEqual(run(`[...S.entries.values()].filter(farmInc).length`), 0);
});

test('carrying olives to the mill soon after the harvest stays in that harvest year', () => {
  const run = load();
  setData(run, { A: olive('A') }, { h: { kind: 'work', fieldId: 'A', season: 2026, date: '2026-11-30', task: 'Συγκομιδή', kgFruit: 1000, harvestDone: true, lines: [] } });
  assert.strictEqual(run(`!!lateHarvestTask('Μεταφορά στο ελαιουργείο',gapAt('A','2026-12-05'),'2026-12-05')`), true);
  assert.strictEqual(run(`!!lateHarvestTask('Μεταφορά στο ελαιουργείο',gapAt('A','2027-02-05'),'2027-02-05')`), false);
  assert.strictEqual(run(`!!lateHarvestTask('Κλάδεμα',gapAt('A','2026-12-05'),'2026-12-05')`), false);
});

test('new στρέμματα from a KML: a wrong old measurement changes the old years too', () => {
  const run = load('2026-12-31');
  setData(run, { A: olive('A'), B: olive('B') }, {
    h: { kind: 'work', fieldId: 'A', season: 2025, date: '2025-12-10', task: 'Συγκομιδή', harvestDone: true, fieldStr: 10, lines: [] },
    d: { kind: 'farm', date: '2025-05-01', scope: 'all', alloc: [{ id: 'A', share: 0.5 }, { id: 'B', share: 0.5 }], lines: [{ cat: 'diesel', amount: 100 }] },
  });
  const r = JSON.parse(run(`JSON.stringify(areaChange('A',15,''))`));
  assert.deepStrictEqual(r.years, [2025]);
  assert.strictEqual(r.farm, 1);
  const h = r.ops.find((o) => o.id === 'h').data, d = r.ops.find((o) => o.id === 'd').data;
  assert.strictEqual(h.fieldStr, 15);
  run(`S.entries.set('d',${JSON.stringify(d)});S.fields.get('A').stremmata=15;memo.clear()`);
  assert.deepStrictEqual(JSON.parse(run(`JSON.stringify(farmTargets(S.entries.get('d')).map(t=>Math.round(t.share*100)))`)), [60, 40]);
});

test('new στρέμματα from a date: older years and costs keep the old size', () => {
  const run = load('2026-12-31');
  setData(run, { A: olive('A'), B: olive('B') }, {
    h: { kind: 'work', fieldId: 'A', season: 2025, date: '2025-12-10', task: 'Συγκομιδή', harvestDone: true, lines: [] },
    d: { kind: 'farm', date: '2025-05-01', scope: 'all', alloc: [{ id: 'A', share: 0.5 }, { id: 'B', share: 0.5 }], lines: [{ cat: 'diesel', amount: 100 }] },
    n: { kind: 'farm', date: '2026-03-01', scope: 'all', alloc: [{ id: 'A', share: 0.5 }, { id: 'B', share: 0.5 }], lines: [{ cat: 'diesel', amount: 100 }] },
  });
  const r = JSON.parse(run(`JSON.stringify(areaChange('A',15,'2026-01-15'))`));
  assert.deepStrictEqual(r.years, []);
  assert.deepStrictEqual(r.kept, [2025]);
  assert.strictEqual(r.farm, 1);
  assert.strictEqual(r.ops.find((o) => o.id === 'h').data.fieldStr, 10);
  assert.ok(!r.ops.some((o) => o.id === 'd'));
  assert.strictEqual(r.ops.find((o) => o.id === 'n').data.alloc[0].share, 0.75);
});

test('a bought neighbouring field merges: it closes on the date, its part of later shared costs moves, the price is a cost', () => {
  const run = load('2026-12-31');
  setData(run, { A: olive('A'), B: { ...olive('B'), stremmata: 5, kaek: '050011, 050012' }, C: olive('C') }, {
    b1: { kind: 'work', fieldId: 'B', season: 2026, date: '2026-02-01', task: 'Κλάδεμα', lines: [{ cat: 'labor', amount: 50 }] },
    n: { kind: 'farm', date: '2026-06-01', scope: 'all', alloc: [{ id: 'A', share: 0.4 }, { id: 'B', share: 0.2 }, { id: 'C', share: 0.4 }], lines: [{ cat: 'diesel', amount: 100 }] },
  });
  const a = JSON.parse(run(`JSON.stringify(areaApply('A',15,{from:'2026-03-01',how:'buy',amount:3000,merge:'B'}))`));
  assert.strictEqual(a.log.merged, 'B');
  assert.strictEqual(run(`kaeksJoin({kaeks:[{no:'050010',str:3}]},${JSON.stringify(a.log.kaeks)}).kaek`), '050010, 050011, 050012');
  const byId = Object.fromEntries(a.ops.filter((o) => o.id).map((o) => [o.id, o.data]));
  assert.deepStrictEqual(byId.n.alloc.map((t) => Math.round(t.share * 100) / 100), [0.6, 0, 0.4]);
  assert.strictEqual(byId.B.ended.into, 'A');
  const close = a.ops.find((o) => o.data?.task === 'Κλείσιμο χρονιάς').data;
  assert.strictEqual(close.fieldId, 'B');
  const buy = a.ops.find((o) => o.data?.task === 'Αγορά γης').data;
  assert.strictEqual(buy.lines[0].amount, 3000);
  run(`for(const o of ${JSON.stringify(a.ops)}){const id=o.id||entryId();(o.c==='fields'?S.fields:S.entries).set(id,o.data)}S.fields.get('A').stremmata=15;memo.clear()`);
  assert.strictEqual(run(`rentNow(S.fields.get('B'))?.ended`), true);
  assert.strictEqual(run(`stats().filter(s=>s.fieldId==='B').map(s=>s.season).join()`), '2026');
  assert.strictEqual(run(`Math.round(stats().find(s=>s.fieldId==='A'&&s.season===2026).byCat.land)`), 3000);
});

test('tree count: estimate from planting distances and where the number came from', () => {
  const run = load('2026-12-31');
  assert.deepStrictEqual(JSON.parse(run(`JSON.stringify(plantsFromDist(2.4,1.2,3,12))`)).n, 4042);
  assert.strictEqual(JSON.parse(run(`JSON.stringify(plantsFromDist(6,6,0,10))`)).n, 278);
  assert.strictEqual(JSON.parse(run(`JSON.stringify(plantsFromDist(0,6,0,10))`)).n, 0);
  assert.strictEqual(run(`plantsSrcTxt({plants:179,plantsSrc:{how:'map',n:179,date:'2026-12-31'}})`), 'σημάδεμα στον χάρτη, 31/12/2026');
  // Changed by hand later: the old source no longer applies.
  assert.strictEqual(run(`plantsSrcTxt({plants:185,plantsSrc:{how:'map',n:179,date:'2026-12-31'}})`), '');
  assert.strictEqual(run(`inPoly([0.5,0.5],[[0,0],[1,0],[1,1],[0,1]])`), true);
  assert.strictEqual(run(`inPoly([1.5,0.5],[[0,0],[1,0],[1,1],[0,1]])`), false);
});

test('«Ενώθηκε με» offers the field next door: shapes that touch are 0 m apart', () => {
  const run = load('2026-12-31');
  const sq = (x) => JSON.stringify([[x, 38], [x + 0.001, 38], [x + 0.001, 38.001], [x, 38.001]]);
  assert.ok(run(`shapeGap(${sq(22)},${sq(22.001)})`) < 0.01);
  assert.ok(Math.abs(run(`shapeGap(${sq(22)},${sq(22.002)})`) - 87.8) < 1);
});
