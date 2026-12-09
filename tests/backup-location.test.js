// Πού μένουν τα αντίγραφα ασφαλείας: Έγγραφα\Business Tools\Agrologio\Αντίγραφα, με μεταφορά από τον παλιό φάκελο.
// Κανένα αρχείο δεν χάνεται: ο παλιός φάκελος σβήνεται μόνο αφού αντιγραφούν και ελεγχθούν όλα.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resolveBackupDir } = require('../backup-location');

const sandbox = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-location-'));
  const userData = path.join(root, 'AppData', 'Αγρολόγιο'), documents = path.join(root, 'Documents');
  fs.mkdirSync(userData, { recursive: true }); fs.mkdirSync(documents, { recursive: true });
  const legacy = path.join(userData, 'backups');
  const target = path.join(documents, 'Business Tools', 'Agrologio', 'Αντίγραφα');
  const put = (dir, name, text, when) => {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, name);
    fs.writeFileSync(file, text);
    if (when) fs.utimesSync(file, when, when);
    return file;
  };
  const logs = [];
  const resolve = (extra = {}) => resolveBackupDir({ userData, documents, log: (...a) => logs.push(a.join(' ')), ...extra });
  return { root, userData, documents, legacy, target, put, resolve, logs };
};

test('πρώτη εγκατάσταση: ο φάκελος φτιάχνεται στα Έγγραφα και δεν μένει τίποτα στο AppData', () => {
  const s = sandbox();
  assert.strictEqual(s.resolve(), s.target);
  assert.ok(fs.statSync(s.target).isDirectory());
  assert.ok(!fs.existsSync(s.legacy), 'δεν έπρεπε να φτιαχτεί ο παλιός φάκελος');
});

test('μεταφέρει τα αντίγραφα με το περιεχόμενο και την ώρα τους και σβήνει τον παλιό φάκελο', () => {
  const s = sandbox();
  const old = new Date('2026-11-20T08:30:00Z'), recent = new Date('2026-12-07T21:00:00Z');
  s.put(s.legacy, 'ημερήσιο-2026-11-20.sqlite', 'παλιό', old);
  s.put(s.legacy, 'ημερήσιο-2026-12-07.sqlite', 'νεότερο', recent);
  s.put(s.legacy, 'φωτογραφίες.photos', 'φωτό', recent);
  assert.strictEqual(s.resolve(), s.target);
  assert.deepStrictEqual(fs.readdirSync(s.target).sort(), ['ημερήσιο-2026-11-20.sqlite', 'ημερήσιο-2026-12-07.sqlite', 'φωτογραφίες.photos']);
  assert.strictEqual(fs.readFileSync(path.join(s.target, 'ημερήσιο-2026-12-07.sqlite'), 'utf8'), 'νεότερο');
  // Η ώρα μένει: από αυτήν βρίσκεται το «νεότερο αντίγραφο» στην επαναφορά.
  assert.ok(Math.abs(fs.statSync(path.join(s.target, 'ημερήσιο-2026-11-20.sqlite')).mtimeMs - old.getTime()) < 2000);
  assert.ok(!fs.existsSync(s.legacy), 'ο παλιός φάκελος έπρεπε να φύγει');
});

test('με --user-data-dir (δοκιμές) τα αντίγραφα μένουν στο userData και τα Έγγραφα δεν αγγίζονται', () => {
  const s = sandbox();
  s.put(s.legacy, 'ημερήσιο-2026-12-07.sqlite', 'x');
  assert.strictEqual(s.resolve({ keepInUserData: true }), s.legacy);
  assert.deepStrictEqual(fs.readdirSync(s.documents), []);
  assert.deepStrictEqual(fs.readdirSync(s.legacy), ['ημερήσιο-2026-12-07.sqlite']);
});

test('αν τα Έγγραφα δεν υπάρχουν ή δεν γράφονται, συνεχίζει με τον παλιό φάκελο και δεν χάνεται τίποτα', () => {
  const s = sandbox();
  s.put(s.legacy, 'ημερήσιο-2026-12-07.sqlite', 'x');
  fs.writeFileSync(path.join(s.documents, 'Business Tools'), 'αρχείο στη θέση του φακέλου');
  assert.strictEqual(s.resolve(), s.legacy);
  assert.deepStrictEqual(fs.readdirSync(s.legacy), ['ημερήσιο-2026-12-07.sqlite']);
  assert.ok(s.logs.length > 0, 'η αποτυχία έπρεπε να γραφτεί στο log');
  assert.strictEqual(s.resolve({ documents: null }), s.legacy, 'χωρίς φάκελο Εγγράφων');
});

test('αν κάποιο αρχείο δεν αντιγράφεται, δεν σβήνεται τίποτα και μένει ο παλιός φάκελος', () => {
  const s = sandbox();
  s.put(s.legacy, 'ημερήσιο-2026-11-20.sqlite', 'α');
  s.put(s.legacy, 'ημερήσιο-2026-12-07.sqlite', 'β');
  // Στη θέση του προσωρινού αρχείου υπάρχει φάκελος: η αντιγραφή του δεύτερου αρχείου αποτυγχάνει.
  fs.mkdirSync(path.join(s.target, 'ημερήσιο-2026-12-07.sqlite.tmp'), { recursive: true });
  assert.strictEqual(s.resolve(), s.legacy);
  assert.deepStrictEqual(fs.readdirSync(s.legacy).sort(), ['ημερήσιο-2026-11-20.sqlite', 'ημερήσιο-2026-12-07.sqlite']);
  assert.strictEqual(fs.readFileSync(path.join(s.legacy, 'ημερήσιο-2026-12-07.sqlite'), 'utf8'), 'β');
});

test('διακοπή στη μέση: η επόμενη εκκίνηση ολοκληρώνει τη μεταφορά χωρίς διπλά αρχεία', () => {
  const s = sandbox();
  const when = new Date('2026-12-01T10:00:00Z');
  s.put(s.legacy, 'α.sqlite', 'ένα', when);
  s.put(s.legacy, 'β.sqlite', 'δύο', when);
  s.put(s.target, 'α.sqlite', 'ένα', when); // είχε ήδη αντιγραφεί
  assert.strictEqual(s.resolve(), s.target);
  assert.deepStrictEqual(fs.readdirSync(s.target).sort(), ['α.sqlite', 'β.sqlite']);
  assert.ok(!fs.existsSync(s.legacy));
  assert.strictEqual(s.resolve(), s.target, 'δεύτερη εκκίνηση');
});

test('αρχείο με ίδιο όνομα αλλά άλλο περιεχόμενο στον νέο φάκελο: κρατούνται και τα δύο', () => {
  const s = sandbox();
  s.put(s.legacy, 'ημερήσιο-2026-12-07.sqlite', 'από τον παλιό φάκελο');
  s.put(s.target, 'ημερήσιο-2026-12-07.sqlite', 'ήδη στα Έγγραφα');
  assert.strictEqual(s.resolve(), s.target);
  const texts = fs.readdirSync(s.target).map((f) => fs.readFileSync(path.join(s.target, f), 'utf8')).sort();
  assert.deepStrictEqual(texts, ['από τον παλιό φάκελο', 'ήδη στα Έγγραφα'].sort());
  assert.ok(!fs.existsSync(s.legacy));
});

test('ο παλιός φάκελος με υποφάκελο που δεν είναι δικός μας δεν σβήνεται', () => {
  const s = sandbox();
  s.put(s.legacy, 'ημερήσιο-2026-12-07.sqlite', 'x');
  s.put(path.join(s.legacy, 'δικά-μου'), 'σημειώσεις.txt', 'y');
  assert.strictEqual(s.resolve(), s.target);
  assert.ok(fs.existsSync(path.join(s.legacy, 'δικά-μου', 'σημειώσεις.txt')));
  assert.deepStrictEqual(fs.readdirSync(s.target), ['ημερήσιο-2026-12-07.sqlite']);
});

test('Έγγραφα στο OneDrive: τα αντίγραφα μένουν στο userData', () => {
  const s = sandbox();
  assert.strictEqual(s.resolve({ cloudRoots: [s.root] }), s.legacy);
  assert.ok(fs.statSync(s.legacy).isDirectory());
  assert.ok(!fs.existsSync(s.target), 'δεν έπρεπε να φτιαχτεί φάκελος στα Έγγραφα');
});

test('Έγγραφα στο OneDrive: όσα είχαν πάει στα Έγγραφα γυρίζουν πίσω με την ώρα τους', () => {
  const s = sandbox();
  const when = new Date('2026-12-08T10:00:00Z');
  s.put(s.target, 'katastixo-before-0.14.2-from-0.14.1.sqlite', 'πριν', when);
  s.put(s.target, 'ημερήσιο-2026-12-08.sqlite', 'σήμερα', when);
  s.put(s.legacy, 'ημερήσιο-2026-12-08.sqlite', 'άλλο', new Date('2026-12-01T10:00:00Z'));
  assert.strictEqual(s.resolve({ cloudRoots: [path.join(s.root, 'x'), s.documents] }), s.legacy);
  const names = fs.readdirSync(s.legacy).sort();
  assert.strictEqual(names.length, 3, names.join());
  assert.strictEqual(fs.readFileSync(path.join(s.legacy, 'katastixo-before-0.14.2-from-0.14.1.sqlite'), 'utf8'), 'πριν');
  assert.ok(Math.abs(fs.statSync(path.join(s.legacy, 'katastixo-before-0.14.2-from-0.14.1.sqlite')).mtimeMs - when.getTime()) < 2000);
  assert.ok(!fs.existsSync(s.target), 'ο φάκελος στα Έγγραφα έπρεπε να αδειάσει');
});

test('Έγγραφα εκτός OneDrive: ένας φάκελος με παρόμοιο όνομα δεν μετράει ως OneDrive', () => {
  const s = sandbox();
  assert.strictEqual(s.resolve({ cloudRoots: [path.join(s.root, 'Docu')] }), s.target);
});
