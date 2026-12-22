// Made-up season: write to Excel, read back, merge, compute. Run: node test/roundtrip.js
const assert = require('assert'); global.fflate = require('../web/vendor/fflate.js'); global.Engine = require('../web/engine.js');
const Book = require('../web/xlsx.js'), E = global.Engine;
const row = (id, color, qty, etd) => ({ id, po: 'PO1', color, etd: [[etd, qty], ['', 0], ['', 0], ['', 0]], qty, base: {}, final: '', remarks: '' });
const block = (line, plm, rows) => { const b = { id: '', line, plm, style: 'ST1', desc: 'TEST PANT', ppm: '2026-01-05', input: ['2026-01-08', '', ''], img: '', rows }; rows.forEach(r => r.id = Book.keyOf(b, r)); b.id = rows[0].id; return b; };
const season = { name: "TST'26", buyer: 'B', company: 'C', sewFrom: '2026-01-08', weekFrom: '2026-01-08', weekTo: '2026-03-26', blocks: [block('SB 1', '100001', [row('', 'RED (R1)', 1000, '2026-03-01'), row('', 'NAVY (N1)', 500, '2026-03-01')]), block('SB 2', '100002', [row('', 'WHITE (W1)', 800, '2026-03-15')])] };
const ids = season.blocks.flatMap(b => b.rows.map(r => r.id)), d = '2026-01-10';
const prod = { [ids[0]]: { cut: { [d]: 600 }, sew: { [d]: 400, '2026-01-11': 50 }, wash: { [d]: 300 }, fin: { [d]: 200 }, pack: { [d]: 100 } }, [ids[2]]: { cut: { [d]: 90 }, sew: { [d]: 40 } } };
const got = Book.read(Book.write(season, prod, '2026-01-11')).seasons;
assert.equal(got.length, 1); const m = Book.merge(season, prod, got[0], { production: 'file', removeMissing: false, today: '2026-01-12' });
assert.deepEqual([m.diff.added.length, m.diff.changed.length, m.diff.missing.length, m.diff.prod.length], [0, 0, 0, 0]);
const k = E.compute(m.season, m.prod, E.DEFAULTS, { asOf: E.toSerial('2026-01-11'), today: E.toSerial('2026-01-12'), updDate: E.toSerial(d) }).key;
assert.deepEqual([k.total, k.cut, k.sew, k.wash, k.fin, k.pack, k.linesRunning], [2300, 690, 490, 300, 200, 100, 1]);
console.log('ok');
