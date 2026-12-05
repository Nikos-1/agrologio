# Ενημερώσεις μέσα στο Αγρολόγιο — πλάνο υλοποίησης

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Μήνυμα ενημέρωσης μέσα στην εφαρμογή, εγκατάσταση όταν επιλέξει ο χρήστης, και δικό μας παράθυρο «Γίνεται ενημέρωση» στο κλείσιμο.

**Architecture:** Η λογική βρίσκεται στο `update-flow.js` (χωρίς Electron, δοκιμάζεται με `node:test`). Το παράθυρο είναι ένα script PowerShell/WinForms (`update-window.ps1`), ένα και για τις δύο φάσεις: όσο η εφαρμογή κατεβάζει, διαβάζει το ποσοστό από αρχείο κατάστασης· μετά τρέχει τον installer αφού κλείσει η εφαρμογή. Το ίδιο script θα χρησιμοποιηθεί αργότερα και στις άλλες τρεις εφαρμογές Windows.

**Tech Stack:** Electron 45.6.0, electron-updater 6.8.12, Windows PowerShell 5.1, `node:test`. Καμία νέα βιβλιοθήκη.

**Spec:** `docs/superpowers/specs/2026-12-05-in-app-updates-design.md`

## Global Constraints

- Όλα τα κείμενα στα ελληνικά, ακριβώς όπως στο spec· ημερομηνίες ΗΗ/ΜΜ/ΕΕΕΕ, ώρα 24ωρη.
- Όλη η σελίδα είναι το `web/agrologio.html`· το `app/` δεν αλλάζει με το χέρι. Χωρίς inline event handlers και εξωτερικά αρχεία.
- Μετά από αλλαγή στη σελίδα: `node .claude/hooks/check-page.js --all`.
- Μια ενημέρωση δεν χάνει ποτέ το `katastixo.sqlite`.
- Public repo: ποτέ `seed.json` ή `*.sqlite`.
- Δεν αλλάζει το `version` και δεν βγαίνει release χωρίς ρητό «ναι». Merge μόνο με ρητό «ναι».
- Κάθε νέο αρχείο που φορτώνει το `main.js` μπαίνει στο `build.files` του `package.json`.

## Review Focus

1. Ο χρήστης ξανανοίγει την εφαρμογή ενώ το παράθυρο περιμένει τη λήψη → η εφαρμογή εμφανίζεται ξανά, το παράθυρο κλείνει, η λήψη συνεχίζει (Task 1).
2. PowerShell μπλοκαρισμένο ή αργό → σε 15 δευτερόλεπτα εφεδρικός δρόμος· ποτέ κρυμμένη εφαρμογή που μένει ανοιχτή (Task 1, 2).
3. Τερματισμός ή αποσύνδεση των Windows με έτοιμη ενημέρωση → κανονικό κλείσιμο, καμία εγκατάσταση (Task 1).
4. Φάκελος με ελληνικά, κενό και απόστροφο (`Νίκος O'Brien`) → ο installer τρέχει κανονικά (Task 2).
5. Η λήψη αποτυγχάνει στη μέση → το λέει, τίποτα δεν εγκαθίσταται, ξαναδοκιμάζει την επόμενη φορά (Task 1).

---

### Task 1: Η λογική (`update-flow.js`)

**Files:** Create `update-flow.js`, `tests/update-flow.test.js`.

**Interfaces — Produces:**
- `createUpdateFlow({ updater, openWindow, ui, log }) -> flow`
- `updater`: EventEmitter με `update-available({version})`, `download-progress({percent})`, `update-downloaded({version, downloadedFile})`, `error(err)`· μέθοδος `quitAndInstall(isSilent, isForceRunAfter)`.
- `openWindow(status) -> { shown: Promise<boolean>, closed: Promise<'cancel'|'exit'>, send(status) }`
- `ui`: `notify(state)`, `hideApp()`, `showApp()`, `beforeInstall()`, `quit()`
- `status`: `{ phase: 'download'|'install'|'failed'|'cancelled', version, percent, installer?, args? }`
- `flow`: `state()`, `later()`, `show()`, `installNow()`, `holdClose(): boolean`, `reopen(): boolean`, `systemShutdown()`
- `state()`: `{ status: 'none'|'downloading'|'ready'|'failed', version, percent, collapsed }`

**Συμπεριφορά:** `holdClose()` αναλαμβάνει το κλείσιμο μόνο όταν η κατάσταση είναι `downloading` ή `ready`, δεν τρέχει ήδη διαδικασία και δεν έχει κληθεί `systemShutdown()`. Εγκατάσταση: `ui.beforeInstall()`, `send({phase:'install', installer, args})`, `ui.quit()`. `args` στο κλείσιμο `['--updated','/S']`, στο «Εγκατάσταση τώρα» `['--updated','/S','--force-run']`. Αν `shown` γίνει `false`: με `ready` → `beforeInstall()` και `updater.quitAndInstall(true, relaunch)`, αλλιώς `ui.quit()`. Δική μου επιλογή: αν η λήψη αποτύχει μετά από «Εγκατάσταση τώρα», η εφαρμογή **ξαναεμφανίζεται** με το μήνυμα αποτυχίας· αν αποτύχει στο κλείσιμο, το παράθυρο το λέει και η εφαρμογή κλείνει.

- [ ] **Step 1: Γράψε τις δοκιμές** με ψεύτικο updater (`EventEmitter`), ψεύτικο παράθυρο και `ui` που καταγράφει κλήσεις:
  - `progress and ready are reported`: μετά από `update-available {version:'0.14.0'}` και `download-progress {percent:57.8}` → `{status:'downloading', version:'0.14.0', percent:57, collapsed:false}`· μετά το `update-downloaded` → `status:'ready', percent:100`.
  - `later collapses until show, also after download ends`.
  - `close with nothing pending is not held`: `holdClose() === false`.
  - `close while ready installs without relaunch`: `holdClose() === true`, σειρά `hideApp, beforeInstall, send(install, ['--updated','/S']), quit`.
  - `close while downloading waits, forwards progress, then installs`.
  - `install now relaunches`: `args` περιέχει `--force-run`.
  - `cancel button quits without installing`.
  - `window cannot open: ready installs silently, downloading just quits`.
  - `download error while closing`: `send({phase:'failed'})`, `quit`, ποτέ `beforeInstall`.
  - `download error after install now brings the app back`.
  - `reopen during download brings the app back`: `reopen() === true`, `send(cancelled)`, `showApp`· `reopen()` μετά την παράδοση στην εγκατάσταση → `false`.
  - `shutdown never starts an install`: μετά `systemShutdown()` → `holdClose() === false`.
  - `a second close while handing over is let through`.
  - `check errors with nothing downloading are ignored`.
- [ ] **Step 2:** `node --test tests/update-flow.test.js` → FAIL (`Cannot find module '../update-flow'`).
- [ ] **Step 3:** Υλοποίησε το `createUpdateFlow`.
- [ ] **Step 4:** Ίδια εντολή → PASS.
- [ ] **Step 5:** Commit «Λογική ενημερώσεων».

### Task 2: Το παράθυρο (`update-window.ps1`) και η εκκίνησή του (`update-helper.js`)

**Files:** Create `update-window.ps1`, `update-helper.js`, `tests/update-helper.test.js`, `tests/update-window.win.test.js`. Modify `.github/workflows/pr-build.yml`.

**Interfaces — Produces:** `openUpdateWindow(status, { appName, dir, pid, scriptSource, spawn, platform, timeoutMs = 15000 })` που επιστρέφει το αντικείμενο `openWindow` του Task 1.

**Helper:** γράφει στο `dir` το script με UTF-8 **BOM** (το Windows PowerShell 5.1 αλλιώς χαλάει τα ελληνικά) και το `status.json` (σε `.tmp` και μετά rename). Τρέχει `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe -NoProfile -ExecutionPolicy Bypass -File <script> -AppName … -StatusFile … -ShownFile … -LogFile … -AppPid …` με `{detached:true, stdio:'ignore', windowsHide:true}` και `unref()`. `shown` = `true` όταν εμφανιστεί το αρχείο `shown`· `false` σε λήξη χρόνου, σφάλμα spawn, πρόωρη έξοδο ή όχι-Windows (τότε σκοτώνει το παιδί). `closed`: κωδικός 10 → `'cancel'`, αλλιώς `'exit'`.

**Script:** τίτλος «Γίνεται ενημέρωση»· διαβάζει το `status.json` κάθε 300 ms.

| `phase` | Κείμενο | Κουμπί | Τι κάνει |
|---|---|---|---|
| `download` | «Νέα έκδοση {version} · Λήψη {percent}%» και «Η εφαρμογή θα κλείσει μόλις τελειώσει η ενημέρωση.» | «Κλείσιμο χωρίς ενημέρωση» (και το X) → έξοδος 10 | αν χαθεί το `AppPid` → όπως `failed` |
| `install` | «Νέα έκδοση {version} · Γίνεται εγκατάσταση…» | κανένα, το X αγνοείται | περιμένει να κλείσει το `AppPid`, τρέχει τον installer, με κωδικό 0 κλείνει |
| `failed` | «Δεν κατέβηκε η ενημέρωση. Θα ξαναδοκιμάσω την επόμενη φορά.» | «Κλείσιμο» | |
| αποτυχία installer | «Η ενημέρωση δεν ολοκληρώθηκε. Θα ξαναδοκιμάσω την επόμενη φορά.» | «Κλείσιμο» → έξοδος 2 | |
| `cancelled` | — | — | έξοδος 0 |

Ο installer ξεκινά με `Start-Process -PassThru` **χωρίς** `-Wait` (το `-Wait` περιμένει και την εφαρμογή που ξανανοίγει)· κράτα το `$p.Handle` για να διαβάζεται το `ExitCode`· βάλε εισαγωγικά στις παραμέτρους με κενό. Κάθε αλλαγή φάσης γράφεται στο `LogFile` (`phase download`, `installed`, `install failed <code>`, `failed`).

- [ ] **Step 1:** `tests/update-helper.test.js` (τρέχει παντού, με ψεύτικο `spawn`): `writes the script with a BOM and the status atomically`· `spawns detached powershell with the paths as separate arguments`· `shown resolves true when the marker appears`· `shown resolves false after the timeout and kills the child` (`timeoutMs: 200`)· `shown is false off Windows`· `exit code 10 means cancel`.
- [ ] **Step 2:** `tests/update-window.win.test.js` (`skip` όταν `process.platform !== 'win32'`), με πραγματικό PowerShell, φάκελο `…\Νίκος O'Brien\` και ψεύτικο installer `fake setup.cmd` που γράφει τις παραμέτρους του σε αρχείο:
  - `waits for the app to exit, then runs the installer with its arguments`
  - `keeps going after the process that opened it has exited`
  - `reports a failed installer and stays open` (`exit /b 1` → log `install failed 1`)
  - `a vanished app during download is reported as failed`
  - `cancelled closes the window`
- [ ] **Step 3:** `node --test tests/update-helper.test.js` → FAIL (λείπει το module).
- [ ] **Step 4:** Υλοποίησε τα δύο αρχεία.
- [ ] **Step 5:** `node --test tests/update-helper.test.js` → PASS. Στο `pr-build.yml`, μετά το `npm ci`: `node --test tests/update-flow.test.js tests/update-helper.test.js tests/update-window.win.test.js`.
- [ ] **Step 6:** Commit «Παράθυρο ενημέρωσης».

### Task 3: Μήνυμα μέσα στη σελίδα

**Files:** Modify `web/agrologio.html`. Create `tests/page-update.electron.js`. Modify `.github/workflows/pr-build.yml`.

**Interfaces — Consumes:** `state()` του Task 1, μέσω `window.katastixoNative`: `updateState(): Promise<state>`, `onUpdate(cb)`, `updateLater()`, `updateShow()`, `updateInstall()`.

**Σελίδα:** `#updBanner` (κλάση `banner`, πριν από το `#exampleBanner`) με `#updText`, `#updLater` «Αργότερα», `#updNow` «Εγκατάσταση τώρα»· `#updChip` στο `.tools` του header με «Νέα έκδοση {v}». Κείμενα:
- λήψη: «Υπάρχει νέα έκδοση {v}. Κατεβαίνει στο παρασκήνιο ({p}%).»
- έτοιμη: «Υπάρχει νέα έκδοση {v}. Είναι έτοιμη για εγκατάσταση.»
- αποτυχία: «Δεν κατέβηκε η νέα έκδοση {v}. Θα ξαναδοκιμάσω αργότερα.» (χωρίς «Εγκατάσταση τώρα»)

Χωρίς `katastixoNative.updateState` (web έκδοση) δεν εμφανίζεται τίποτα.

- [ ] **Step 1:** `tests/page-update.electron.js`: ανοίγει κρυφό `BrowserWindow` με το χτισμένο `app/index.html` και δοκιμαστικό preload, στέλνει καταστάσεις και ελέγχει: κρυφά με `none`· τα τρία κείμενα· «Αργότερα» καλεί `updateLater`· με `collapsed:true` φαίνεται μόνο το `#updChip` και το πάτημά του καλεί `updateShow`· «Εγκατάσταση τώρα» καλεί `updateInstall`. Έξοδος 0 ή 1 με μήνυμα.
- [ ] **Step 2:** `node build-app.js && xvfb-run -a npx electron tests/page-update.electron.js` → FAIL (δεν υπάρχει `#updBanner`).
- [ ] **Step 3:** Πρόσθεσε το markup και τη συνάρτηση `renderUpdate(u)`.
- [ ] **Step 4:** Ίδια εντολή → PASS· `node .claude/hooks/check-page.js --all` → `page ok`. Βήμα στο `pr-build.yml`: `node build-app.js` και `npx electron tests/page-update.electron.js`.
- [ ] **Step 5:** Commit «Μήνυμα ενημέρωσης στη σελίδα».

### Task 4: Σύνδεση με το πρόγραμμα και πραγματική ενημέρωση από παλιά σε νέα έκδοση

**Files:** Modify `main.js` (`setupUpdates`, `checkUpdatesNow`, `createWindow`, `second-instance`), `preload.js`, `package.json` (`build.files`), `README.md`, `.github/workflows/pr-build.yml`. Create `tests/update-e2e.js`.

**Interfaces — Consumes:** Task 1, 2, 3.
**Produces:** `node tests/update-e2e.js prepare <version>` (αλλάζει, μόνο στο μηχάνημα του ελέγχου, το `version` και βάζει `build.publish` = `{provider:'generic', url:'http://127.0.0.1:8765/'}`)· `node tests/update-e2e.js run <φάκελος-παλιάς> <φάκελος-νέας>`.

**Σύνδεση:**
- `autoUpdater.autoInstallOnAppQuit = false`.
- Φάκελος του παραθύρου: `path.join(app.getPath('userData'), 'update-window')`· log: `update-window.log` μέσα του.
- IPC με το `handle()`: `update:get`, `update:later`, `update:show`, `update:install`· αποστολή `update:state` στο παράθυρο.
- `win.on('close')`: αν `flow?.holdClose()` → `preventDefault()`. `query-session-end` και `session-end` → `flow.systemShutdown()`.
- `second-instance`: πρώτα `flow?.reopen()`, αλλιώς εστίαση όπως σήμερα.
- Βγαίνουν ο διάλογος του `update-downloaded` και ο «Βρέθηκε νέα έκδοση…». Χειροκίνητος έλεγχος με ενημέρωση σε εξέλιξη → `flow.show()`. Μένουν «Έχετε την τελευταία έκδοση» και τα μηνύματα σφάλματος.
- `log('update downloaded', version)`.
- Ο δρόμος «δεν μπόρεσε να ξεκινήσει» μένει όπως είναι.
- `build.files`: `update-flow.js`, `update-helper.js`, `update-window.ps1`.

- [ ] **Step 1:** Γράψε το `tests/update-e2e.js` και νέο job `update-e2e` (`windows-2025`): `npm ci`, `node build-app.js`, χτίσιμο της τωρινής έκδοσης με `prepare` της ίδιας → `dist-old`, `prepare 99.0.0`, χτίσιμο → `dist`, `run dist-old dist`. Το `run` σερβίρει τη νέα έκδοση στο 127.0.0.1:8765, εγκαθιστά την παλιά με `/S`, την ανοίγει με `--user-data-dir=<προσωρινός>` και `--remote-debugging-port=9333`, περιμένει `update downloaded` στο `agrologio.log`, και ελέγχει:
  - **Κλείσιμο:** το `#updText` περιέχει `99.0.0`· `window.close()` μέσω DevTools· μέσα σε 5 λεπτά το `Agrologio.exe` έχει έκδοση 99.0.0, το `update-window.log` γράφει `installed`, δεν τρέχει `Agrologio.exe`, υπάρχει το `katastixo.sqlite`.
  - **Εγκατάσταση τώρα:** νέα εγκατάσταση της παλιάς, πάτημα `#updNow`· έκδοση 99.0.0 **και** τρέχει ξανά `Agrologio.exe`.
- [ ] **Step 2:** `node --check tests/update-e2e.js` → καμία έξοδος. (Τρέχει μόνο σε Windows.)
- [ ] **Step 3:** Κάνε τη σύνδεση.
- [ ] **Step 4:** `node --check main.js preload.js` και `node --test tests/update-flow.test.js tests/update-helper.test.js` → PASS.
- [ ] **Step 5:** README, παράγραφος ενημερώσεων: μήνυμα μέσα στην εφαρμογή, «Εγκατάσταση τώρα» / «Αργότερα», παράθυρο στο κλείσιμο.
- [ ] **Step 6:** Commit, άνοιξε pull request. Επαλήθευσε ότι περνούν `installer` και `update-e2e`· ό,τι αποτύχει διορθώνεται με `superpowers:systematic-debugging`.
- [ ] **Step 7:** Ρώτα πριν από merge. Η νέα έκδοση (release) ζητείται χωριστά.
