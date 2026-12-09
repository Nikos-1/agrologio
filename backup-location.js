// Πού μένουν τα αντίγραφα ασφαλείας: Έγγραφα\Business Tools\Agrologio\Αντίγραφα (πριν: <userData>\backups).
// Ο παλιός φάκελος μεταφέρεται στην πρώτη χρήση. Ο παλιός φάκελος είναι η πηγή μέχρι να αντιγραφούν και να ελεγχθούν
// όλα τα αρχεία· μόνο τότε σβήνονται τα παλιά. Αν κάτι αποτύχει, το πρόγραμμα συνεχίζει με τον παλιό φάκελο και
// ξαναδοκιμάζει στην επόμενη εκκίνηση: ποτέ δεν μένει χωρίς αντίγραφα και ποτέ δεν χάνεται αρχείο.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const SUBFOLDERS = ['Business Tools', 'Agrologio', 'Αντίγραφα'];

// Το ίδιο αρχείο: ίδιο μέγεθος και ίδια ώρα (η αντιγραφή διατηρεί την ώρα).
function sameFile(a, b) {
  try {
    const x = fs.statSync(a), y = fs.statSync(b);
    return x.isFile() && y.isFile() && x.size === y.size && Math.abs(x.mtimeMs - y.mtimeMs) < 2000;
  } catch { return false; }
}

// Όνομα που δεν υπάρχει ακόμα, όταν στον νέο φάκελο υπάρχει άλλο αρχείο με το ίδιο: κρατούνται και τα δύο.
function freeName(dir, name) {
  const ext = path.extname(name), stem = name.slice(0, name.length - ext.length);
  for (let i = 1; ; i++) {
    const candidate = path.join(dir, `${stem} (από τον παλιό φάκελο${i > 1 ? ' ' + i : ''})${ext}`);
    if (!fs.existsSync(candidate)) return candidate;
  }
}

// true: δεν έμεινε τίποτα στον παλιό φάκελο που να χρειάζεται (ή δεν υπήρχε). false: κάτι δεν αντιγράφηκε, τίποτα δεν σβήστηκε.
function migrate(legacy, target, log) {
  let entries;
  try { entries = fs.readdirSync(legacy, { withFileTypes: true }); }
  catch (e) { if (e.code === 'ENOENT') return true; log('backups: δεν διαβάζεται ο παλιός φάκελος', e.code || e.message); return false; }
  const copied = [];
  try {
    for (const entry of entries) {
      if (!entry.isFile()) continue; // υποφάκελοι: δεν είναι δικοί μας, δεν τους αγγίζουμε
      const src = path.join(legacy, entry.name);
      let dest = path.join(target, entry.name);
      if (fs.existsSync(dest)) {
        if (sameFile(src, dest)) { copied.push(src); continue; } // αντιγράφηκε σε προηγούμενη εκκίνηση
        dest = freeName(target, entry.name);
      }
      const tmp = dest + '.tmp';
      const st = fs.statSync(src);
      fs.copyFileSync(src, tmp);
      fs.utimesSync(tmp, st.atime, st.mtime);
      if (fs.statSync(tmp).size !== st.size) throw new Error('άλλο μέγεθος μετά την αντιγραφή: ' + entry.name);
      fs.renameSync(tmp, dest);
      copied.push(src);
    }
  } catch (e) {
    log('backups: η μεταφορά θα ξαναδοκιμαστεί στην επόμενη εκκίνηση', e.code || e.message);
    return false;
  }
  for (const src of copied) { try { fs.rmSync(src, { force: true }); } catch (e) { log('backups: δεν σβήστηκε το παλιό', path.basename(src), e.code || e.message); } }
  try { fs.rmdirSync(legacy); } catch { /* έχει ακόμα κάτι, δεν είναι άδειος */ }
  return true;
}

// true όταν ο φάκελος είναι μέσα σε έναν από τους φακέλους του OneDrive (π.χ. Έγγραφα με «Αντίγραφο ασφαλείας φακέλων»).
function insideAny(dir, roots) {
  const norm = p => path.resolve(p).replace(/[\\/]+$/, '').toLowerCase();
  const d = norm(dir);
  return roots.filter(Boolean).some(r => { const x = norm(r); return d === x || d.startsWith(x + path.sep) || d.startsWith(x + '/') || d.startsWith(x + '\\'); });
}

// cloudRoots: οι φάκελοι του OneDrive. Αν τα Έγγραφα συγχρονίζονται, τα αντίγραφα μένουν στο <userData>\backups:
// αλλιώς ανεβαίνουν δύο φορές (υπάρχει ήδη το ημερήσιο αντίγραφο στο OneDrive) και, όταν είναι «μόνο online»,
// δεν ανοίγουν χωρίς ίντερνετ τη στιγμή που χρειάζονται. Όσα είχαν ήδη πάει στα Έγγραφα γυρίζουν πίσω με τον ίδιο έλεγχο.
function resolveBackupDir({ userData, documents, keepInUserData = false, cloudRoots = [], log = () => {} }) {
  const legacy = path.join(userData, 'backups');
  const keepLegacy = () => { fs.mkdirSync(legacy, { recursive: true }); return legacy; };
  if (keepInUserData || !documents) return keepLegacy();
  const target = path.join(documents, ...SUBFOLDERS);
  if (insideAny(documents, cloudRoots)) {
    keepLegacy();
    if (!fs.existsSync(target)) return legacy;
    log('backups: τα Έγγραφα είναι στο OneDrive, τα αντίγραφα γυρίζουν στο', legacy);
    // Αν η επιστροφή δεν ολοκληρωθεί, όλα μένουν στα Έγγραφα (εκεί είναι πλήρη) και ξαναδοκιμάζει στην επόμενη εκκίνηση.
    return migrate(target, legacy, log) ? legacy : target;
  }
  try { fs.mkdirSync(target, { recursive: true }); }
  catch (e) { log('backups: δεν φτιάχνεται ο φάκελος στα Έγγραφα, μένουν στον παλιό', e.code || e.message); return keepLegacy(); }
  return migrate(legacy, target, log) ? target : keepLegacy();
}

module.exports = { resolveBackupDir, insideAny, SUBFOLDERS };
