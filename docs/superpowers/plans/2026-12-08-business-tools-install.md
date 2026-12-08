# Εγκατάσταση στο Program Files\Business Tools — πλάνο υλοποίησης

**Στόχος:** το Αγρολόγιο εγκαθίσταται στο `Program Files\Business Tools\Agrologio` (με επιλογή άλλου φακέλου) και τα
αντίγραφα ασφαλείας μένουν στα `Έγγραφα\Business Tools\Agrologio\Αντίγραφα`.

**Σχέδιο:** [2026-12-08-business-tools-install-design.md](../specs/2026-12-08-business-tools-install-design.md)

**Περιορισμοί:** δεν αλλάζει το `version`· δεν αλλάζει η θέση της ζωντανής βάσης (`%APPDATA%\Αγρολόγιο`)· δεν
γράφεται τίποτα στα Έγγραφα όταν το πρόγραμμα τρέχει με `--user-data-dir`.

## Εργασία 1: Θέση και μεταφορά αντιγράφων

- Νέο `backup-location.js`: `resolveBackupDir({ userData, documents, keepInUserData, log }) → string`.
  Αντιγραφή → έλεγχος μεγέθους → διαγραφή του παλιού· σε οποιοδήποτε σφάλμα μένει ο παλιός φάκελος.
- `tests/backup-location.test.js` (8 δοκιμές): νέα εγκατάσταση, μεταφορά με την ώρα τροποποίησης, `keepInUserData`,
  μη εγγράψιμα Έγγραφα, αποτυχία αντιγραφής, μερική μεταφορά, ίδιο όνομα με άλλο περιεχόμενο, ξένος υποφάκελος.
- `main.js`: `backupDir()` καλεί το module μία φορά· η `openDb()` το καλεί πρώτο, πριν από την ανάκτηση της βάσης.
  Μενού «Άνοιγμα φακέλου αντιγράφων», κείμενο «Σχετικά» και σελίδα χωρίς «backups».
- Εκτέλεση: `node --test tests/backup-location.test.js` → 8/8.

## Εργασία 2: Installer

- `package.json`: `oneClick:false`, `perMachine:true`, `allowToChangeInstallationDirectory:true`,
  `menuCategory:"Business Tools"`· το `backup-location.js` μπαίνει στο `build.files`.
- Δεν υπάρχει δικός μας κώδικας NSIS.

## Εργασία 3: Έλεγχος σε Windows (CI)

- `tests/update-e2e.js`: ο installer χωρίς παράμετρο βάζει το πρόγραμμα στο `BT_DIR`, υπάρχει συντόμευση στο
  `Business Tools` του μενού Έναρξη, το πρόγραμμα δεν γράφει δίπλα στα αρχεία του· εγκατάσταση με `/D=` σε φάκελο με
  κενό και ενημέρωση που τον κρατά· η ενημέρωση από τη δημοσιευμένη (per-user) αφήνει το πρόγραμμα μόνο στο
  Program Files, χωρίς ίχνος στο `%LOCALAPPDATA%\Programs` και στο μητρώο του χρήστη, με τα στοιχεία ακέραια.
- `.github/workflows/pr-build.yml`: νέο βήμα για τις δοκιμές των αντιγράφων.
- Αναμενόμενο: τα jobs `installer` και `update-e2e` πράσινα.

## Εργασία 4: Τεκμηρίωση

- `README.md`: διαδρομή εγκατάστασης, UAC, αντίγραφα στα Έγγραφα, μία χειροκίνητη εγκατάσταση για όσους έχουν
  την παλιά.

## Ό,τι ελέγχεται στον πραγματικό υπολογιστή

Παράθυρο UAC (ο έλεγχος του CI τρέχει ως διαχειριστής χωρίς UAC) και η περίπτωση «Όχι» στο UAC.
