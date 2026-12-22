/* Reads production workbooks (.xlsx) into season data, merges them, and writes a season back to Excel. */
const Book = (() => {
  const E = typeof Engine !== 'undefined' ? Engine : require('./engine.js');
  const Z = typeof fflate !== 'undefined' ? fflate : require('./vendor/fflate.js');
  const dec = new TextDecoder(), enc = new TextEncoder();
  const PROCS = E.PROCS;

  const unesc = s => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1)) : ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[e] ?? m).replace(/_x000D_/g, '');
  const attr = (s, n) => { const m = new RegExp(`(?:^|\\s)${n}="([^"]*)"`).exec(s); return m ? unesc(m[1]) : undefined; };
  const colNo = ref => { let n = 0; for (const ch of ref) { const c = ch.charCodeAt(0); if (c < 65) break; n = n * 26 + c - 64; } return n; };
  const colName = n => { let s = ''; for (; n; n = (n - 1 - (n - 1) % 26) / 26) s = String.fromCharCode(65 + (n - 1) % 26) + s; return s; };
  const norm = v => String(v ?? '').toLowerCase().replace(/[^a-z0-9#%]+/g, ' ').trim();
  const text = v => v == null ? '' : typeof v === 'number' ? String(v) : String(v).replace(/\r/g, '').trim();

  const HEAD = {
    line: ['line no', 'line', 'line name', 'sewing line'], plm: ['plm no', 'plm', 'plm #', 'plm number'], style: ['style', 'style no', 'style name', 'style number'],
    season: ['season'], desc: ['product despriction', 'product description', 'description', 'item', 'product'], img: ['style image', 'image', 'picture'],
    po: ['po', 'po no', 'po number', 'po s'], color: ['color', 'colour', 'color name', 'colour name'], qty: ['po qty', 'order qty', 'total qty', 'qty', 'order quantity'],
    ppm: ['ppm date', 'ppm'], in1: ['input date', '1st input date', 'sewing input date'], in2: ['2nd input date'], in3: ['3rd input date'],
    cut: ['cutting', 'cut', 'cut qty', 'cutting qty', 'total cut'], sew: ['total sew', 'sewn', 'sewing', 'sewing qty', 'total sewing', 'sew qty'],
    wash: ['washed', 'washing', 'wash', 'washing qty', 'wash qty', 'washed qty'], fin: ['finishing qty', 'finishing', 'finished', 'finish qty', 'finished qty'],
    pack: ['packing qty', 'packing', 'packed', 'packed qty', 'pack qty'], final: ['final', 'final inspection'], remarks: ['remarks', 'remark', 'comments'],
    d1: ['1st etd date', 'etd date', 'etd', 'ship date'], q1: ['1st etd qty', 'etd qty'], d2: ['2nd etd date'], q2: ['2nd etd qty'], d3: ['3rd etd date'], q3: ['3rd etd qty'], d4: ['4th etd date'], q4: ['4th etd qty'],
  };
  const LOOK = new Map(Object.entries(HEAD).flatMap(([k, v]) => v.map(x => [x, k])));
  const isSerial = v => typeof v === 'number' && v > 36000 && v < 73000;

  /** Excel serial, dd.mm.yyyy, dd/mm/yyyy, dd-Mon-yy or ISO text → ISO date, '' if blank, null if unreadable. */
  function toDate(v) {
    if (v == null || v === '') return '';
    if (typeof v === 'number') return isSerial(v) ? E.toIso(Math.floor(v)) : null;
    const s = String(v).trim(); let y, m, d, x;
    if (!s || s === '-') return '';
    if ((x = /^(\d{4})-(\d\d?)-(\d\d?)/.exec(s))) [, y, m, d] = x.map(Number);
    else if ((x = /^(\d\d?)[./-](\d\d?)[./-](\d{4}|\d\d)$/.exec(s))) [, d, m, y] = x.map(Number);
    else if ((x = /^(\d\d?)[ -]([a-z]{3})[a-z]*[ -,]*(\d{4}|\d\d)$/i.exec(s))) { d = +x[1]; y = +x[3]; m = 'janfebmaraprmayjunjulaugsepoctnovdec'.indexOf(x[2].toLowerCase()) / 3 + 1; }
    if (!y) return null; if (y < 100) y += 2000;
    if (m < 1 || m > 12 || d < 1 || d > 31 || m % 1) return null;
    const iso = E.toIso(E.toSerial(`${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`));
    return +iso.slice(8) === d ? iso : null;
  }

  const relsOf = (files, path) => {
    const i = path.lastIndexOf('/'), f = files[`${path.slice(0, i)}/_rels/${path.slice(i + 1)}.rels`], out = {};
    if (f) for (const [t] of dec.decode(f).matchAll(/<Relationship\s[^>]*>/g)) {
      const tg = attr(t, 'Target') || '', seg = tg[0] === '/' ? [] : path.slice(0, i).split('/');
      for (const p of tg.split('/')) if (p === '..') seg.pop(); else if (p && p !== '.') seg.push(p);
      out[attr(t, 'Id')] = seg.join('/');
    }
    return out;
  };

  function readSheet(xml, sst) {
    const rows = [];
    for (const [, r, body] of xml.matchAll(/<row\s[^>]*?\br="(\d+)"[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      if (!body) continue; const row = [];
      for (const [, at, inner] of body.matchAll(/<c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        if (!inner) continue;
        const ref = attr(at, 'r'), t = attr(at, 't'), vm = /<v[^>]*>([\s\S]*?)<\/v>/.exec(inner); let v;
        if (t === 'inlineStr') v = [...inner.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(x => unesc(x[1])).join('');
        else if (!vm) continue; else if (t === 's') v = sst[+vm[1]]; else if (t === 'str') v = unesc(vm[1]); else if (t === 'e') continue; else v = +vm[1];
        if (v !== '' && v != null) row[colNo(ref)] = v;
      }
      if (row.length) rows[+r] = row;
    }
    return rows;
  }
  const headerOf = row => { const m = {}; row.forEach((v, c) => { const k = typeof v === 'string' && LOOK.get(norm(v)); if (k && !(k in m)) m[k] = c; }); return m; };

  function readImages(files, sheetPath) {
    const dp = Object.values(relsOf(files, sheetPath)).find(p => /drawings\/drawing\d+\.xml$/.test(p)); if (!dp || !files[dp]) return [];
    const rel = relsOf(files, dp), out = [];
    for (const a of dec.decode(files[dp]).split(/<(?:\w+:)?(?:two|one)CellAnchor/).slice(1)) {
      const f = /<(?:\w+:)?from>[\s\S]*?<(?:\w+:)?col>(\d+)<[\s\S]*?<(?:\w+:)?row>(\d+)</.exec(a), e = /r:embed="([^"]+)"/.exec(a), p = e && rel[e[1]];
      if (f && p && files[p]) out.push({ col: +f[1] + 1, row: +f[2] + 1, path: p });
    }
    return out;
  }
  function dataUri(u8) {
    const mime = u8[0] === 0x89 ? 'image/png' : u8[0] === 0xff ? 'image/jpeg' : u8[0] === 0x47 ? 'image/gif' : ''; if (!mime) return null;
    let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
    return `data:${mime};base64,${btoa(s)}`;
  }

  /** Parse a workbook. Returns { seasons, pics, logo, settings, warnings }. Throws an Error with a user-readable message. */
  function read(u8) {
    if (u8[0] === 0xd0 && u8[1] === 0xcf) throw new Error('এই ফাইলটি পুরনো .xls অথবা open-password দেওয়া। Excel-এ খুলে password ছাড়া “.xlsx” হিসেবে Save As করে আবার দিন।');
    if (u8[0] !== 0x50 || u8[1] !== 0x4b) throw new Error('এটি Excel (.xlsx) ফাইল নয়।');
    const files = Z.unzipSync(u8, { filter: f => !/calcChain|printerSettings|theme/.test(f.name) });
    const wb = files['xl/workbook.xml']; if (!wb) throw new Error('এটি Excel (.xlsx) ফাইল নয়।');
    const wbx = dec.decode(wb), rel = relsOf(files, 'xl/workbook.xml'), add = /date1904="(1|true)"/.test(wbx);
    if (add) throw new Error('এই workbook 1904 date system ব্যবহার করে। Excel Options → Advanced থেকে সেটি বন্ধ করে আবার save করুন।');
    const sst = files['xl/sharedStrings.xml'] ? [...dec.decode(files['xl/sharedStrings.xml']).matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)].map(m => [...(m[1] || '').replace(/<rPh[\s\S]*?<\/rPh>/g, '').matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(x => unesc(x[1])).join('')) : [];
    const res = { seasons: [], imgs: {}, pics: {}, logo: '', settings: null, warnings: [] };
    const keepImg = p => { const u = dataUri(files[p]); if (!u) return ''; const k = p.split('/').pop().replace(/\W/g, '') + files[p].length; res.imgs[k] = u; return k; };

    for (const [tag] of wbx.matchAll(/<sheet\s[^>]*>/g)) {
      const name = attr(tag, 'name'), path = rel[attr(tag, 'r:id')]; if (!path || !files[path]) continue;
      if (norm(name) === 'dashboard') { res.settings = readSettings(dec.decode(files[path])); continue; }
      const rows = readSheet(dec.decode(files[path]), sst);
      const hr = rows.findIndex(r => { if (!r) return false; const h = headerOf(r); return 'plm' in h && Object.keys(h).length >= 3; }); if (hr < 0) continue;
      const H = headerOf(rows[hr]), images = readImages(files, path);
      if (!('color' in H)) {
        const cols = {}; rows[hr].forEach((v, c) => { const n = norm(v); if (/cutting/.test(n)) cols[c] = 'cutting'; else if (/line/.test(n)) cols[c] = 'line'; else if (/sewing/.test(n)) cols[c] = 'sewing'; else if (/finish/.test(n)) cols[c] = 'finishing'; });
        for (const im of images) { const plm = text((rows[im.row] || [])[H.plm]); if (plm && cols[im.col]) (res.pics[plm] ??= {})[cols[im.col]] = keepImg(im.path); }
        continue;
      }
      readProduction(name, rows, hr, H, images, res, keepImg);
    }
    if (!res.seasons.length) throw new Error('ফাইলে production table পাওয়া যায়নি। Header row-তে অন্তত “PLM No”, “Color” এবং “PO Qty” (বা ETD Qty) থাকতে হবে।');
    return res;
  }

  function readSettings(xml) {
    const keys = { 6: 'ppmLead', 7: 'wfpLead', 9: 'cutWipDays', 10: 'backlogDays', 11: 'highSew', 13: 'delTol', 14: 'ppmDays', 15: 'sewHour', 16: 'workHours', 17: 'alertDays', 19: 'subDays', 20: 'sewLockDays', 22: 'newSewDays', 28: 'weekFrom', 29: 'weekTo', 44: 'lc1', 45: 'lc2', 46: 'lc3', 48: 'inputDays' }, out = {};
    for (const [r, k] of Object.entries(keys)) { const m = new RegExp(`<c r="AB${r}"[^>]*>(?:<f[^>]*>[^<]*</f>)?<v>([^<]+)</v>`).exec(xml); if (m && Number.isFinite(+m[1])) out[k] = /^week/.test(k) ? E.toIso(+m[1]) : +m[1]; }
    return out.wfpLead && out.weekFrom ? out : null;
  }

  function readProduction(sheet, rows, hr, H, images, res, keepImg) {
    // daily sewing columns: a date in the header row, or a "Sew Date" header with the date just under it
    const days = [];
    rows[hr].forEach((v, c) => { const d = isSerial(v) ? v : norm(v) === 'sew date' && isSerial((rows[hr + 1] || [])[c]) ? rows[hr + 1][c] : 0; if (d) days.push([c, E.toIso(d)]); });
    const top = {}; for (let r = 1; r < hr; r++) (rows[r] || []).forEach((v, c) => { const n = norm(v), nx = (rows[r] || []).slice(c + 1).find(x => x != null); if (n === 'buyer') top.buyer = text(nx); if (n === 'report date') top.reportDate = toDate(nx) || ''; });
    top.company = text((rows.slice(1, hr).flat().find(v => typeof v === 'string') || ''));
    const map = new Map(), warn = m => res.warnings.push(m), badDates = new Set(); let cur = null, starts = [];
    const get = (row, k) => k in H ? row[H[k]] : undefined;
    const n = v => typeof v === 'number' ? v : v != null && /^-?[\d,]+(\.\d+)?$/.test(String(v).trim()) ? +String(v).replace(/,/g, '') : undefined;
    const date = (v, r, what) => { const d = toDate(v); if (d === null) { badDates.add(`Row ${r}: ${what} “${text(v)}” পড়া যায়নি`); return ''; } return d; };

    for (let r = hr + 1; r < rows.length; r++) {
      const row = rows[r]; if (!row) continue;
      const plm = text(get(row, 'plm'));
      if (LOOK.get(norm(plm)) === 'plm') { cur = null; continue; }
      if (/total/i.test(plm)) { cur = null; continue; }
      const color = text(get(row, 'color')), etd = [1, 2, 3, 4].map(i => [get(row, 'd' + i), n(get(row, 'q' + i)) || 0]);
      if (plm) {
        const line = text(get(row, 'line')).replace(/\s+/g, ' ').replace(/^([A-Za-z]+)-(?=\d)/, (m, a) => /^TBC$/i.test(a) ? m : a + ' ');
        if (!cur || cur.plm !== plm || (line && cur.line !== line)) {
          const sn = text(get(row, 'season')) || sheet.trim();
          if (!map.has(sn)) map.set(sn, { name: sn, ...top, days: days.map(x => x[1]), blocks: [] });
          cur = { line, plm, style: text(get(row, 'style')), desc: text(get(row, 'desc')).replace(/\s+/g, ' '), ppm: date(get(row, 'ppm'), r, 'PPM date'), input: ['in1', 'in2', 'in3'].map(k => date(get(row, k), r, 'Input date')), img: '', rows: [] };
          map.get(sn).blocks.push(cur); starts.push([r, cur]);
        }
      }
      const q = n(get(row, 'qty')), eq = E.sum(etd.map(e => e[1]));
      if (!color && !(q || eq)) continue;
      if (!cur) { warn(`Row ${r}: PLM No ছাড়া data (${color.replace(/\n/g, ' ')}) – বাদ দেওয়া হয়েছে`); continue; }
      const sew = {}, seen = {}; for (const [c, d] of days) { const v = n(row[c]); if (v !== undefined) { seen[d] = 1; if (v) sew[d] = (sew[d] || 0) + v; } }
      const tot = {}; for (const k of PROCS) tot[k] = n(get(row, k));
      const sd = E.sum(Object.values(sew)), nm = `PLM ${cur.plm} / ${cur.line} / ${color.replace(/\s+/g, ' ')}`;
      if (tot.sew === undefined || tot.sew < sd) tot.sew = Object.keys(seen).length ? sd : tot.sew;
      if ((tot.sew || 0) > (tot.cut || 0)) warn(`Row ${r}: ${nm} – Sewn ${E.num(tot.sew)} > Cut ${E.num(tot.cut || 0)}`);
      if ((tot.wash || 0) > (tot.sew || 0)) warn(`Row ${r}: ${nm} – Washed ${E.num(tot.wash)} > Sewn ${E.num(tot.sew || 0)}`);
      if ((tot.fin || 0) > (tot.wash || 0)) warn(`Row ${r}: ${nm} – Finished ${E.num(tot.fin)} > Washed ${E.num(tot.wash || 0)}`);
      if ((tot.pack || 0) > (tot.fin || 0)) warn(`Row ${r}: ${nm} – Packed ${E.num(tot.pack)} > Finished ${E.num(tot.fin || 0)}`);
      cur.rows.push({ po: text(get(row, 'po')).replace(/\s+/g, ' '), color, etd: etd.map(([d, x], i) => [date(d, r, `ETD ${i + 1}`), x]), qty: q ?? eq, final: text(get(row, 'final')), remarks: text(get(row, 'remarks')), sew, seen, tot });
    }
    res.warnings.push(...badDates);
    for (const im of images) {
      if (im.row <= hr) { if (!res.logo && im.row < hr) res.logo = keepImg(im.path); continue; }
      const s = starts.filter(([r]) => r <= im.row + 1).pop(); if (s && !s[1].img) s[1].img = keepImg(im.path);
    }
    for (const s of map.values()) { s.blocks = s.blocks.filter(b => b.rows.length); if (s.blocks.length) res.seasons.push(s); }
  }

  const keyOf = (b, r) => [b.plm, b.line, E.cleanColor(r.color)].join('|').toUpperCase().replace(/[^A-Z0-9|]+/g, '');

  /** Merge a parsed season into stored documents.
      opt.production: 'file' (workbook totals win) or 'keep' (only season information is updated); opt.removeMissing drops rows the file lacks. */
  function merge(old, oldProd, inc, opt) {
    const prod = structuredClone(oldProd || {}), oldRows = new Map(), used = new Set(), diff = { added: [], changed: [], missing: [], prod: [] };
    for (const b of old ? old.blocks : []) for (const r of b.rows) { let k = keyOf(b, r); while (oldRows.has(k)) k += '~'; oldRows.set(k, { b, r }); }
    const day = inc.reportDate || opt.today, claimed = new Set();
    const blocks = inc.blocks.map(b => {
      const prev = [];
      const rows = b.rows.map(r => {
        let k = keyOf(b, r); while (claimed.has(k)) k += '~'; claimed.add(k);
        const o = oldRows.get(k), nm = `${b.plm} · ${b.line} · ${E.cleanColor(r.color)}`;
        let id = o ? o.r.id : k; if (!o) while (used.has(id) || prod[id]) id += '~';
        used.add(id); if (o) prev.push(o.b);
        const out = { id, po: r.po, color: r.color, etd: r.etd, qty: r.qty, base: o ? { ...o.r.base } : {}, final: r.final || (o && o.r.final) || '', remarks: r.remarks || (o && o.r.remarks) || '' };
        if (!o) {
          diff.added.push(nm);
          const sd = E.sum(Object.values(r.sew)); for (const p of PROCS) { const v = (r.tot[p] || 0) - (p === 'sew' ? sd : 0); if (v) out.base[p] = v; }
          if (sd) prod[id] = { sew: r.sew };
        } else {
          const ch = []; if (o.r.po !== r.po) ch.push('PO'); if (o.r.qty !== r.qty) ch.push('PO Qty'); if (JSON.stringify(o.r.etd) !== JSON.stringify(r.etd)) ch.push('ETD');
          for (const [f, l] of [['style', 'Style'], ['desc', 'Description'], ['ppm', 'PPM'], ['input', 'Input']]) if (JSON.stringify(o.b[f]) !== JSON.stringify(b[f])) ch.push(l);
          if (ch.length) diff.changed.push(`${nm}: ${ch.join(', ')}`);
          const rp = structuredClone(prod[id] || {}), before = E.rowTotals(o.r, rp), f = [];
          if (opt.production === 'file') {
            rp.sew ??= {}; for (const d of Object.keys(r.seen)) { if (r.sew[d]) rp.sew[d] = r.sew[d]; else delete rp.sew[d]; }
            if (r.tot.sew !== undefined) out.base.sew = Math.max(0, r.tot.sew - E.sum(Object.values(rp.sew)));
            for (const p of PROCS) if (p !== 'sew' && r.tot[p] !== undefined && r.tot[p] !== before[p]) { rp[p] ??= {}; const v = (rp[p][day] || 0) + r.tot[p] - before[p]; if (v) rp[p][day] = v; else delete rp[p][day]; }
            const after = E.rowTotals(out, rp); for (const p of PROCS) if (after[p] !== before[p]) f.push(`${p} ${E.num(before[p])} → ${E.num(after[p])}`);
            if (f.length) diff.prod.push({ name: nm, text: f.join(', '), down: PROCS.some(p => after[p] < before[p]) });
            prod[id] = rp;
          }
        }
        return out;
      });
      const pb = prev[0];
      return { id: pb && !blocksUsed.has(pb.id) ? (blocksUsed.add(pb.id), pb.id) : rows[0].id, line: b.line, plm: b.plm, style: b.style, desc: b.desc, ppm: b.ppm, input: b.input, img: b.img || (pb && pb.img) || '', rows };
    });
    // rows that exist in the app but not in the file
    for (const b of old ? old.blocks : []) {
      const left = b.rows.filter(r => !used.has(r.id)); if (!left.length) continue;
      left.forEach(r => diff.missing.push(`${b.plm} · ${b.line} · ${E.cleanColor(r.color)}`));
      if (opt.removeMissing) left.forEach(r => delete prod[r.id]);
      else { const t = blocks.find(x => x.plm === b.plm && x.line === b.line); if (t) t.rows.push(...left); else { let at = -1; blocks.forEach((x, i) => { if (x.plm === b.plm) at = i; }); blocks.splice(at < 0 ? blocks.length : at + 1, 0, { ...b, rows: left }); } }
    }
    const season = { ...(old || {}), name: inc.name, buyer: inc.buyer || (old && old.buyer) || '', company: inc.company || (old && old.company) || '', blocks };
    if (inc.days.length) { season.sewFrom = [inc.days[0], old && old.sewFrom].filter(Boolean).sort()[0]; season.weekTo = [inc.days[inc.days.length - 1], old && old.weekTo].filter(Boolean).sort().pop(); }
    return { season, prod, diff };
  }
  const blocksUsed = new Set();
  const mergeSafe = (...a) => { blocksUsed.clear(); return merge(...a); };

  /** Write a season in the same layout as the source sheet, with live formulas. */
  function write(season, prod, asOf) {
    const x = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '');
    const lines = [], merges = [];
    const T = (s, v) => ({ s, v }), F = (s, f, v) => ({ s, f, v });
    const put = (cells, ht) => { const r = lines.length + 1; lines.push(`<row r="${r}"${ht ? ` ht="${ht}" customHeight="1"` : ''}>` + Object.keys(cells).map(Number).sort((a, b) => a - b).map(c => { const { s, v, f } = cells[c], ref = colName(c) + r; return f ? `<c r="${ref}" s="${s}"><f>${x(f)}</f><v>${v}</v></c>` : v === '' || v == null ? `<c r="${ref}" s="${s}"/>` : typeof v === 'number' ? `<c r="${ref}" s="${s}"><v>${v}</v></c>` : `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${x(v)}</t></is></c>`; }).join('') + '</row>'); return r; };
    const used = Object.values(prod).flatMap(p => Object.keys(p.sew || {})).sort();
    const d0 = E.toSerial([season.sewFrom, used[0], asOf].filter(Boolean).sort()[0]), d1 = Math.max(E.toSerial([season.weekTo, used[used.length - 1], asOf].filter(Boolean).sort().pop()), d0 + 27), nd = d1 - d0 + 1;
    const S = 25, e = S + nd, C = { ex: e, ey: e + 1, ez: e + 2, fa: e + 3, fb: e + 4, fc: e + 5, fd: e + 6, fe: e + 7, ff: e + 8 }, L = colName;
    const H = ['Line No', 'PLM No', 'Style', 'Season', 'Product Description', 'Style image', 'PO', 'Color', '1st ETD Date', '1st ETD Qty', '2nd ETD Date', '2nd ETD Qty', '3rd ETD Date', '3rd ETD Qty', '4th ETD Date', '4th ETD Qty', 'PO Qty', 'With Percentage', 'PPM Date', 'Input date', '2nd Input date', '3rd Input date', 'Cutting', 'Balance'];
    const head = () => {
      const c = {}, u = {}; H.forEach((h, i) => { c[i + 1] = T(1, h); u[i + 1] = T(1, ''); });
      for (let i = 0; i < nd; i++) { c[S + i] = T(1, 'Sew Date'); u[S + i] = T(2, d0 + i); }
      [['ex', 'Total Sew'], ['ey', 'Washed'], ['ez', 'Balance'], ['fa', 'Finishing Qty'], ['fb', 'Fin. Balance'], ['fc', 'Packing Qty'], ['fd', 'Balance'], ['fe', 'Final'], ['ff', 'Remarks']].forEach(([k, h]) => { c[C[k]] = T(1, h); u[C[k]] = T(1, k === 'fe' ? 'Inspection' : ''); });
      put(c, 30); put(u);
    };
    put({ 1: T(6, season.company || '') }, 24); put({ 1: T(0, 'Daily Production Tracking & Status Chart') });
    put({ 3: T(0, 'Buyer:'), 5: T(0, season.buyer || ''), 8: T(0, 'Report Date:'), 9: T(5, E.toSerial(asOf)) }); put({});
    head();
    const order = [...new Set(season.blocks.map(b => b.plm))], totals = []; let first = true;
    const sumCols = [10, 12, 14, 16, 17, 18];
    for (const plm of order) {
      const bs = season.blocks.filter(b => b.plm === plm && b.rows.length), rng = [], acc = {}; if (!bs.length) continue;
      bs.forEach((b, bi) => {
        if (!first) head(); first = false; const r0 = lines.length + 1;
        b.rows.forEach((r, i) => {
          const n = lines.length + 1, rp = prod[r.id] || {}, t = E.rowTotals(r, rp), c = {};
          for (let k = 1; k <= 24; k++) c[k] = T(3, '');
          if (!i) { [b.line, isFinite(b.plm) && b.plm !== '' ? +b.plm : b.plm, b.style, season.name, b.desc].forEach((v, k) => { c[k + 1] = T(3, v); }); c[19] = T(5, E.toSerial(b.ppm)); (b.input || []).forEach((d, k) => { c[20 + k] = T(5, E.toSerial(d)); }); }
          c[7] = T(3, r.po); c[8] = T(3, r.color);
          (r.etd || []).forEach(([d, q], k) => { c[9 + 2 * k] = T(5, E.toSerial(d)); c[10 + 2 * k] = T(4, q || ''); });
          const es = E.sum((r.etd || []).map(v => +v[1] || 0)); c[17] = es === r.qty ? F(4, `SUM(J${n},L${n},N${n},P${n})`, r.qty) : T(4, r.qty); c[18] = F(4, `Q${n}*(1+5%)`, r.qty * 1.05);
          c[23] = T(4, t.cut); c[24] = F(4, `W${n}-Q${n}`, t.cut - r.qty);
          for (let k = 0; k < nd; k++) c[S + k] = T(4, (rp.sew || {})[E.toIso(d0 + k)] ?? '');
          const sf = `SUM(${L(S)}${n}:${L(e - 1)}${n})`, bsw = (r.base || {}).sew || 0;
          c[C.ex] = F(4, bsw ? `${sf}+${bsw}` : sf, t.sew); c[C.ey] = T(4, t.wash); c[C.ez] = F(4, `W${n}-${L(C.ex)}${n}`, t.cut - t.sew); c[C.fa] = T(4, t.fin); c[C.fb] = F(4, `${L(C.ex)}${n}-${L(C.fa)}${n}`, t.sew - t.fin); c[C.fc] = T(4, t.pack); c[C.fd] = T(4, ''); c[C.fe] = T(3, r.final); c[C.ff] = T(3, r.remarks);
          put(c); for (const k in c) if (+k >= 10 && typeof c[k].v === 'number' && (+k >= 23 || (!bi && sumCols.includes(+k)))) acc[k] = (acc[k] || 0) + c[k].v;
        });
        rng.push([r0, lines.length]); if (b.rows.length > 1) for (const k of [1, 2, 3, 4, 5, 6, 19, 20, 21, 22]) merges.push(`${L(k)}${r0}:${L(k)}${lines.length}`);
      });
      const n = lines.length + 1, c = {}; for (let k = 1; k <= C.ff; k++) c[k] = T(7, '');
      c[2] = T(7, `PLM ${plm} TOTAL`); const f = (k, rs) => F(7, `SUM(${rs.map(([a, b]) => `${L(k)}${a}:${L(k)}${b}`).join(',')})`, acc[k] || 0);
      for (const k of sumCols) c[k] = f(k, rng.slice(0, 1)); c[23] = f(23, rng); c[24] = F(7, `W${n}-Q${n}`, (acc[23] || 0) - (acc[17] || 0));
      for (let k = S; k <= C.fc; k++) c[k] = f(k, rng); c[C.fd] = F(7, `Q${n}-${L(C.fc)}${n}`, (acc[17] || 0) - (acc[C.fc] || 0)); put(c); totals.push(c);
    }
    const g = {}, last = lines.length; for (let k = 1; k <= C.ff; k++) g[k] = T(8, ''); g[2] = T(8, 'GRAND TOTAL');
    for (const k of [...sumCols, 23, 24, ...Array.from({ length: C.fd - S + 1 }, (_, i) => S + i)]) g[k] = F(8, `SUMIF($B$7:$B$${last},"PLM*TOTAL",${L(k)}$7:${L(k)}$${last})`, E.sum(totals.map(t => t[k].v || 0))); put(g);
    const wd = [9.6, 11, 9.3, 10.3, 24, 14, 34, 28, 12, 10, 12, 10, 12, 10, 12, 10, 10, 13, 12, 12, 12, 12, 11, 11], cols = wd.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('') + `<col min="25" max="${e - 1}" width="11" customWidth="1"/><col min="${e}" max="${C.fe}" width="12" customWidth="1"/><col min="${C.ff}" max="${C.ff}" width="26" customWidth="1"/>`;
    const X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n', NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"', RN = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const al = (h, w) => `<alignment horizontal="${h}" vertical="center"${w ? ' wrapText="1"' : ''}/>`, xf = (n, f, fl, b, a) => `<xf numFmtId="${n}" fontId="${f}" fillId="${fl}" borderId="${b}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">${a}</xf>`;
    const styles = `${X}<styleSheet ${NS}><numFmts count="3"><numFmt numFmtId="164" formatCode="d\\-mmm\\-yy"/><numFmt numFmtId="165" formatCode="#,##0;\\-#,##0;0"/><numFmt numFmtId="166" formatCode="ddd\\ d\\-mmm"/></numFmts><fonts count="4"><font><sz val="10"/><name val="Calibri"/></font><font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font><font><b/><sz val="10"/><name val="Calibri"/></font><font><b/><sz val="16"/><name val="Calibri"/></font></fonts><fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${['FF1F3864', 'FFDDEBF7', 'FFFFE699'].map(c => `<fill><patternFill patternType="solid"><fgColor rgb="${c}"/></patternFill></fill>`).join('')}</fills><borders count="2"><border/><border>${['left', 'right', 'top', 'bottom'].map(s => `<${s} style="thin"><color rgb="FFBFBFBF"/></${s}>`).join('')}</border></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="9">${xf(0, 0, 0, 0, al('left'))}${xf(0, 1, 2, 1, al('center', 1))}${xf(166, 1, 2, 1, al('center'))}${xf(0, 0, 0, 1, al('center', 1))}${xf(165, 0, 0, 1, al('center'))}${xf(164, 0, 0, 1, al('center'))}${xf(0, 3, 0, 0, al('left'))}${xf(165, 2, 3, 1, al('center'))}${xf(165, 2, 4, 1, al('center'))}</cellXfs></styleSheet>`;
    const sheet = `${X}<worksheet ${NS}><sheetViews><sheetView workbookViewId="0" zoomScale="85"><pane xSplit="8" ySplit="6" topLeftCell="I7" activePane="bottomRight" state="frozen"/></sheetView></sheetViews><cols>${cols}</cols><sheetData>${lines.join('')}</sheetData>${merges.length ? `<mergeCells count="${merges.length}">${merges.map(m => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : ''}</worksheet>`;
    const nm = x(season.name.replace(/[\\/?*[\]:]/g, ' ').replace(/^'|'$/g, '').slice(0, 31) || 'Season');
    return Z.zipSync(Object.fromEntries(Object.entries({
      '[Content_Types].xml': `${X}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
      '_rels/.rels': `${X}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${RN}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
      'xl/workbook.xml': `${X}<workbook ${NS} xmlns:r="${RN}"><sheets><sheet name="${nm}" sheetId="1" r:id="rId1"/></sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`,
      'xl/_rels/workbook.xml.rels': `${X}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${RN}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${RN}/styles" Target="styles.xml"/></Relationships>`,
      'xl/styles.xml': styles, 'xl/worksheets/sheet1.xml': sheet,
    }).map(([k, v]) => [k, enc.encode(v)])));
  }
  return { read, merge: mergeSafe, write, toDate, keyOf };
})();
if (typeof module !== 'undefined') module.exports = Book;
