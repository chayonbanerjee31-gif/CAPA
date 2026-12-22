/* Dashboard calculation engine. A port of the workbook's Dashboard sheet formulas.
   Dates inside the engine are Excel serial numbers; stored data uses ISO strings. */
const Engine = (() => {
  const DEFAULTS = {
    ppmLead: 3, wfpLead: 7, sewHour: 100, workHours: 10, cutWipDays: 3, backlogDays: 2,
    highSew: 1500, weekend: '0000100', delTol: 0.05, ppmDays: 45, inputDays: 40, alertDays: 5,
    subDays: 10, sewLockDays: 2, newSewDays: 3, lc1: 0.5, lc2: 0.7, lc3: 0.85,
  };
  const PROCS = ['cut', 'sew', 'wash', 'fin', 'pack'];
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const ORD = ['1st', '2nd', '3rd', '4th'];

  const toSerial = iso => iso ? Math.round(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 864e5) + 25569 : '';
  const toIso = n => new Date((n - 25569) * 864e5).toISOString().slice(0, 10);
  const parts = n => { const d = new Date((n - 25569) * 864e5); return { d: d.getUTCDate(), m: d.getUTCMonth(), y: d.getUTCFullYear(), w: d.getUTCDay() }; };
  const p2 = n => String(n).padStart(2, '0');
  const fDM = n => { const p = parts(n); return `${p2(p.d)}-${MON[p.m]}`; };
  const fDMY = n => `${fDM(n)}-${p2(parts(n).y % 100)}`;
  const fLong = n => `${DOW[parts(n).w]}, ${fDM(n)}-${parts(n).y}`;
  const round = (x, dp = 0) => { const k = 10 ** dp; return Math.sign(x) * Math.round(+(Math.abs(x) * k).toPrecision(14)) / k; };
  const roundUp = x => Math.sign(x) * Math.ceil(+Math.abs(x).toPrecision(14));
  const num = x => round(x).toLocaleString('en-US');
  const fix = (x, dp) => round(x, dp).toFixed(dp);
  const pct = x => fix(x * 100, 1) + '%';
  const kqty = q => q >= 1e6 ? fix(q / 1e6, 1) + 'M' : q >= 1e4 ? fix(q / 1e3, 0) + 'K' : q >= 1e3 ? fix(q / 1e3, 1) + 'K' : fix(q, 0);
  const uniq = a => [...new Set(a)];
  const sum = a => a.reduce((x, y) => x + (y || 0), 0);
  const isN = x => typeof x === 'number' && !Number.isNaN(x);

  const isOff = (n, wk) => wk[(parts(n).w + 6) % 7] === '1';
  function workday(start, days, wk) {
    if (!wk.includes('0')) return start + days;
    let d = start; const step = Math.sign(days);
    for (let left = Math.abs(days); left > 0;) { d += step; if (!isOff(d, wk)) left--; }
    return d;
  }
  function netdays(a, b, wk) {
    if (a > b) return -netdays(b, a, wk);
    let n = 0; for (let d = a; d <= b; d++) if (!isOff(d, wk)) n++;
    return n;
  }

  const cleanColor = s => String(s || '').replace(/[\r\n]+/g, ' ').trim().replace(/ {2,}/g, ' ');
  /** A line counts as planned when it ends in a digit and is not a "TBC" placeholder. */
  const planned = line => { const x = String(line || '').trim(); return /\d$/.test(x) && !/^TBC/i.test(x) ? x : ''; };

  /** Total of one process for one colour row: opening balance plus all dated entries. */
  function rowTotals(row, rp) {
    const t = {};
    for (const k of PROCS) t[k] = ((row.base || {})[k] || 0) + sum(Object.values((rp || {})[k] || {}));
    return t;
  }
  function lastSewDate(season, prod) {
    let m = '';
    for (const b of season.blocks) for (const r of b.rows) for (const [d, q] of Object.entries((prod[r.id] || {}).sew || {})) if (q > 0 && d > m) m = d;
    return m;
  }

  function compute(season, prod, settings, opt) {
    const S = { ...DEFAULTS, ...(settings || {}) };
    const wk = S.weekend, AsOf = opt.asOf, Today = opt.today, upd = opt.updDate || Today;
    const rate0 = S.sewHour * S.workHours, lcLoss = 3 - S.lc1 - S.lc2 - S.lc3, keep = 1 - S.delTol;

    // ---- line blocks
    const blocks = season.blocks.filter(b => b.rows.length).map(b => {
      const day = new Map(), etd = new Map();
      const rows = b.rows.map(r => {
        const rp = prod[r.id] || {}, tot = rowTotals(r, rp), sew = new Map();
        for (const [d, q] of Object.entries(rp.sew || {})) { const n = toSerial(d); if (q) sew.set(n, q); day.set(n, (day.get(n) || 0) + q); }
        const etds = (r.etd || []).map(([d, q]) => [toSerial(d) || 0, +q || 0]);
        for (const [d, q] of etds) if (d > 0) etd.set(d, (etd.get(d) || 0) + q);
        return { r, rp, tot, sew, etds, qty: +r.qty || 0, color: cleanColor(r.color) };
      });
      const dates = [...etd.keys()].sort((x, y) => x - y);
      const run = [...day].filter(([, q]) => q > 0).map(([d]) => d).sort((x, y) => x - y);
      let avg7 = 0; { const from = workday(AsOf, -7, wk), v = [...day].filter(([d, q]) => d > from && d <= AsOf && q > 0).map(x => x[1]); if (v.length) avg7 = sum(v) / v.length; }
      return {
        b, rows, day, run, avg7, line: planned(b.line), plm: b.plm, style: b.style || '',
        dates: [0, 1, 2, 3].map(i => dates[i] || ''), dq: [0, 1, 2, 3].map(i => dates[i] ? etd.get(dates[i]) : 0), nDates: dates.length,
        ppm: toSerial(b.ppm), input: toSerial((b.input || [])[0]),
        qty: sum(rows.map(x => x.qty)), ...Object.fromEntries(PROCS.map(k => [k, sum(rows.map(x => x.tot[k]))])),
      };
    });
    const runText = ds => {
      const seg = [];
      ds.forEach((d, i) => { const p = ds[i - 1]; if (i && !(d - p > 1 && netdays(p + 1, d - 1, wk) > 0)) seg[seg.length - 1][1] = d; else seg.push([d, d]); });
      const t = n => `${parts(n).d} ${MON[parts(n).m]}`;
      return seg.map(([a, b]) => a === b ? t(a) : parts(a).m === parts(b).m && parts(a).y === parts(b).y ? `${parts(a).d}-${t(b)}` : `${t(a)}-${t(b)}`).join(', ');
    };

    // ---- PLM level (order qty counted once, production added over lines)
    const plms = uniq(blocks.map(b => b.plm)).map(plm => {
      const bs = blocks.filter(b => b.plm === plm), P = { plm, style: bs[0].style };
      P.lines = uniq(bs.map(b => b.line).filter(Boolean)); P.nl = P.lines.length;
      P.qty = Math.max(0, ...bs.map(b => b.qty));
      for (const k of PROCS) P[k] = sum(bs.map(b => b[k]));
      P.rate = sum(bs.map(b => b.avg7));
      P.etd = bs[0].dates; P.nd = Math.max(1, P.etd.filter(isN).length);
      const mn = k => { const v = bs.map(b => b[k]).filter(isN); return v.length ? Math.min(...v) : ''; };
      P.ppm = mn('ppm'); P.input = mn('input');
      P.eq = [0, 1, 2, 3].map(i => Math.max(0, ...bs.map(b => b.dq[i])));
      const any = sum(P.eq) > 0; P.cum = [0, 1, 2, 3].map(i => any ? sum(P.eq.slice(0, i + 1)) : P.qty * (i + 1) / P.nd);
      P.runDays = sum(bs.map(b => b.run.length));
      const dd = new Map(); bs.forEach(b => b.day.forEach((q, d) => dd.set(d, (dd.get(d) || 0) + q)));
      const rd = [...dd.values()].filter(q => q > 0).length; P.avg = rd ? sum([...dd.values()]) / rd : 0;
      P.lineDays = bs.filter(b => b.line).map(b => ({ line: b.line, days: b.run.length, dates: runText(b.run) }));

      P.stage = P.qty > 0 && P.pack >= P.qty * keep ? 'Packed' : Math.max(P.sew, P.wash, P.fin, P.pack) > 0 ? 'Bulk Production'
        : P.nl === 0 ? 'Line Not Planned' : P.ppm === '' ? 'PPM Pending' : 'Awaiting Sewing Input';

      const hasEtd = P.etd[0] !== '', start0 = Math.max(AsOf + 1, isN(P.input) ? P.input : workday(isN(P.ppm) ? P.ppm : AsOf, S.ppmLead, wk));
      // lines needed when no line is planned yet
      let need = '';
      if (hasEtd) need = roundUp(Math.max(...P.etd.map((d, i) => {
        const rq = P.cum[i] * keep - P.sew; if (d === '' || rq <= 0) return 0;
        const fin = workday(d, -S.wfpLead, wk), wd = (fin < start0 ? 0 : netdays(start0, fin, wk)) - (P.sew > 0 ? 0 : lcLoss);
        return wd <= 0 ? 0 : rq / (wd * rate0);
      })));
      P.linesNeeded = need;
      P.inputBy = '';
      const nl = P.nl > 0 ? P.nl : need || 0;
      if (hasEtd && nl) {
        const v = P.etd.map((d, i) => { const rq = P.cum[i] * keep - P.sew; return d === '' || rq <= 0 ? 99999 : workday(workday(d, -S.wfpLead, wk), -(roundUp(rq / (nl * rate0) + (P.sew > 0 ? 0 : lcLoss)) - 1), wk); });
        if (Math.min(...v) !== 99999) P.inputBy = Math.min(...v);
      }
      P.ppmBy = '';
      if (hasEtd) { const x = P.etd[0] - S.ppmDays, inp = isN(P.input) ? P.input : P.inputBy; P.ppmBy = inp === '' ? x : Math.min(x, workday(inp, -S.ppmLead, wk)); }

      const done = Math.max(P.sew, P.wash, P.fin, P.pack);
      P.st = P.etd.map((d, i) => {
        if (d === '' || !P.cum[i]) return '';
        const due = P.cum[i] * keep, started = done > 0 || P.rate > 0, rate = started ? P.rate : P.nl * rate0;
        const strt = started ? AsOf + 1 : start0, fin = workday(d, -S.wfpLead, wk), wd = fin < strt ? 0 : netdays(strt, fin, wk);
        const eff = Math.max(0, wd - (started ? 0 : lcLoss));
        return P.pack >= due ? 'OK' : d < AsOf ? 'LATE' : done >= due || done + rate * eff >= due ? 'ON TRACK' : 'AT RISK';
      });
      const nx = P.st.findIndex(s => s && s !== 'OK');
      P.nextEtd = nx < 0 ? '' : P.etd[nx]; P.nextDue = nx < 0 ? '' : P.cum[nx];
      P.req = nx < 0 ? '' : Math.max(0, P.nextDue - done) / Math.max(1, netdays(AsOf + 1, workday(P.nextEtd, -S.wfpLead, wk), wk));
      P.overall = P.stage === 'Packed' ? 'READY' : P.st.includes('LATE') ? 'LATE' : P.st.includes('AT RISK') ? 'AT RISK' : P.st.every(s => s === 'OK' || s === '') ? 'READY' : 'ON TRACK';
      const lab = w => P.st.map((s, i) => s === w ? ORD[i] : '').filter(Boolean).join(', '), lp = lab('LATE'), rp = lab('AT RISK');
      P.status = P.overall === 'READY' || P.overall === 'ON TRACK' ? P.overall : [lp && `LATE (${lp})`, rp && `AT RISK (${rp})`].filter(Boolean).join(' / ');
      P.rec = recommend(P, done);

      // sewing check (possible subcontract)
      const gap = Math.max(0, Math.max(P.wash, P.fin, P.pack) - P.sew);
      let short = 0;
      if (P.nextEtd !== '' && P.nextEtd >= AsOf && P.nextEtd - AsOf <= S.subDays) {
        const rate = P.rate > 0 ? P.rate : Math.max(P.nl, 1) * rate0;
        short = Math.max(0, round(P.nextDue * keep - P.sew - rate * Math.max(0, netdays(AsOf + 1, workday(P.nextEtd, -S.wfpLead, wk), wk))));
      }
      P.chk = gap > 0 ? { p: 1, t: 'Possible subcontract – wash/pack > sewn', q: gap }
        : short > 0 ? { p: 2, t: `Capacity short – ETD ${fDM(P.nextEtd)} (${P.nextEtd - AsOf}d left)`, q: short }
        : isN(P.etd[0]) && P.etd[0] < AsOf && P.runDays === 0 && P.sew > 0 ? { p: 3, t: 'No daily sewing record – ETD passed', q: P.sew }
        : P.sew > P.cut ? { p: 4, t: 'Check: sewn > cut', q: P.sew - P.cut } : null;
      return P;
    });

    function recommend(P, done) {
      const od = d => d === '' ? '' : fDM(d) + (d < AsOf ? ', overdue' : ''), rt = P.rate, av = P.avg, rq = P.req || 0;
      if (P.stage === 'Line Not Planned') return 'Plan sewing line and conduct PPM by ' + od(P.ppmBy);
      if (P.stage === 'PPM Pending') return 'Conduct PPM by ' + od(P.ppmBy);
      if (P.stage === 'Awaiting Sewing Input') return 'Give sewing input by ' + od(P.inputBy);
      if (P.pack >= P.qty * keep) return 'Ready, book shipment';
      const lim = S.backlogDays * Math.max(rt, rate0), out = [], T = ' per day';
      if (P.cut < P.qty && P.cut - P.sew < S.cutWipDays * Math.max(rt, rate0)) out.push(`Push cutting, only ${num(Math.max(0, P.cut - P.sew))} pcs ready for sewing`);
      const rem = Math.max(0, (P.nextDue || 0) - done), lsd = isN(P.nextEtd) ? workday(P.nextEtd, -S.wfpLead, wk) : '', sp = Math.max(rt, av);
      if (!(rq < 1 || rem <= 0 || sp <= 0) && !(rt >= rq && av >= rq)) {
        let t = rt >= rq ? `Sewing speed improving, keep current speed of ${num(rt)}${T}, average is ${num(av)}${T}, need ${num(rq)}${T}`
          : av >= rq ? `Sewing speed dropped, current ${num(rt)}${T} is below need of ${num(rq)}${T}, bring it back to average ${num(av)}${T}`
          : `Sewing too slow, need ${num(rq)}${T}, current ${num(rt)}${T}, average ${num(av)}${T}, short by ${num(rq - sp)}${T}, add a line or overtime`;
        const pf = workday(AsOf, roundUp(rem / sp), wk);
        if (lsd !== '' && pf > lsd) t += `. At this speed sewing will finish on ${fDM(pf)}, ${netdays(lsd + 1, pf, wk)} working days after the last safe date ${fDM(lsd)}`;
        out.push(t);
      }
      if (P.sew - P.wash > lim) out.push(`Wash backlog ${num(P.sew - P.wash)} pcs`);
      if (P.wash - P.fin > lim) out.push(`Finishing backlog ${num(P.wash - P.fin)} pcs`);
      if (P.fin - P.pack > lim) out.push(`Packing backlog ${num(P.fin - P.pack)} pcs, add packers`);
      return out.length ? out.join('. ') : P.overall === 'LATE' ? 'ETD passed, agree new ship date with buyer' : 'On track, keep going';
    }

    // ---- colour level (sections 6 recommendation-2 and 8)
    const colours = new Map();
    for (const b of blocks) for (const x of b.rows) {
      if (!x.color) continue;
      const k = (b.plm + '|' + x.color).toUpperCase();
      if (!colours.has(k)) colours.set(k, { plm: b.plm, color: x.color, style: b.style, rows: [], cut: 0, sew: 0, wash: 0, fin: 0, pack: 0, day: new Map() });
      const c = colours.get(k); c.rows.push({ ...x, line: b.line });
      for (const p of PROCS) c[p] += x.tot[p];
      x.sew.forEach((q, d) => c.day.set(d, (c.day.get(d) || 0) + q));
    }
    for (const c of colours.values()) {
      const mx = Math.max(...c.rows.map(x => x.qty)), rep = c.rows.find(x => x.qty === mx);
      const days = [...c.day].filter(([, q]) => q > 0).length;
      const first = c.rows.flatMap(x => [...x.sew].filter(([, q]) => q > 0).map(([d]) => d)); c.first = first.length ? Math.min(...first) : '';
      c.avg = days ? c.sew / days : 0;
      const dts = uniq(rep.etds.map(e => e[0]).filter(d => d > 0)).sort((a, b) => a - b), cumq = d => sum(rep.etds.filter(e => e[0] <= d).map(e => e[1]));
      c.next = dts.find(d => c.pack < cumq(d) * keep) || '';
      Object.assign(c, colourAdvice(c, rep, dts.length));
    }
    function colourAdvice(c, rep, cnt) {
      const po = String(rep.r.po || '').replace(/\n/g, ' ').trim(), hd = `${c.color} | PO ${po || '-'}`, dt = n => `${parts(n).d}-${MON[parts(n).m]}`;
      const R = (code, icon, t) => ({ code, icon, text: t });
      if (!cnt) return R(2, 'warn', `${hd} → no ETD date/qty entered, update it`);
      if (c.next === '') return R(0, 'done', `${hd} → all ETDs packed`);
      const e = c.next, due = sum(rep.etds.filter(x => x[0] <= e && x[0] > 0).map(x => x[1])), eq = sum(rep.etds.filter(x => x[0] === e).map(x => x[1]));
      const nd = roundUp(due * keep), ipd = e - S.inputDays, sdd = e - S.wfpLead, wl = sdd > AsOf ? netdays(AsOf + 1, sdd, wk) : 0;
      const bal = Math.max(0, nd - c.sew), rq = wl > 0 ? roundUp(bal / wl) : bal, cs = Math.max(0, c.cut - c.sew);
      const eh = `${hd} | ETD ${dt(e)}, ${num(eq)} pcs → `, cut = c.cut === 0 ? ', cutting not started' : c.cut < nd ? `, cut ${num(c.cut)} of ${num(nd)}` : '';
      if (AsOf > e) return R(3, 'bad', `${eh}ETD passed, packed ${num(c.pack)} of ${num(nd)}, inform buyer`);
      if (c.sew >= nd) return c.pack >= nd ? R(1, 'ok', `${eh}packed, ready to ship`) : AsOf >= sdd ? R(2, 'warn', `${eh}sewn, wash/finish/pack ${num(nd - c.pack)} by ${dt(e)}`) : R(1, 'ok', `${eh}sewn, pack ${num(nd - c.pack)} by ${dt(e)}`);
      if (c.sew === 0) return AsOf > ipd ? R(3, 'bad', `${eh}input late (due ${dt(ipd)}), start sewing now${cut}`) : R(AsOf >= ipd - S.alertDays ? 2 : 1, AsOf >= ipd - S.alertDays ? 'warn' : 'ok', `${eh}start input by ${dt(ipd)}${cut}`);
      if (AsOf > sdd) return R(3, 'bad', `${eh}sewing late, ${num(bal)} left (due ${dt(sdd)}), add line/OT`);
      if (c.avg < rq) return R(2, 'warn', `${eh}speed up: need ${num(rq)}/day, avg ${num(c.avg)}, ${num(bal)} left by ${dt(sdd)}`);
      if (c.cut < nd && cs < rq * S.cutWipDays) return R(2, 'warn', `${eh}push cutting: only ${num(cs)} cut ahead, ${num(nd - c.cut)} to cut`);
      return R(1, 'ok', `${eh}on track: ${num(bal)} left by ${dt(sdd)}, need ${num(rq)}/day, avg ${num(c.avg)}`);
    }
    for (const P of plms) P.rec2 = [...colours.values()].filter(c => c.plm === P.plm).sort((a, b) => b.code - a.code || (a.next || 1e9) - (b.next || 1e9)).map(({ code, icon, text }) => ({ code, icon, text }));

    // ---- section 1
    const total = sum(plms.map(p => p.qty)), T = Object.fromEntries(PROCS.map(k => [k, sum(plms.map(p => p[k]))]));
    const daily = new Map(), dayLines = new Map();
    for (const b of blocks) b.day.forEach((q, d) => { daily.set(d, (daily.get(d) || 0) + q); if (q > 0 && b.line) { if (!dayLines.has(d)) dayLines.set(d, new Set()); dayLines.get(d).add(b.line); } });
    const sewDates = uniq(blocks.flatMap(b => b.run)).sort((a, b) => a - b), lastSew = Math.max(0, ...sewDates.filter(d => d <= Today));
    const bad = plms.filter(p => p.overall === 'LATE' || p.overall === 'AT RISK');
    const ppms = plms.map(p => p.ppm).filter(isN), etds = plms.flatMap(p => p.etd).filter(isN);
    const key = {
      plms: plms.length, total, ...T, linesPlanned: uniq(blocks.map(b => b.line).filter(Boolean)).length, blocks: blocks.length,
      linesRunning: lastSew && dayLines.has(lastSew) ? dayLines.get(lastSew).size : 0, lastSew, bad: bad.map(p => p.plm),
      firstPpm: ppms.length ? Math.min(...ppms) : '', lastEtd: etds.length ? Math.max(...etds) : '',
    };
    key.periodTotal = key.firstPpm !== '' && key.lastEtd !== '' ? key.lastEtd - key.firstPpm : ''; key.daysLeft = key.lastEtd === '' ? '' : Math.max(0, key.lastEtd - AsOf);

    // ---- section 2
    const alerts = plms.map(p => {
      if (!isN(p.etd[0])) return null;
      const say = (name, have, d) => {
        if (isN(have) || d - AsOf > S.alertDays) return '';
        const n = Math.abs(d - AsOf), days = `${n} day${n === 1 ? '' : 's'}`;
        return d < AsOf ? `${name} OVERDUE by ${days} (due ${fDMY(d)})` : `${name} due on ${fDMY(d)} – ${n === 0 ? 'today' : days + ' left'}`;
      };
      const pd = p.etd[0] - S.ppmDays, id = p.etd[0] - S.inputDays, a = say('PPM', p.ppm, pd), b = say('Sewing Input', p.input, id);
      if (!a && !b) return null;
      return { sort: a ? pd : id, overdue: /OVERDUE/.test(a + b), text: `PLM ${p.plm} (${p.style}, 1st ETD ${fDMY(p.etd[0])}): ${[a, b].filter(Boolean).join('; ')}.` };
    }).filter(Boolean).sort((a, b) => a.sort - b.sort);

    // ---- section 3
    const weeks = [];
    {
      const all = [...daily.keys()].sort((a, b) => a - b);
      let s = toSerial(season.weekFrom), e = toSerial(season.weekTo);
      if (!s) { s = all[0] || AsOf; s += (4 - parts(s).w + 7) % 7; }
      e = Math.max(e || 0, all.length ? all[all.length - 1] : 0, s);
      const w = []; for (let d = s; d <= e; d += 7) w.push(d); if (w[w.length - 1] < e) w.push(e);
      const lim = Math.max(Today, 0, ...[...daily].filter(([, q]) => q > 0).map(([d]) => d));
      w.forEach((to, i) => {
        const lo = i ? w[i - 1] : to - 7;
        if (lo >= lim) return weeks.push({ to, qty: null, cum: null, lines: null });
        weeks.push({ to, qty: sum([...daily].filter(([d]) => d > lo && d <= to).map(x => x[1])), cum: sum([...daily].filter(([d]) => d <= to).map(x => x[1])), lines: Math.max(0, ...[...dayLines].filter(([d]) => d > lo && d <= to).map(x => x[1].size)) });
      });
    }

    // ---- section 5
    const high = blocks.flatMap(b => [...b.day].filter(([, q]) => q > S.highSew).sort((x, y) => x[0] - y[0]).map(([date, qty]) => ({ line: b.line || b.b.line, plm: b.plm, style: b.style, date, qty }))).sort((a, b) => b.date - a.date);

    // ---- section 7
    const alloc = plms.flatMap(p => { let c = 0; return p.eq.map((q, i) => { const b = c; c += q; const al = t => Math.max(0, Math.min(q, t - b)); return { p, i, d: p.etd[i], q, cut: al(p.cut), sew: al(p.sew), fin: al(p.fin) }; }).filter(x => x.q > 0 && isN(x.d)); });
    const ship = uniq(alloc.map(a => a.d)).sort((a, b) => a - b).map((d, n) => {
      const L = alloc.filter(a => a.d === d), r = { date: d, days: d - 1 - Today, plms: uniq(L.map(a => a.p.plm)).length };
      for (const k of ['q', 'cut', 'sew', 'fin']) r[k] = sum(L.map(a => a[k]));
      const fb = r.q - r.fin, sb = r.q - r.sew;
      r.status = fb <= 0 ? '✔ READY' : r.days < 0 ? `LATE – finish short ${num(fb)}` : sb > 0 ? `Sew bal ${num(sb)}` : `Finish bal ${num(fb)}`;
      const src = n ? L.filter(a => a.cut + a.sew > 0).map(a => `PLM ${a.p.plm} (${ORD[a.i]} ETD)`).join(', ') : '';
      if (src) r.status += '. From ' + src;
      return r;
    });

    // ---- section 8
    const starts = [...colours.values()].filter(c => c.first !== '' && AsOf - c.first >= 0 && AsOf - c.first < S.newSewDays).sort((a, b) => b.first - a.first || (a.plm > b.plm ? 1 : a.plm < b.plm ? -1 : a.color.localeCompare(b.color, 'en')))
      .map(c => ({ plm: c.plm, style: c.style, color: c.color, first: c.first, day: AsOf - c.first + 1, qty: sum(c.rows.map(x => x.sew.get(c.first))), lines: uniq(c.rows.filter(x => (x.sew.get(c.first) || 0) > 0).map(x => x.line)).join(', ') }));

    // ---- section 9 (one chosen date)
    const iso = toIso(upd), update = {};
    for (const k of PROCS) {
      const L = [];
      for (const b of blocks) for (const x of b.rows) {
        const q = (x.rp[k] || {})[iso]; if (!q) continue;
        const same = k === 'cut' && L.find(z => z.plm === b.plm && z.color === x.color);
        if (same) { same.qty += q; same.line += ', ' + b.b.line; } else L.push({ plm: b.plm, style: b.style, color: x.color, line: b.b.line, qty: q });
      }
      update[k] = { list: L, total: sum(L.map(x => x.qty)) };
    }

    const rank = { LATE: 1, 'AT RISK': 2, 'ON TRACK': 3, READY: 4 };
    return {
      S, asOf: AsOf, today: Today, upd, key, alerts, weeks, high, ship, starts, update, blocks, plms,
      risk: [...plms].sort((a, b) => rank[a.overall] * 1e5 + (a.etd[0] || 0) - rank[b.overall] * 1e5 - (b.etd[0] || 0)),
      check: plms.filter(p => p.chk).sort((a, b) => a.chk.p - b.chk.p || b.chk.q - a.chk.q),
      manyEtd: uniq(blocks.filter(b => b.nDates > 4).map(b => b.plm)),
    };
  }
  return { DEFAULTS, PROCS, compute, rowTotals, lastSewDate, toSerial, toIso, parts, fDM, fDMY, fLong, num, pct, kqty, cleanColor, planned, workday, netdays, isOff, sum };
})();
if (typeof module !== 'undefined') module.exports = Engine;
