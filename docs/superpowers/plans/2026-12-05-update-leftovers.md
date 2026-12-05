# Ενημερώσεις: τα θέματα που έμειναν — πλάνο υλοποίησης

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Να κλείσουν τα 9 θέματα των ενημερώσεων και να βγει η έκδοση 0.14.0.

**Architecture:** Η λογική μένει στο `update-flow.js`, η εκκίνηση του παραθύρου και τα αρχεία του στο `update-helper.js`, η συμπεριφορά του παραθύρου στο `update-window.ps1`. Το `main.js` μόνο συνδέει.

**Tech Stack:** Electron 45.6.0, electron-updater 6.8.12, Windows PowerShell 5.1, `node:test`. Καμία νέα βιβλιοθήκη.

**Spec:** `docs/superpowers/specs/2026-12-05-update-leftovers-design.md`

## Global Constraints

- Όλα τα κείμενα στα ελληνικά· ημερομηνίες ΗΗ/ΜΜ/ΕΕΕΕ, ώρα 24ωρη.
- Όλη η σελίδα είναι το `web/agrologio.html`· το `app/` δεν αλλάζει με το χέρι.
- Μια ενημέρωση δεν χάνει ποτέ το `katastixo.sqlite`.
- Public repo: ποτέ `seed.json` ή `*.sqlite`.
- Ποτέ εγκατάσταση σε τερματισμό των Windows. Ποτέ κρυμμένη εφαρμογή που μένει ανοιχτή.
- Merge και release 0.14.0 μόνο αφού περάσουν οι έλεγχοι σε Windows και ο τελικός έλεγχος (εντολή ιδιοκτήτη 05/12/2026).

## Review Focus

1. Ξεχασμένο `installing.json` (κόπηκε το ρεύμα, σκοτώθηκε το παράθυρο) → το πρόγραμμα ανοίγει κανονικά (Task 2).
2. Η νέα έκδοση που ανοίγει ο ίδιος ο εγκαταστάτης όσο υπάρχει ακόμα το σημάδι → ανοίγει, δεν κλείνει (Task 2, 3).
3. Τερματισμός των Windows όσο το παράθυρο περιμένει να κλείσει η εφαρμογή → δεν ξεκινά εγκαταστάτης (Task 3).
4. Αποτυχία εγκατάστασης μετά από απλό κλείσιμο → το πρόγραμμα **δεν** ξανανοίγει μόνο του (Task 3).
5. Αναβάθμιση από τη δημοσιευμένη 0.13.1, και με «Αργότερα» και με «Επανεκκίνηση τώρα» → νέα έκδοση, τα στοιχεία στη θέση τους (Task 5).

---

### Task 1: Λογική (`update-flow.js`)

**Files:** Modify `update-flow.js`, `tests/update-flow.test.js`.

**Interfaces — Produces:** `createUpdateFlow({ updater, openWindow, ui, log, now = Date.now })`· `flow.systemShutdown(final)`· `flow.reopen(): boolean` (true και μετά την παράδοση στο παράθυρο).

- [ ] **Step 1: Δοκιμές:** `cancel after install now brings the app back`, `a window lost after install now brings the app back`, `a silent installer that does not start after install now brings the app back` (στο απλό κλείσιμο μένει `quit`), `reopen after the handover asks the window to open the app again` (νέο μήνυμα `install` με `relaunch: true`, `--force-run`), `a shutdown question that was cancelled stops counting after 30 seconds`, `install now works at once after a cancelled shutdown`, `session end is final`, `a shutdown question while install now waits brings the app back`.
- [ ] **Step 2:** `node --test tests/update-flow.test.js` → FAIL στις νέες.
- [ ] **Step 3:** Υλοποίηση.
- [ ] **Step 4:** Ίδια εντολή → PASS.
- [ ] **Step 5:** Commit.

### Task 2: Εκκίνηση παραθύρου και αρχεία (`update-helper.js`)

**Files:** Modify `update-helper.js`, `tests/update-helper.test.js`.

**Interfaces — Produces:** `openUpdateWindow(status, { appName, appPath, dir, pid, scriptSource, spawn, platform, log, timeoutMs = 30000 })` (περνά `-AppPath`)· `openedDuringInstall(dir, version, now = Date.now()): boolean` (σημάδι `installing.json` = `{ "version": … }`, ισχύει 30000 ms από το mtime του· όταν true γράφει `reopen`).

- [ ] **Step 1: Δοκιμές:** περνά `-AppPath`· γράφει στο log χρόνο εμφάνισης και χρόνο λήξης· σβήνει `status-*`, `shown-*` παλιότερα της ώρας και κρατά τα φρέσκα· κόβει `update-window.log` πάνω από 256 KB κρατώντας το τέλος· `openedDuringInstall`: φρέσκο σημάδι άλλης έκδοσης → true + `reopen`· ίδια έκδοση, μπαγιάτικο, λείπει, χαλασμένο → false.
- [ ] **Step 2:** `node --test tests/update-helper.test.js` → FAIL.
- [ ] **Step 3:** Υλοποίηση.
- [ ] **Step 4:** PASS. **Step 5:** Commit.

### Task 3: Το παράθυρο (`update-window.ps1`)

**Files:** Modify `update-window.ps1`, `tests/update-window.win.test.js`.

**Συμπεριφορά:** νέα παράμετρος `-AppPath`. Λήψη με `relaunch`: κουμπί «Ακύρωση». Πριν τον εγκαταστάτη: έλεγχος τερματισμού, σημάδι `installing.json`, σβήσιμο παλιού `reopen`. Όσο τρέχει: ανανέωση σημαδιού· αν φανεί `reopen`, η σημείωση λέει ότι θα ανοίξει ξανά. Επιτυχία με `reopen` και χωρίς `--force-run` → ανοίγει το πρόγραμμα. Αποτυχία με `relaunch` ή `reopen` και χωρίς ζωντανή εφαρμογή → ανοίγει το πρόγραμμα και το λέει. `FormClosing` με `WindowsShutDown` → από εκεί και πέρα κανένας εγκαταστάτης.

- [ ] **Step 1: Δοκιμές (Windows):** `after install now the download button says «Ακύρωση»`, `a failed installer after install now opens the app again`, `a failed installer after a plain close does not open the app`, `opening the program during the install opens it when the install ends`, `no installer starts once Windows asks the window to close`. Η υπάρχουσα επιτυχημένη δοκιμή απαιτεί: κανένα «shutdown check» στο log, σημάδι σβησμένο.
- [ ] **Step 2:** Υλοποίηση. (Τοπικά παραλείπονται: τρέχουν στο CI. Για να φανεί RED, πρώτα push μόνο των δοκιμών δεν γίνεται· σημειώνεται στο ledger.)
- [ ] **Step 3:** Commit.

### Task 4: Σύνδεση και καθάρισμα (`main.js`, `build-app.js`, `README.md`)

- [ ] `appPath: process.execPath`, `log` στο παράθυρο· `query-session-end` → `systemShutdown(false)`, `session-end` → `systemShutdown(true)`· στην εκκίνηση, μετά το single instance lock, `openedDuringInstall` → `app.quit()`.
- [ ] Αφαίρεση `moveLocalChoices`, `moving`, `blank.html`.
- [ ] README. Έλεγχος: `node build-app.js`, `check-page.js --all`, `page-update.electron.js`, πακεταρισμένο Linux + `first-run`.
- [ ] Commit.

### Task 5: Δοκιμή σε Windows (`tests/update-e2e.js`, `pr-build.yml`) και έκδοση

- [ ] `run <παλιά> <νέα> [<δημοσιευμένη>]`· `killApp` κλείνει και εγκαταστάτες και παράθυρα.
- [ ] Νέα σενάρια: «Ακύρωση μετά το Εγκατάσταση τώρα», «άνοιγμα την ώρα της εγκατάστασης», «από τη δημοσιευμένη: Αργότερα και κλείσιμο», «από τη δημοσιευμένη: Επανεκκίνηση τώρα» (αλλαγή `resources/app-update.yml`, κουμπί του παλιού διαλόγου με UI Automation).
- [ ] CI: λήψη του installer της τελευταίας έκδοσης με `gh release download`.
- [ ] `npm version 0.14.0 --no-git-tag-version`.
- [ ] Commit, push, CI πράσινο.
