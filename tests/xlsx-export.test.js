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

  // Ελέγχεται ό,τι γράφτηκε μέσα στο αρχείο, όχι πώς το διαβάζει πίσω η βιβλιοθήκη
  // (η 0.20 δίνει τις ημερομηνίες αλλιώς στην ανάγνωση· η εφαρμογή δεν διαβάζει Excel).
  const zip = XLSX.CFB.read(bytes, { type: 'array' });
  const part = (name) => Buffer.from(XLSX.CFB.find(zip, name).content).toString('utf8');
  assert.match(part('/xl/workbook.xml'), /<sheet name="Ψεκασμοί-Λιπάνσεις"/);
  // Η ημερομηνία μένει αριθμός (05/12/2026 = 46361) με μορφή ημέρα/μήνας/έτος.
  const sheet = part('/xl/worksheets/sheet1.xml');
  const date2 = sheet.match(/<c r="A2" s="(\d+)"(?: t="n")?><v>46361<\/v><\/c>/);
  assert.ok(date2, 'κελί A2: ' + sheet.match(/<c r="A2"[^]*?<\/c>/));
  assert.match(sheet, /<c r="C2"[^>]*><v>12\.5<\/v><\/c>/);
  const styles = part('/xl/styles.xml');
  const xfs = styles.match(/<cellXfs[^>]*>([^]*?)<\/cellXfs>/)[1].match(/<xf [^>]*>/g);
  const fmtId = xfs[Number(date2[1])].match(/numFmtId="(\d+)"/)[1];
  assert.match(styles, new RegExp('<numFmt numFmtId="' + fmtId + '" formatCode="dd/mm/yyyy"/>'));
});
