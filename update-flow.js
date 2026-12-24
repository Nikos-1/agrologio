// Πότε εγκαθίσταται μια ενημέρωση και τι βλέπει ο χρήστης στο μεταξύ. Χωρίς Electron: όλα τα
// εξωτερικά (updater, παράθυρο, εφαρμογή) δίνονται από έξω, ώστε να δοκιμάζονται με node:test.
const ARGS = ['--updated', '/S'];
// Πόσο μετράει η ερώτηση τερματισμού των Windows όταν δεν ακολουθεί τερματισμός (ακυρώθηκε).
const SHUTDOWN_ASKED_MS = 30000;

function createUpdateFlow({ updater, openWindow, ui, log, now = Date.now }) {
  let status = 'none', version = null, percent = 0, collapsed = false, installer = null, sha512 = null;
  let session = null;      // ένα κλείσιμο ή «Εγκατάσταση τώρα» σε εξέλιξη
  let leaving = false;     // η εφαρμογή κλείνει με δική μας εντολή: κανένα κλείσιμο δεν κρατιέται πια
  let sessionEnded = false, shutdownAskedAt = -Infinity, saveFailed = false;
  const shuttingDown = () => sessionEnded || now() - shutdownAskedAt < SHUTDOWN_ASKED_MS;

  const state = () => ({ status, version, percent, collapsed });
  const changed = () => ui.notify(state());
  const message = (s, phase) => ({ phase, version, percent, relaunch: s.relaunch });
  const tell = (s, msg) => { try { s.win.send(msg); return true; } catch (e) { log('update window', e.message); return false; } };
  const quit = () => { leaving = true; ui.quit(); };
  const bringBack = (s) => { tell(s, message(s, 'cancelled')); session = null; ui.showApp(); changed(); };

  // Τα στοιχεία γράφονται στον δίσκο πριν από κάθε εγκατάσταση. Αν δεν γράφονται, δεν εγκαθίσταται τίποτα
  // και η εφαρμογή ξαναφαίνεται· το επόμενο κλείσιμο περνά κανονικά, για να μη μείνει ο χρήστης κλειδωμένος.
  function saved(s) {
    try { ui.beforeInstall(); return true; } catch (e) { log('update save failed', e.message); saveFailed = true; bringBack(s); return false; }
  }
  // Ο εγκαταστάτης του electron-updater, αθόρυβα, όπως γινόταν πριν: όταν δεν υπάρχει δικό μας παράθυρο.
  // Αν δεν ξεκινήσει, το electron-updater το λέει αμέσως με «error» και αφήνει την εφαρμογή ανοιχτή, δηλαδή κρυφή:
  // μετά το «Εγκατάσταση τώρα» την ξαναδείχνουμε, αλλιώς την κλείνουμε εμείς.
  function silentInstall(s) {
    s.handedOver = true;
    let failed = false;
    const note = () => { failed = true; };
    updater.once('error', note);
    updater.quitAndInstall(true, s.relaunch);
    updater.removeListener('error', note);
    if (failed && s.relaunch) return bringBack(s);
    quit();
  }

  const installMessage = (s) => ({ ...message(s, 'install'), installer, ...(sha512 ? { sha512 } : {}), args: s.relaunch ? [...ARGS, '--force-run'] : [...ARGS] });
  function handOver(s) {
    if (!saved(s)) return;
    if (!tell(s, installMessage(s))) { tell(s, message(s, 'cancelled')); return silentInstall(s); }
    s.handedOver = true; s.windowInstalls = true; quit();
  }
  function downloadFailed(s) {
    if (s.relaunch) return bringBack(s);
    tell(s, message(s, 'failed')); s.handedOver = true; quit();
  }
  function noWindow(s) {
    if (status === 'ready') { if (saved(s)) silentInstall(s); return; }
    // Με «Εγκατάσταση τώρα» η εφαρμογή δεν εξαφανίζεται χωρίς εξήγηση: ξαναφαίνεται και κατεβάζει.
    if (s.relaunch) { session = null; ui.showApp(); return changed(); }
    s.handedOver = true; quit();
  }

  function start(relaunch) {
    const s = session = { relaunch, shown: false, handedOver: false, win: null };
    ui.hideApp();
    s.win = openWindow(message(s, status === 'ready' ? 'install' : 'download'));
    s.win.shown.then((ok) => {
      if (session !== s || s.handedOver) return;
      if (!ok) return noWindow(s);
      s.shown = true;
      if (status === 'ready') handOver(s);
      else if (status === 'failed') downloadFailed(s);
      else tell(s, message(s, 'download'));
    });
    s.win.closed.then((how) => {
      if (session !== s || s.handedOver) return;
      // Ένα παράθυρο που δεν εμφανίστηκε ποτέ το χειρίζεται το «shown».
      if (how !== 'cancel' && !s.shown) return;
      session = null;
      // Μετά το «Εγκατάσταση τώρα» το πρόγραμμα δεν χάνεται: «Ακύρωση» (ή παράθυρο που χάθηκε) το ξαναφέρνει.
      if (s.relaunch) { ui.showApp(); return changed(); }
      quit();
    });
  }

  const pending = () => status === 'downloading' || status === 'ready';
  const mayStart = () => pending() && !session && !leaving && !shuttingDown();

  updater.on('update-available', (info) => {
    if (status === 'ready' && info.version === version) return;
    if (info.version !== version) collapsed = false;
    status = 'downloading'; version = info.version; percent = 0; installer = null; sha512 = null; changed();
  });
  updater.on('download-progress', (p) => {
    if (status !== 'downloading') return;
    const now = Math.max(0, Math.min(100, Math.floor(p.percent)));
    if (now === percent) return;
    percent = now; changed();
    if (session && session.shown) tell(session, message(session, 'download'));
  });
  updater.on('update-downloaded', (info) => {
    status = 'ready'; version = info.version; percent = 100; installer = info.downloadedFile;
    // Το hash από το latest.yml: το παράθυρο το ξαναελέγχει ακριβώς πριν τρέξει τον εγκαταστάτη (με δικαιώματα διαχειριστή).
    sha512 = (info.files || []).find((f) => /\.exe$/i.test(f.url || ''))?.sha512 || info.sha512 || null; changed();
    if (session && session.shown && !session.handedOver) handOver(session);
  });
  updater.on('error', () => {
    // Ένας έλεγχος που απέτυχε (π.χ. χωρίς διαδίκτυο) δεν πειράζει μια ενημέρωση που δεν κατεβαίνει τώρα.
    if (status !== 'downloading') return;
    status = 'failed'; changed();
    if (session && session.shown && !session.handedOver) downloadFailed(session);
  });

  return {
    state,
    later() { collapsed = true; changed(); },
    show() { collapsed = false; changed(); },
    // Το κλικ δείχνει ότι ο χρήστης είναι ακόμα εδώ: μια ερώτηση τερματισμού που έμεινε πίσω δεν μετράει.
    installNow() { shutdownAskedAt = -Infinity; if (mayStart()) start(true); },
    // true: το κλείσιμο το αναλαμβάνει η ενημέρωση και ο καλών πρέπει να το ακυρώσει.
    holdClose() {
      if (!mayStart() || saveFailed) return false;
      start(false); return true;
    },
    // Ο χρήστης ξανάνοιξε την εφαρμογή όσο έτρεχε η ενημέρωση. true: το ανέλαβε η ενημέρωση.
    reopen() {
      if (!session) return false;
      if (!session.handedOver) { bringBack(session); return true; }
      if (!session.windowInstalls) return false;
      // Η εφαρμογή ήδη κλείνει για την εγκατάσταση: το παράθυρο θα την ανοίξει ξανά μόλις τελειώσει.
      session.relaunch = true;
      tell(session, installMessage(session));
      return true;
    },
    // Τερματισμός ή αποσύνδεση των Windows. «final» false: τα Windows ακόμα ρωτούν και μπορεί να ακυρωθεί.
    systemShutdown(final) {
      if (final) sessionEnded = true; else shutdownAskedAt = now();
      const s = session;
      if (!s || s.handedOver) return;
      tell(s, message(s, 'cancelled'));
      session = null;
      if (s.relaunch) { ui.showApp(); return changed(); }
      quit();
    },
  };
}

module.exports = { createUpdateFlow };
