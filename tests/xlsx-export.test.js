// Η εφαρμογή μόνο γράφει αρχεία Excel. Ελέγχει ότι η βιβλιοθήκη που μπαίνει στον installer
// δεν είναι ευπαθής έκδοση και ότι οι κλήσεις που κάνει η σελίδα δουλεύουν ακόμα.
const test = require('node:test');
const assert = require('node:assert');
const XLSX = require('xlsx/dist/xlsx.full.min.js');

test('η βιβλιοθήκη Excel είναι τουλάχιστον 0.20.2', () => {
  const [major, minor, patch] = XLSX.version.split('.').map(Number);
  assert.ok(major > 0 || minor > 20 || (minor === 20 && patch >= 2), 'xlsx ' + XLSX.version);
});

test('εξαγωγή Excel όπως την κάνει η σελίδα', () => {
  const rows = [{ 'Ημερομηνία': 46361, 'Αγροτεμάχιο': 'Ελιές Α', 'Έξοδα (€)': 12.5 }];
  const ws = XLSX.utils.json_to_sheet(rows);
  const date = ws[XLSX.utils.encode_cell({ r: 1, c: 0 })];
  assert.strictEqual(date.t, 'n');
  date.z = 'dd/mm/yyyy';
  ws['!cols'] = [12, 22, 12].map((wch) => ({ wch }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Ψεκασμοί-Λιπάνσεις');

  const bytes = new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
  assert.strictEqual(Buffer.from(bytes.slice(0, 2)).toString(), 'PK');

  const back = XLSX.read(bytes, { type: 'array', cellNF: true });
  assert.deepStrictEqual(back.SheetNames, ['Ψεκασμοί-Λιπάνσεις']);
  const sheet = back.Sheets['Ψεκασμοί-Λιπάνσεις'];
  assert.deepStrictEqual(XLSX.utils.sheet_to_json(sheet), rows);
  assert.strictEqual(sheet.A2.w, '05/12/2026');
});
