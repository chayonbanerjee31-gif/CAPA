/* Screens and behaviour. */
(() => {
  const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const E = Engine, num = E.num, PROCS = E.PROCS;
  const NAME = { cut: 'Cutting', sew: 'Sewing', wash: 'Washing', fin: 'Finishing', pack: 'Packing' }, DONE = { cut: 'Cut', sew: 'Sewn', wash: 'Washed', fin: 'Finished', pack: 'Packed' };
  const mem = { get: k => { try { return JSON.parse(localStorage.getItem('sp.' + k)); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem('sp.' + k, JSON.stringify(v)); } catch {} } };
  const S = { rev: 0, docs: {}, role: '', today: '', sid: mem.get('sid'), view: 'entry', date: '', by: mem.get('by') || '', proc: mem.get('proc') || (innerWidth < 700 ? 'sew' : 'all'), line: '', q: '', all: false, asOf: '', upd: '', risk: 'ALL', rq: '', queue: mem.get('queue') || [], imp: null, boot: false };

  const data = k => (S.docs[k] || {}).data, rev = k => (S.docs[k] || {}).rev || 0;
  const seasons = () => Object.keys(S.docs).filter(k => k.startsWith('season:') && data(k)).map(k => ({ sid: k.slice(7), name: data(k).name })).sort((a, b) => b.name.localeCompare(a.name));
  const season = () => data('season:' + S.sid), prod = () => data('prod:' + S.sid) || {}, imgs = () => data('img:' + S.sid) || {}, settings = () => ({ ...E.DEFAULTS, ...(data('settings') || {}) });
  const sidOf = n => (n.replace(/[^A-Za-z0-9]+/g, '').slice(0, 24) || 'S' + [...n].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7).toString(36)).toUpperCase();
  const isMgr = () => S.role === 'manager', imgTag = (k, alt = '') => { const u = imgs()[k]; return u && /^data:image\//.test(u) ? `<img src="${esc(u)}" alt="${esc(alt)}">` : ''; };
  const addDays = (iso, n) => E.toIso(E.toSerial(iso) + n), dShort = iso => iso ? E.fDMY(E.toSerial(iso)) : '';
  const lineSort = (a, b) => a.localeCompare(b, 'en', { numeric: true });
  let toastT; const toast = (m, bad) => { const t = $('#toast'); t.textContent = m; t.className = bad ? 'bad' : ''; clearTimeout(toastT); toastT = setTimeout(() => t.textContent = '', bad ? 7000 : 3000); };
  const say = e => ({ 0: 'Server-এর সাথে সংযোগ নেই। Main PC-তে app চালু আছে কিনা দেখুন।', 401: 'আবার login করুন।', 403: 'Password ঠিক নয়।', 409: 'অন্য device থেকে এর মধ্যে data বদলেছে। নতুন data আনা হয়েছে, আবার চেষ্টা করুন।', 423: `${settings().sewLockDays} দিনের বেশি পুরনো তারিখ বন্ধ। Manager login দিয়ে ঠিক করতে হবে।`, 429: 'অনেকবার ভুল হয়েছে। ৫ মিনিট পরে চেষ্টা করুন।' })[e.code] || e.message;
  const save = (blob, name) => { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); };

  // ---------------------------------------------------------------- sync
  function merge(st) {
    let changed = S.role !== st.role || S.today !== st.today;
    if (S.today && S.date === S.today && st.today !== S.today) S.date = st.today;
    S.role = st.role; S.inputLocked = st.inputLocked; S.today = st.today; S.date ||= st.today;
    for (const [k, d] of Object.entries(st.docs || {})) { S.docs[k] = d; changed = true; }
    S.rev = st.rev; if (changed) S.queue.forEach(applyLocal);
    if (!season()) { S.sid = (seasons()[0] || {}).sid || null; }
    return changed;
  }
  async function pull(full) { if (full) { S.rev = 0; S.docs = {}; } const c = merge(await Api.state(S.rev)); S.boot = true; return c; }
  let busy = false;
  async function tick() {
    if (busy) return; busy = true;
    try { await flush(); const r = S.role; if (await pull()) { if (r !== S.role) render(); else refresh(); } setSync(); } catch (e) { e.code === 0 ? setSync('off') : toast(say(e), 1); } finally { busy = false; }
  }
  const setSync = st => { const el = $('#sync'); if (!el) return; st ||= S.queue.length ? 'busy' : ''; el.className = st; if (Api.temporary) { el.className = 'off'; el.textContent = '⚠ Preview: data save থাকবে না'; return; } el.textContent = st === 'off' ? `⚠ সংযোগ নেই${S.queue.length ? ` – ${S.queue.length}টি entry অপেক্ষায়` : ''}` : st === 'busy' ? 'Saving…' : Api.offline ? '✓ এই PC-তে saved' : '✓ Saved'; };
  const applyLocal = e => { const p = data('prod:' + e.sid); if (!p) return; const m = (p[e.row] ??= {})[e.k] ??= {}; if (e.q) m[e.date] = e.q; else delete m[e.date]; };
  async function flush() {
    while (S.queue.length) {
      const sid = S.queue[0].sid, batch = S.queue.filter(e => e.sid === sid).slice(0, 200);
      try { await Api.entries({ sid, by: S.by, entries: batch.map(({ row, label, k, date, q }) => ({ row, label, k, date, q })) }); }
      catch (e) {
        if (e.code === 0 || e.code === 507 || e.code >= 500) throw e;
        if (e.code === 401) { S.role = ''; render(); throw e; }
        S.queue = S.queue.filter(x => !batch.includes(x)); mem.set('queue', S.queue); toast('Save হয়নি: ' + say(e), 1); await pull(true); render(); continue;
      }
      S.queue = S.queue.filter(x => !batch.includes(x)); mem.set('queue', S.queue);
    }
  }
  async function putDocs(docs, event, backup) {
    await flush();
    try { await Api.docs({ by: S.by, event, backup, docs: Object.fromEntries(Object.entries(docs).map(([k, d]) => [k, { if: rev(k), data: d }])) }); }
    finally { await pull(true); }
  }
  const run = async (btn, fn) => { if (btn) btn.disabled = true; try { await fn(); } catch (e) { toast(say(e), 1); if (e.code === 401) { await pull(true).catch(() => {}); render(); } } finally { if (btn) btn.disabled = false; } };

  // ---------------------------------------------------------------- shell
  const VIEWS = [['entry', 'Daily Entry'], ['dash', 'Dashboard'], ['season', 'Season Data'], ['import', 'Excel Update'], ['settings', 'Settings']];
  function render() {
    const ss = seasons(), sn = season();
    const logo = sn && sn.logo ? imgTag(sn.logo) : '';
    $('#top').innerHTML = `<div class="brand">${logo}<span>Sparrow Production</span></div><nav>${VIEWS.map(([k, n]) => `<button data-view="${k}"${S.view === k ? ' aria-current="page"' : ''}>${n}${S.role === '' || (k !== 'entry' && !isMgr()) ? ' 🔒' : ''}</button>`).join('')}</nav>
      <div class="end"><span id="sync"></span>${ss.length ? `<select id="sid" aria-label="Season">${ss.map(s => `<option value="${esc(s.sid)}"${s.sid === S.sid ? ' selected' : ''}>${esc(s.name)}</option>`).join('')}</select>` : ''}${isMgr() || (S.role && S.inputLocked) ? '<button id="logout">Logout</button>' : ''}</div>`;
    setSync(); const m = $('#main');
    if (S.role === '' || (S.view !== 'entry' && !isMgr())) { m.innerHTML = loginView(); $('#pw').focus(); return; }
    if (!sn && !['import', 'settings'].includes(S.view)) { m.innerHTML = `<div class="card"><h1>এখনও কোনো season নেই</h1><p>প্রথমে Manager login করে <b>Excel Update</b> থেকে production ফাইলটি দিন।</p><p style="margin-top:12px"><button class="pri" data-view="import">Excel দিন</button></p></div>`; return; }
    ({ entry: entryView, dash: dashView, season: seasonView, import: importView, settings: settingsView })[S.view](m);
  }
  function refresh() { // new data arrived: redraw without disturbing typing
    if (S.view === 'entry' && $('.ent')) { if (S.docs['season:' + S.sid] !== entrySeason) { if ($('.ent :focus')) { paintEntry(); return; } render(); } else paintEntry(); }
    else if (S.view === 'dash' && isMgr() && !$('#main :focus')) render();
    else if (S.view === 'entry') render();
  }
  const loginView = () => `<form class="card login" id="login"><h1>${esc((VIEWS.find(v => v[0] === S.view) || [])[1])}</h1><p class="mut">${S.view === 'entry' ? 'খুলতে password দিন।' : 'এই অংশটি শুধু Manager-এর জন্য, password দিন।'}</p><label class="fld">Password<input id="pw" type="password" autocomplete="current-password" autocapitalize="off" spellcheck="false" required></label><label style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="showpw" style="width:auto;min-height:0">Password দেখাও</label><p id="pwmsg" class="tag bad" role="alert" hidden></p><button class="pri">Login</button></form>`;

  // ---------------------------------------------------------------- daily entry
  let entrySeason = null, rowsIx = new Map();
  const running = b => b.rows.some(r => { const p = prod()[r.id]; return (r.base && Object.values(r.base).some(Boolean)) || (p && PROCS.some(k => p[k] && Object.keys(p[k]).length)); }) || (b.input || []).some(d => d && d <= S.date);
  const locked = () => !isMgr() && E.toSerial(S.today) - E.toSerial(S.date) > settings().sewLockDays;
  function entryView(m) {
    entrySeason = S.docs['season:' + S.sid]; const sn = season(), lines = [...new Set(sn.blocks.map(b => b.line))].sort(lineSort);
    const q = S.q.trim().toLowerCase();
    const bs = sn.blocks.filter(b => (!S.line || b.line === S.line) && (S.all || q || S.line || running(b)) && (!q || [b.plm, b.style, b.desc, b.line, ...b.rows.flatMap(r => [r.color, r.po])].join(' ').toLowerCase().includes(q))).sort((a, b) => lineSort(a.line, b.line));
    const ps = S.proc === 'all' ? PROCS : [S.proc]; rowsIx = new Map();
    const lk = locked();
    m.innerHTML = `<div class="card bar"><div class="grow"><h1>Daily Entry</h1><p class="mut small">যে তারিখের কাজ, শুধু সেই দিনের qty লিখুন। Total নিজে যোগ হবে, লেখা মাত্র save হবে।</p></div>
      <label>তারিখ<span class="nw"><button data-day="-1" aria-label="আগের দিন">◀</button> <input type="date" id="date" value="${S.date}" max="${S.today}"> <button data-day="1" aria-label="পরের দিন"${S.date >= S.today ? ' disabled' : ''}>▶</button></span></label>
      <label>আপনার নাম<input id="by" value="${esc(S.by)}" maxlength="40" size="14" placeholder="নাম লিখুন"></label></div>
      ${S.date !== S.today ? `<div class="card ${lk ? 'tag bad' : 'tag warn'}">${lk ? `🔒 ${dShort(S.date)} বন্ধ: ${settings().sewLockDays} দিনের বেশি পুরনো data শুধু Manager বদলাতে পারবেন।` : `আপনি ${E.fLong(E.toSerial(S.date))} তারিখের data দেখছেন, আজকের নয়।`}</div>` : ''}
      <div class="procs">${['all', ...PROCS].map(k => `<button data-proc="${k}" aria-pressed="${S.proc === k}" style="border-left-color:${k === 'all' ? '#8a99a4' : `var(--${k})`}"><span class="mut small">${k === 'all' ? 'একসাথে' : NAME[k]}</span><b id="day-${k}">${k === 'all' ? 'সব' : ''}</b></button>`).join('')}</div>
      <div class="card bar"><label>Line<select id="fline"><option value="">সব line</option>${lines.map(l => `<option${l === S.line ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label><label class="grow">খুঁজুন<input id="fq" type="search" value="${esc(S.q)}" placeholder="PLM, Style, Color বা PO"></label><label style="display:flex;gap:8px;align-items:center;min-height:40px"><input type="checkbox" id="fall"${S.all ? ' checked' : ''} style="min-height:0"> যে line এখনও শুরু হয়নি সেগুলোও দেখাও</label><span class="mut small" style="padding-bottom:9px">${bs.length} / ${sn.blocks.length} line-style</span></div>
      ${bs.map(b => `<section class="card blk"><div class="hd">${imgTag(b.img, b.style)}<span class="lineno">${esc(b.line || 'No line')}</span><div><b>PLM ${esc(b.plm)} · ${esc(b.style)}</b><div class="mut small">${esc(b.desc)}</div></div></div><div class="scroll"><table class="ent"><thead><tr><th>Color / PO</th><th class="r">PO Qty</th>${ps.map(k => `<th class="r"><span class="dot" style="background:var(--${k})"></span>${NAME[k]}</th>`).join('')}</tr></thead><tbody>${b.rows.map(r => {
        rowsIx.set(r.id, { b, r });
        return `<tr data-row="${esc(r.id)}"><td><b>${esc(E.cleanColor(r.color))}</b><div class="mut small">${esc(r.po)}</div><div class="note"></div></td><td class="r">${num(r.qty)}</td>${ps.map(k => `<td class="e"><input inputmode="numeric" data-k="${k}" aria-label="${NAME[k]} ${esc(b.line)} ${esc(E.cleanColor(r.color))}" autocomplete="off"${lk ? ' disabled' : ''}><small></small></td>`).join('')}</tr>`;
      }).join('')}</tbody></table></div></section>`).join('') || '<p class="card">কিছু পাওয়া যায়নি। Filter বদলান, অথবা “শুরু হয়নি” টিক দিন।</p>'}`;
    paintEntry();
  }
  function paintEntry() {
    const p = prod(), day = Object.fromEntries(PROCS.map(k => [k, 0])), cutAll = new Map(), lineDay = new Map(), H = settings().highSew;
    for (const b of season().blocks) for (const r of b.rows) { const rp = p[r.id] || {}; for (const k of PROCS) day[k] += (rp[k] || {})[S.date] || 0; const ck = b.plm + '|' + E.cleanColor(r.color); cutAll.set(ck, (cutAll.get(ck) || 0) + E.rowTotals(r, rp).cut); lineDay.set(b, (lineDay.get(b) || 0) + ((rp.sew || {})[S.date] || 0)); }
    for (const k of PROCS) { const el = $('#day-' + k); if (el) el.textContent = num(day[k]); }
    for (const tr of $$('tr[data-row]')) {
      const x = rowsIx.get(tr.dataset.row); if (!x) continue; const rp = p[x.r.id] || {}, t = E.rowTotals(x.r, rp), src = { sew: 'cut', wash: 'sew', fin: 'wash', pack: 'fin' };
      for (const i of $$('input', tr)) { const k = i.dataset.k, v = (rp[k] || {})[S.date]; if (i !== document.activeElement) i.value = v ? v : ''; i.classList.toggle('has', !!v); i.nextElementSibling.textContent = `মোট ${num(t[k])}${src[k] ? ` / ${num(t[src[k]])}` : ''}`; }
      const n = [], ck = cutAll.get(x.b.plm + '|' + E.cleanColor(x.r.color));
      for (const [k, s] of Object.entries(src)) if (t[k] > t[s]) n.push(`${DONE[k]} (${num(t[k])}) > ${DONE[s]} (${num(t[s])})`);
      if (x.r.qty && ck > x.r.qty * 1.05) n.push(`সব line-এর Cut ${num(ck)}, PO +5% এর বেশি`); if (lineDay.get(x.b) > H && (rp.sew || {})[S.date]) n.push(`আজ এই line-এ sewing ${num(lineDay.get(x.b))}, সীমা ${num(H)}`);
      $('.note', tr).textContent = n.length ? '⚠ ' + n.join(' · ') : '';
    }
  }
  function setEntry(i) {
    const id = i.closest('tr').dataset.row, k = i.dataset.k, x = rowsIx.get(id), raw = i.value.trim().replace(/[০-৯]/g, d => '০১২৩৪৫৬৭৮৯'.indexOf(d)).replace(/,/g, '');
    if (raw && !/^-?\d{1,6}$/.test(raw)) { toast('শুধু পূর্ণ সংখ্যা লিখুন।', 1); paintAfter(i); return; }
    const q = +raw || 0, e = { sid: S.sid, row: id, label: `${x.b.line} · ${x.b.plm} · ${E.cleanColor(x.r.color)}`, k, date: S.date, q };
    if (q === (((prod()[id] || {})[k] || {})[S.date] || 0)) { paintAfter(i); return; }
    S.queue = S.queue.filter(o => !(o.sid === e.sid && o.row === id && o.k === k && o.date === e.date)).concat(e); mem.set('queue', S.queue);
    applyLocal(e); paintAfter(i); setSync('busy'); clearTimeout(setEntry.t); setEntry.t = setTimeout(tick, 350);
  }
  const paintAfter = i => { paintEntry(); const v = ((prod()[i.closest('tr').dataset.row] || {})[i.dataset.k] || {})[S.date]; i.value = v || ''; };

  // ---------------------------------------------------------------- dashboard
  const autoAsOf = () => { const p = prod(), sn = season(); let m = ''; for (const b of sn.blocks) for (const r of b.rows) for (const [d, q] of Object.entries((p[r.id] || {}).sew || {})) if (q > 0 && d > m && d <= S.today) m = d; return m || S.today; };
  let R = null;
  function dashView(m) {
    const sn = season(), as = S.asOf || autoAsOf(), upd = S.upd || S.today; R = E.compute(sn, prod(), settings(), { asOf: E.toSerial(as), today: E.toSerial(S.today), updDate: E.toSerial(upd) });
    const k = R.key, p = x => k.total ? x / k.total : 0, cfg = R.S, none = t => `<p class="tag ok" style="margin-top:10px">✔ ${t}</p>`;
    m.innerHTML = `<div class="card bar"><div class="grow"><h1>${esc(sn.company || 'Sparrow')} – Production Status</h1><p class="mut">${esc(sn.name)} · Buyer: ${esc(sn.buyer || '–')} · ${k.plms} PLMs · ${k.blocks} line blocks · আজ ${E.fLong(R.today)}</p></div>
      <label class="np">Report Date<input type="date" id="asof" value="${as}" max="${S.today}"></label>${S.asOf ? '<button class="np" id="asofauto">Auto</button>' : ''}<button class="np" id="print">Print / PDF</button></div>
    <section class="kpi" aria-label="Key figures"><div><span class="mut">Sewing progress</span><span class="hero"><b style="font-size:inherit;line-height:1">${E.pct(p(k.sew))}</b></span><div class="meter"><i style="width:${Math.min(100, p(k.sew) * 100)}%"></i></div><span>${num(k.sew)} pcs sewn, <span class="nw">${num(Math.max(0, k.total - k.sew))} pcs balance</span></span></div>
      <div><span class="mut">Total Order Qty</span><b>${num(k.total)}</b><span class="mut small">${k.plms} active PLMs</span></div><div><span class="mut">Cutting</span><b>${num(k.cut)}</b><span class="mut small">${E.pct(p(k.cut))} of total</span></div><div><span class="mut">Washed</span><b>${num(k.wash)}</b><span class="mut small">${E.pct(p(k.wash))} of total</span></div><div><span class="mut">Finished</span><b>${num(k.fin)}</b><span class="mut small">${E.pct(p(k.fin))} of total</span></div>
      <div><span class="mut">Packed</span><b>${num(k.pack)}</b><span class="mut small">${E.pct(p(k.pack))} of total</span></div><div><span class="mut">Lines planned / running</span><b>${k.linesPlanned} / ${k.linesRunning}</b><span class="mut small">${k.lastSew ? E.fDM(k.lastSew) : ''}</span></div><div><span class="mut">At Risk / Late</span><b${k.bad.length ? ' style="color:var(--red)"' : ''}>${k.bad.length} PLM</b><span class="mut small">${esc(k.bad.join(', '))}</span></div><div><span class="mut">Production period</span><b>${k.lastEtd === '' ? '–' : R.asOf > k.lastEtd ? 'Ended' : k.daysLeft + ' days left'}</b><span class="mut small">${k.periodTotal === '' ? '' : `of ${k.periodTotal} · ${E.fDMY(k.firstPpm)} → ${E.fDMY(k.lastEtd)}`}</span></div></section>
    <section class="card"><h2>PPM &amp; Input Alerts</h2><p class="mut small">PPM: ETD−${cfg.ppmDays}d · Input: ETD−${cfg.inputDays}d · ${cfg.alertDays} দিন আগে থেকে দেখায়, তারিখ না দেওয়া পর্যন্ত থাকে।</p>${R.alerts.length ? `<ul class="alerts">${R.alerts.map(a => `<li class="${a.overdue ? 'bad' : ''}">${a.overdue ? '⛔' : '⚠'} ${esc(a.text.replace('(, ', '('))}</li>`).join('')}</ul>` : none(`আগামী ${cfg.alertDays} দিনে কোনো PPM বা Input বাকি নেই`)}</section>
    <div class="two wide"><section class="card"><h2>Cumulative sewing vs Total Qty</h2><p class="mut small">প্রতি বৃহস্পতিবার পর্যন্ত মোট sewing (pcs)</p><div class="chart" id="c1"></div></section>
      <section class="card"><h2>Weekly Sewing &amp; Running Lines</h2><p class="mut small">Week = Friday → Thursday</p><div class="scroll"><table><thead><tr><th>Week ending</th><th class="r">Sewn (pcs)</th><th class="r">Cumulative</th><th class="r">%</th><th class="r">Max lines</th></tr></thead><tbody>${R.weeks.filter(w => w.qty !== null).map(w => `<tr class="${R.today <= w.to && R.today > w.to - 7 ? 'now' : ''}"><td>${E.fDMY(w.to)}</td><td class="r">${num(w.qty)}</td><td class="r">${num(w.cum)}</td><td class="r">${E.pct(p(w.cum))}</td><td class="r">${w.lines}</td></tr>`).join('')}</tbody></table></div></section></div>
    <div class="two"><section class="card"><h2>Sewing Check – Possible Subcontract (${R.check.length})</h2>${R.check.length ? `<div class="scroll"><table><thead><tr><th>PLM</th><th class="r">Sewn in-house</th><th class="r">Qty (pcs)</th><th>Result</th></tr></thead><tbody>${R.check.map(c => `<tr><td>${esc(c.plm)}</td><td class="r">${E.pct(c.qty ? c.sew / c.qty : 0)}</td><td class="r">${num(c.chk.q)}</td><td><span class="tag ${c.chk.p < 3 ? 'bad' : 'warn'}">${esc(c.chk.t)}</span></td></tr>`).join('')}</tbody></table></div>` : none('কোনো সমস্যা নেই')}</section>
      <section class="card"><h2>High Daily Sewing &gt; ${num(cfg.highSew)} pcs/line/day (${R.high.length})</h2>${R.high.length ? `<div class="scroll" style="max-height:320px;overflow:auto"><table><thead><tr><th>Date</th><th>Line</th><th>PLM</th><th>Style</th><th class="r">Qty</th></tr></thead><tbody>${R.high.map(h => `<tr><td class="nw">${E.fDMY(h.date)}</td><td class="nw">${esc(h.line)}</td><td>${esc(h.plm)}</td><td>${esc(h.style)}</td><td class="r">${num(h.qty)}</td></tr>`).join('')}</tbody></table></div>` : none('সীমার বেশি কোনো entry নেই')}</section></div>
    <section class="card"><div class="bar"><h2 class="grow">PLM / Style Risk &amp; Actions</h2><div class="chips np" id="rf"></div><label class="np"><input id="rq" type="search" value="${esc(S.rq)}" placeholder="PLM / Style" aria-label="PLM খুঁজুন"></label></div><div class="scroll"><table class="risk" id="risk"></table></div><p class="mut small" style="margin-top:8px">Green = On Track / Ready · Yellow = At Risk (এই গতিতে ETD miss হবে) · Red = Late (ETD পার, pack হয়নি)। প্রতিটি ETD আলাদা করে দেখা হয়, ${cfg.delTol * 100}% tolerance সহ।</p></section>
    <section class="card"><h2>ETD-wise Shipment Readiness</h2><p class="mut small">সবচেয়ে আগের ETD আগে qty পায়, বাড়তি qty পরের ETD-তে যায়।</p><div class="lg" style="margin-top:8px"><span><i style="background:#9aa3ab"></i>ETD Qty</span><span><i style="background:var(--cut)"></i>Cut covered</span><span><i style="background:var(--sew)"></i>Sewn covered</span><span><i style="background:var(--wash)"></i>Finished covered</span></div><div class="chart" id="c2"></div>
      <div class="scroll"><table><thead><tr><th>ETD</th><th class="r">Days in hand</th><th class="r">PLMs</th><th class="r">ETD Qty</th><th class="r">Cut</th><th class="r">Cut bal.</th><th class="r">Sewn</th><th class="r">Sew bal.</th><th class="r">Finished</th><th class="r">Fin. bal.</th><th class="r">Ready</th><th>Status</th></tr></thead><tbody>${[...R.ship, null].map(s => { const t = s || { q: E.sum(R.ship.map(x => x.q)), cut: E.sum(R.ship.map(x => x.cut)), sew: E.sum(R.ship.map(x => x.sew)), fin: E.sum(R.ship.map(x => x.fin)) }; return `<tr class="${s ? '' : 'tot'}"><td class="nw">${s ? E.fDMY(s.date) : 'TOTAL'}</td><td class="r">${s ? s.days : ''}</td><td class="r">${s ? s.plms : ''}</td>${[t.q, t.cut, t.q - t.cut, t.sew, t.q - t.sew, t.fin, t.q - t.fin].map(v => `<td class="r">${num(v)}</td>`).join('')}<td class="r">${E.pct(t.q ? t.fin / t.q : 0)}</td><td>${s ? `<span class="${s.status[0] === '✔' ? 'tag ok' : /^LATE/.test(s.status) ? 'tag bad' : ''}">${esc(s.status)}</span>` : ''}</td></tr>`; }).join('')}</tbody></table></div></section>
    <section class="card"><h2>New Sewing Start – PLM colour-wise (${R.starts.length})</h2><p class="mut small">প্রথম sewing থেকে ${cfg.newSewDays} দিন দেখায়</p>${R.starts.length ? `<div class="scroll"><table><thead><tr><th>PLM</th><th>Style</th><th>Colour</th><th>1st sewing day</th><th>Line(s)</th><th class="r">1st day qty</th><th>Day</th></tr></thead><tbody>${R.starts.map(s => `<tr><td>${esc(s.plm)}</td><td>${esc(s.style)}</td><td>${esc(s.color)}</td><td>${E.fDMY(s.first)}</td><td>${esc(s.lines)}</td><td class="r">${num(s.qty)}</td><td><span class="tag ${s.day === 1 ? 'ok' : ''}">Day ${s.day} of ${cfg.newSewDays}</span></td></tr>`).join('')}</tbody></table></div>` : none('নতুন কোনো sewing শুরু হয়নি')}</section>
    <section class="card"><div class="bar"><h2 class="grow">Daily Production Update – ${E.fLong(R.upd)}</h2><label class="np">তারিখ<input type="date" id="upd" value="${upd}" max="${S.today}"></label></div><div class="two" style="margin-top:12px">${PROCS.map(q => { const u = R.update[q]; return `<div><h3><span class="tag">${NAME[q]}</span> ${num(u.total)} pcs · ${u.list.length} line-colour</h3>${u.list.length ? `<div class="scroll" style="max-height:340px;overflow:auto"><table><thead><tr><th>PLM</th><th>Style</th><th>Colour</th><th>Line</th><th class="r">Qty</th></tr></thead><tbody>${u.list.map(x => `<tr><td>${esc(x.plm)}</td><td>${esc(x.style)}</td><td>${esc(x.color)}</td><td>${esc(x.line)}</td><td class="r">${num(x.qty)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="mut" style="margin:6px 0 14px">এই তারিখে কোনো entry নেই</p>'}</div>`; }).join('')}</div></section>`;
    paintRisk(); charts();
  }
  const pill = p => `<span class="tag ${p.overall === 'LATE' ? 'bad' : p.overall === 'AT RISK' ? 'warn' : 'ok'}">${esc(p.status)}</span>`;
  function paintRisk() {
    const c = { ALL: R.risk.length }; R.risk.forEach(p => c[p.overall] = (c[p.overall] || 0) + 1);
    $('#rf').innerHTML = ['ALL', 'LATE', 'AT RISK', 'ON TRACK', 'READY'].map(s => `<button data-risk="${s}" aria-pressed="${S.risk === s}">${s} ${c[s] || 0}</button>`).join('');
    const q = S.rq.trim().toLowerCase(), L = R.risk.filter(p => (S.risk === 'ALL' || p.overall === S.risk) && (!q || (p.plm + ' ' + p.style).toLowerCase().includes(q)));
    const pm = (p, k) => `<td class="pm">${E.pct(p.qty ? p[k] / p.qty : 0)} <span class="mut small">${p[k] ? '(' + E.kqty(p[k]) + ')' : ''}</span><div class="meter"><i style="width:${Math.min(100, Math.max(0, p.qty ? p[k] / p.qty * 100 : 0))}%"></i></div></td>`;
    $('#risk').innerHTML = `<thead><tr><th>#</th><th>PLM</th><th>Style</th><th>Status (by ETD)</th><th class="r">Total Qty</th><th>Cut</th><th>Sewn</th><th class="r">Avg/day</th><th>Washed</th><th>Finished</th><th>Packed</th></tr></thead><tbody>${L.map((p, i) => `<tr class="main"><td>${i + 1}</td><td><b>${esc(p.plm)}</b></td><td>${esc(p.style)}</td><td>${pill(p)}</td><td class="r">${E.kqty(p.qty)}</td>${pm(p, 'cut')}${pm(p, 'sew')}<td class="r">${num(p.avg)}</td>${pm(p, 'wash')}${pm(p, 'fin')}${pm(p, 'pack')}</tr><tr class="sub"><td></td><td colspan="10"><div class="subg"><div><h4>Line – Days in Line</h4>${p.lineDays.length ? [...p.lineDays].sort((a, b) => !a.days - !b.days).map(l => `<div><b>${esc(l.line)}</b>${l.days ? ` – ${l.days}d <span class="mut">(${l.dates})</span>` : ' <span class="mut">শুরু হয়নি</span>'}</div>`).join('') : 'no line'}</div><div><h4>Recommendation</h4>${esc(p.rec)}</div><div><h4>PO &amp; Colour-wise, next ETD</h4><ul>${p.rec2.slice(0, 3).map(li).join('')}</ul>${p.rec2.length > 3 ? `<details><summary>আরও ${p.rec2.length - 3}টি colour</summary><ul>${p.rec2.slice(3).map(li).join('')}</ul></details>` : ''}</div></div></td></tr>`).join('') || '<tr><td colspan="11">এই filter-এ কিছু নেই</td></tr>'}</tbody>`;
  }
  const li = x => `<li class="${x.icon}">${esc(x.text)}</li>`;
  const nice = m => { const e = 10 ** Math.floor(Math.log10(m || 1)); return [1, 2, 2.5, 5, 10].map(x => x * e).find(x => x >= m); };
  function charts() {
    const c1 = $('#c1'), c2 = $('#c2'); if (!c1 || !R) return;
    { const W = c1.clientWidth, H = 300, L = 48, B = 26, T = 18, Rr = 16, ws = R.weeks, tot = R.key.total, top = nice(Math.max(tot, 1) / 4) * 4, x = i => L + (W - L - Rr) * (ws.length > 1 ? i / (ws.length - 1) : .5), y = v => T + (H - T - B) * (1 - v / top), pts = ws.map((w, i) => [i, w.cum]).filter(p => p[1] !== null), step = Math.ceil(ws.length / Math.max(2, W / 80)), last = pts[pts.length - 1];
      c1.innerHTML = `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="Cumulative sewing by week against total order quantity">${[0, 1, 2, 3, 4].map(g => `<line x1="${L}" x2="${W - Rr}" y1="${y(top * g / 4)}" y2="${y(top * g / 4)}" stroke="#e3e8ec"/><text x="${L - 6}" y="${y(top * g / 4) + 4}" text-anchor="end">${E.kqty(top * g / 4)}</text>`).join('')}<line x1="${L}" x2="${W - Rr}" y1="${y(tot)}" y2="${y(tot)}" stroke="#566470" stroke-width="2" stroke-dasharray="6 4"/><text class="v" x="${L + 6}" y="${y(tot) - 6}">Total Qty ${num(tot)}</text>${ws.map((w, i) => i % step ? '' : `<text x="${x(i)}" y="${H - 6}" text-anchor="middle">${E.fDM(w.to)}</text>`).join('')}${pts.length ? `<path d="M${pts.map(p => `${x(p[0])},${y(p[1])}`).join('L')}" fill="none" stroke="var(--sew)" stroke-width="2.5" stroke-linejoin="round"/>${pts.map(p => `<circle cx="${x(p[0])}" cy="${y(p[1])}" r="4.5" fill="var(--sew)" stroke="#fff" stroke-width="2"/>`).join('')}<text class="v" x="${x(last[0])}" y="${y(last[1]) - 12}" text-anchor="${last[0] > ws.length * .6 ? 'end' : 'middle'}">${E.kqty(last[1])} (${E.pct(tot ? last[1] / tot : 0)})</text>` : ''}${ws.map((w, i) => `<rect x="${x(i) - (W - L) / ws.length / 2}" y="${T}" width="${(W - L) / ws.length}" height="${H - T - B}" fill="transparent" data-tip="${esc(`Week ending ${E.fDMY(w.to)}\n${w.cum === null ? 'এখনও আসেনি' : `এই সপ্তাহ: ${num(w.qty)} pcs, ${w.lines} lines\nমোট: ${num(w.cum)} pcs`}`)}"/>`).join('')}</svg>`; }
    { const n = R.ship.length; if (!n) { c2.innerHTML = '<p class="mut">ETD qty দেওয়া নেই</p>'; return; } const W = Math.max(c2.clientWidth, n * 62), H = 260, L = 48, B = 26, T = 20, top = nice(Math.max(...R.ship.map(s => s.q)) / 4) * 4, gw = (W - L - 8) / n, bw = Math.min(26, (gw - 14) / 4), y = v => T + (H - T - B) * (1 - v / top);
      c2.innerHTML = `<div class="scroll"><svg viewBox="0 0 ${W} ${H}" height="${H}" style="width:${W}px" role="img" aria-label="ETD quantity against cut, sewn and finished cover">${[0, 1, 2, 3, 4].map(g => `<line x1="${L}" x2="${W}" y1="${y(top * g / 4)}" y2="${y(top * g / 4)}" stroke="#e3e8ec"/><text x="${L - 6}" y="${y(top * g / 4) + 4}" text-anchor="end">${E.kqty(top * g / 4)}</text>`).join('')}${R.ship.map((s, i) => { const cx = L + gw * i + gw / 2, x0 = cx - bw * 2; return [[s.q, '#9aa3ab'], [s.cut, 'var(--cut)'], [s.sew, 'var(--sew)'], [s.fin, 'var(--wash)']].map(([v, c], j) => { const h = y(0) - y(v), r = Math.min(4, h, bw / 2); return v > 0 ? `<path d="M${x0 + j * bw + 1},${y(0)}v${-(h - r)}q0,${-r} ${r},${-r}h${bw - 2 - 2 * r}q${r},0 ${r},${r}v${h - r}z" fill="${c}"/>` : ''; }).join('') + `<text class="v" x="${x0 + bw / 2}" y="${y(s.q) - 6}" text-anchor="middle">${E.kqty(s.q)}</text><text x="${cx}" y="${H - 6}" text-anchor="middle">${E.fDM(s.date)}</text><rect x="${L + gw * i}" y="${T}" width="${gw}" height="${H - T - B}" fill="transparent" data-tip="${esc(`ETD ${E.fDMY(s.date)} (${s.days} দিন বাকি)\nETD Qty: ${num(s.q)}\nCut: ${num(s.cut)}\nSewn: ${num(s.sew)}\nFinished: ${num(s.fin)}`)}"/>`; }).join('')}</svg></div>`; }
  }

  // ---------------------------------------------------------------- season data
  let tab = 'styles', sq = '';
  function seasonView(m) {
    const sn = season(), q = sq.toLowerCase(), bs = sn.blocks.filter(b => !q || [b.plm, b.style, b.line, b.desc].join(' ').toLowerCase().includes(q)), pics = imgs().pics || {};
    m.innerHTML = `<div class="card bar"><div class="grow"><h1>Season Data – ${esc(sn.name)}</h1><p class="mut">${sn.blocks.length} line-style · ${new Set(sn.blocks.map(b => b.plm)).size} PLM. বড় পরিবর্তনের জন্য <b>Excel Update</b> ব্যবহার করুন, ছোট পরিবর্তন এখানেই।</p></div><button id="xl" class="pri">Excel download</button><button id="addblk">+ Style / Line</button><button id="snew">+ Season</button><button id="sedit">Season info</button></div>
      <div class="bar"><div class="chips"><button data-tab="styles" aria-pressed="${tab === 'styles'}">Style ও Line</button><button data-tab="pics" aria-pressed="${tab === 'pics'}">Line Pictures</button></div><label class="grow"><input id="sq" type="search" value="${esc(sq)}" placeholder="PLM, Style বা Line খুঁজুন" aria-label="খুঁজুন"></label></div>
      ${tab === 'styles' ? `<div class="card scroll"><table><thead><tr><th>Line</th><th>PLM</th><th>Style</th><th>Description</th><th class="r">Colours</th><th class="r">PO Qty</th><th>1st ETD</th><th>PPM</th><th>Input</th><th class="r">Sewn</th><th></th></tr></thead><tbody>${bs.map(b => { const e = b.rows.flatMap(r => (r.etd || []).map(x => x[0]).filter(Boolean)).sort()[0]; return `<tr><td class="nw"><b>${esc(b.line)}</b></td><td>${esc(b.plm)}</td><td>${esc(b.style)}</td><td>${esc(b.desc)}</td><td class="r">${b.rows.length}</td><td class="r">${num(E.sum(b.rows.map(r => +r.qty)))}</td><td class="nw">${dShort(e)}</td><td class="nw">${dShort(b.ppm) || '<span class="tag warn">নেই</span>'}</td><td class="nw">${dShort((b.input || [])[0]) || '<span class="tag warn">নেই</span>'}</td><td class="r">${num(E.sum(b.rows.map(r => E.rowTotals(r, prod()[r.id]).sew)))}</td><td><button data-edit="${esc(b.id)}">Edit</button></td></tr>`; }).join('')}</tbody></table></div>`
      : [...new Set(bs.map(b => b.plm))].map(plm => `<section class="card"><h2>PLM ${esc(plm)} · ${esc((bs.find(b => b.plm === plm) || {}).style)}</h2><div class="pics" style="margin-top:10px">${[['cutting', 'Cutting'], ['sewing', 'Sewing'], ['line', 'Daily Sewing Line'], ['finishing', 'Finishing']].map(([k, n]) => `<figure>${(pics[plm] || {})[k] && imgTag(pics[plm][k], n) || '<div class="no">ছবি নেই</div>'}<figcaption class="bar"><span class="grow small">${n}</span><button class="txt" data-pic="${esc(plm)}|${k}">ছবি দিন</button></figcaption></figure>`).join('')}</div></section>`).join('')}`;
  }
  const dlg = $('#dlg'); let edit = null;
  const openDlg = html => { dlg.innerHTML = html; if (!dlg.open) dlg.showModal(); };
  const blankRow = () => ({ id: '', po: '', color: '', etd: [['', 0], ['', 0], ['', 0], ['', 0]], qty: 0, base: {}, final: '', remarks: '' });
  function editBlock(b, isNew) {
    edit = { b: structuredClone(b), isNew, base: rev('season:' + S.sid) }; edit.b.input = [0, 1, 2].map(i => (b.input || [])[i] || ''); edit.b.rows.forEach(r => { r.etd = [0, 1, 2, 3].map(i => (r.etd || [])[i] || ['', 0]); }); drawEdit();
  }
  function drawEdit() {
    const b = edit.b, f = (k, l, t = 'text') => `<label class="fld">${l}<input type="${t}" data-f="${k}" value="${esc(b[k])}"></label>`;
    openDlg(`<div class="in"><h2>${edit.isNew ? 'নতুন Style / Line' : `Edit – ${esc(b.line)} · PLM ${esc(b.plm)}`}</h2><div class="grid">${f('line', 'Line No')}${f('plm', 'PLM No')}${f('style', 'Style')}${f('desc', 'Description')}${f('ppm', 'PPM Date', 'date')}${[0, 1, 2].map(i => `<label class="fld">${['1st', '2nd', '3rd'][i]} Input Date<input type="date" data-in="${i}" value="${esc(b.input[i])}"></label>`).join('')}<div class="fld">Style image<span class="bar">${imgTag(b.img).replace('<img', '<img style="height:44px"')}<button data-img>ছবি দিন</button></span></div></div>
      <div class="scroll"><table class="rows"><thead><tr><th>PO</th><th>Color</th>${['1st', '2nd', '3rd', '4th'].map(o => `<th>${o} ETD</th><th>${o} Qty</th>`).join('')}<th>PO Qty</th><th>Final Inspection</th><th>Remarks</th><th></th></tr></thead><tbody>${b.rows.map((r, i) => `<tr data-i="${i}"><td><textarea data-r="po">${esc(r.po)}</textarea></td><td><textarea data-r="color">${esc(r.color)}</textarea></td>${r.etd.map((e, j) => `<td><input type="date" data-e="${j},0" value="${esc(e[0])}"></td><td><input inputmode="numeric" data-e="${j},1" value="${e[1] || ''}"></td>`).join('')}<td><input inputmode="numeric" data-r="qty" value="${r.qty || ''}"></td><td><input data-r="final" value="${esc(r.final)}"></td><td><input data-r="remarks" value="${esc(r.remarks)}"></td><td><button class="del" data-delrow aria-label="Color বাদ দিন">✕</button></td></tr>`).join('')}</tbody></table></div><div><button data-addrow>+ Color</button></div>
      ${edit.isNew ? '' : `<label class="opt"><input type="checkbox" id="same" checked><span>একই PLM-এর অন্য line-গুলোতেও Style, Description, PO, ETD ও PO Qty একসাথে বদলাও</span></label>`}</div>
      <div class="ft">${edit.isNew ? '' : '<button class="del" data-delblk>Line-style মুছুন</button><button data-copy>নতুন line-এ copy</button>'}<button data-close>Cancel</button><button class="pri" data-saveblk>Save</button></div>`);
  }
  const cleanN = v => Math.max(0, Math.round(+String(v).replace(/[০-৯]/g, d => '০১২৩৪৫৬৭৮৯'.indexOf(d)).replace(/,/g, '')) || 0);
  async function saveBlock() {
    const b = edit.b; b.line = b.line.trim(); b.plm = b.plm.trim(); if (!b.plm || !b.line) throw new Error('Line No ও PLM No দিতে হবে।');
    b.rows = b.rows.filter(r => r.color.trim() || r.qty); if (!b.rows.length) throw new Error('অন্তত একটি Color দিন।');
    if (b.rows.some(r => !r.color.trim())) throw new Error('প্রতিটি row-তে Color দিন।');
    if (rev('season:' + S.sid) !== edit.base) throw Object.assign(new Error(), { code: 409 });
    const sn = structuredClone(season()), used = new Set(sn.blocks.flatMap(x => x.rows.map(r => r.id)).concat(Object.keys(prod()))), old = sn.blocks.find(x => x.id === b.id), was = old ? new Map(old.rows.map(r => [r.id, E.cleanColor(r.color)])) : new Map(), oldPlm = old ? old.plm : b.plm;
    if (sn.blocks.some(x => x.id !== b.id && x.plm === b.plm && x.line === b.line)) throw new Error(`${b.line}-এ PLM ${b.plm} আগে থেকেই আছে। সেটিকেই Edit করুন।`);
    for (const r of b.rows) if (!r.id) { let id = Book.keyOf(b, r); while (used.has(id)) id += '~'; used.add(id); r.id = id; }
    if (edit.isNew) { b.id = b.rows[0].id; while (sn.blocks.some(x => x.id === b.id)) b.id += '~'; let at = -1; sn.blocks.forEach((x, i) => { if (x.plm === b.plm) at = i; }); sn.blocks.splice(at < 0 ? sn.blocks.length : at + 1, 0, b); }
    else {
      sn.blocks[sn.blocks.findIndex(x => x.id === b.id)] = b;
      if ($('#same').checked) for (const x of sn.blocks) if (x !== b && x.plm === oldPlm) { x.plm = b.plm; x.style = b.style; x.desc = b.desc; for (const r of b.rows) { const t = x.rows.find(y => E.cleanColor(y.color) === (was.get(r.id) || E.cleanColor(r.color))); if (t) Object.assign(t, { po: r.po, color: r.color, etd: structuredClone(r.etd), qty: r.qty }); } }
    }
    const docs = { ['season:' + S.sid]: sn }; if (edit.imgs) docs['img:' + S.sid] = { ...imgs(), ...edit.imgs };
    const gone = old ? old.rows.filter(r => !b.rows.some(x => x.id === r.id)) : []; if (gone.length) { const p = structuredClone(prod()); gone.forEach(r => delete p[r.id]); docs['prod:' + S.sid] = p; }
    await putDocs(docs, `${edit.isNew ? 'Added' : 'Edited'} ${b.line} · PLM ${b.plm}`, gone.length > 0); dlg.close(); render(); toast('Save হয়েছে');
  }
  const shrink = (src, max = 700) => new Promise((ok, no) => { const i = new Image(); i.onload = () => { const s = Math.min(1, max / Math.max(i.width, i.height)), c = document.createElement('canvas'); c.width = i.width * s; c.height = i.height * s; const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(i, 0, 0, c.width, c.height); ok(c.toDataURL('image/jpeg', .8)); }; i.onerror = () => no(new Error('ছবিটি খোলা যায়নি')); i.src = src; });
  const pickFile = accept => new Promise(ok => { const i = document.createElement('input'); i.type = 'file'; i.accept = accept; i.onchange = () => ok(i.files[0]); i.click(); });
  const asUrl = f => new Promise(ok => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(f); });
  const confirmDlg = (title, text, yes, fn) => { openDlg(`<div class="in"><h2>${esc(title)}</h2><p>${esc(text)}</p></div><div class="ft"><button data-close>না</button><button class="pri" id="yes">${esc(yes)}</button></div>`); $('#yes').onclick = e => run(e.target, async () => { await fn(); dlg.close(); render(); }); };
  function seasonForm(isNew) {
    const s = isNew ? { name: '', buyer: (season() || {}).buyer || '', company: (season() || {}).company || '', weekFrom: '', weekTo: '' } : season(), n = { ...s };
    openDlg(`<div class="in"><h2>${isNew ? 'নতুন season' : 'Season info'}</h2>${isNew ? '<p class="mut">নতুন season-এর Excel থাকলে সরাসরি Excel Update-এ দিলেই season নিজে তৈরি হবে।</p>' : ''}<div class="grid">${[['name', 'Season (যেমন FALL\'27)', 'text'], ['buyer', 'Buyer', 'text'], ['company', 'Company', 'text'], ['weekFrom', 'Weekly chart: প্রথম বৃহস্পতিবার', 'date'], ['weekTo', 'Weekly chart: শেষ তারিখ', 'date']].map(([k, l, t]) => `<label class="fld">${l}<input type="${t}" name="${k}" value="${esc(n[k])}"${k === 'name' && !isNew ? ' readonly' : ''}></label>`).join('')}</div></div><div class="ft">${isNew ? '' : '<button class="del" id="sdel">Season মুছুন</button>'}<button data-close>Cancel</button><button class="pri" id="ssave">Save</button></div>`);
    $('#ssave').onclick = e => run(e.target, async () => {
      $$('input', dlg).forEach(i => n[i.name] = i.value.trim()); if (!n.name) throw new Error('Season-এর নাম দিন।'); const sid = isNew ? sidOf(n.name) : S.sid; if (isNew && data('season:' + sid)) throw new Error('এই নামে season আছে।');
      await putDocs(isNew ? { ['season:' + sid]: { ...n, blocks: [] }, ['prod:' + sid]: {}, ['img:' + sid]: {} } : { ['season:' + sid]: { ...season(), ...n } }, `${isNew ? 'New season' : 'Season info'} ${n.name}`); S.sid = sid; mem.set('sid', sid); dlg.close(); render();
    });
    if (!isNew) $('#sdel').onclick = () => confirmDlg(`${s.name} মুছে ফেলবেন?`, 'এই season-এর সব style ও production data মুছে যাবে। মোছার আগে একটি backup রাখা হবে।', 'হ্যাঁ, মুছুন', async () => { await putDocs({ ['season:' + S.sid]: null, ['prod:' + S.sid]: null, ['img:' + S.sid]: null }, 'Deleted season ' + s.name, true); });
  }

  // ---------------------------------------------------------------- excel update
  function importView(m) {
    const I = S.imp;
    m.innerHTML = `<div class="card"><h1>Excel Update</h1><p class="mut">Production-এর Excel ফাইল দিন। App নিজে season, style, line, PO, ETD, daily sewing, cutting, washing, finishing, packing ও ছবি পড়ে নেবে। Save হওয়ার আগে কী কী বদলাবে দেখাবে।</p></div>
      <div class="drop" id="drop"><b>Excel ফাইল এখানে টেনে ছাড়ুন</b><span class="mut">অথবা</span><button class="pri" id="pick">ফাইল বাছাই করুন</button><span class="mut small">.xlsx · password দিয়ে খোলা ফাইল চলবে না (sheet protection থাকলে সমস্যা নেই)</span></div>
      ${I ? `${I.book.seasons.map((s, i) => { const o = I.opt[i], r = I.res[i], ex = r.old, d = r.m.diff, L = (t, a, open) => a.length ? `<details${open ? ' open' : ''}><summary>${t}: ${a.length}</summary><ul class="list">${a.slice(0, 400).map(x => `<li${x.down ? ' style="color:var(--red)"' : ''}>${esc(x.name ? `${x.name}: ${x.text}` : x)}</li>`).join('')}</ul></details>` : `<p class="mut">${t}: নেই</p>`;
        return `<section class="card" data-s="${i}" style="display:grid;gap:12px"><h2>${esc(s.name)} <span class="tag ${ex ? '' : 'ok'}">${ex ? 'আগে থেকে আছে, update হবে' : 'নতুন season'}</span></h2><p class="mut">${esc(I.name)} · ${s.blocks.length} line-style · ${E.sum(s.blocks.map(b => b.rows.length))} colour rows${s.reportDate ? ` · Report Date ${dShort(s.reportDate)}` : ''}</p>
          ${ex ? `<div class="two"><label class="opt"><input type="radio" name="m${i}" value="file"${o.production === 'file' ? ' checked' : ''}><span><b>Season info + production, দুটোই Excel থেকে</b><br><span class="mut small">Cutting, sewing, washing, finishing, packing-এর total Excel-এর সমান হবে। Excel-এর ফাঁকা ঘর app-এর data মুছবে না।</span></span></label><label class="opt"><input type="radio" name="m${i}" value="keep"${o.production === 'keep' ? ' checked' : ''}><span><b>শুধু season info Excel থেকে</b><br><span class="mut small">Style, PO, ETD, PPM, Input বদলাবে। App-এ দেওয়া daily production যেমন আছে থাকবে।</span></span></label></div>` : ''}
          ${ex ? L('নতুন colour row', d.added) + L('Info বদলাবে', d.changed) + (o.production === 'file' ? L('Production বদলাবে (লাল = কমে যাবে)', d.prod, d.prod.some(x => x.down)) : '') + L('App-এ আছে, Excel-এ নেই', d.missing, 1) : ''}
          ${ex && d.missing.length ? `<label class="opt"><input type="checkbox" data-rm${o.removeMissing ? ' checked' : ''}><span>Excel-এ নেই এমন row app থেকে মুছে দাও <span class="mut small">(line-এর নাম বদলে থাকলে টিক দিন, না হলে qty দুইবার গোনা হবে)</span></span></label>` : ''}</section>`; }).join('')}
        ${I.book.warnings.length ? `<section class="card"><h2>Excel-এ যা যাচাই করা দরকার (${I.book.warnings.length})</h2><ul class="list">${I.book.warnings.map(w => `<li>${esc(w)}</li>`).join('')}</ul></section>` : ''}
        ${I.book.settings && data('settings') ? `<label class="opt card"><input type="checkbox" id="useset"${I.useSet ? ' checked' : ''}><span>Excel-এর Dashboard sheet-এর Settings-ও নাও (lead days, capacity ইত্যাদি)</span></label>` : ''}
        <div class="card bar"><span class="grow mut">Update-এর আগে নিজে নিজে backup রাখা হবে, Settings থেকে ফেরত আনা যাবে।</span><button id="icancel">বাতিল</button><button class="pri" id="iapply">Update করুন</button></div>` : ''}`;
  }
  const calcImp = () => { const I = S.imp; I.res = I.book.seasons.map((s, i) => { const sid = sidOf(s.name), old = data('season:' + sid); return { sid, old, m: Book.merge(old, data('prod:' + sid), s, { ...I.opt[i], today: S.today }) }; }); };
  // the app already holds sewing newer than the file's last filled day: default to keeping the app's production
  const recentEntry = (sid, s) => { const last = (rows, get) => rows.reduce((m, r) => { for (const d of Object.keys(get(r) || {})) if (d > m) m = d; return m; }, ''); return last(Object.values(data('prod:' + sid) || {}), r => r.sew) > last(s.blocks.flatMap(b => b.rows), r => r.sew); };
  async function takeFile(f) {
    if (!f) return; toast('Excel পড়া হচ্ছে…'); await new Promise(r => setTimeout(r, 60)); await flush().catch(() => {}); await pull();
    const book = Book.read(new Uint8Array(await f.arrayBuffer()));
    S.imp = { name: f.name, book, useSet: false, opt: book.seasons.map(s => { const old = data('season:' + sidOf(s.name)); return { production: old && recentEntry(sidOf(s.name), s) ? 'keep' : 'file', removeMissing: false }; }) }; calcImp(); render(); toast('ফাইল পড়া হয়েছে, নিচে দেখে নিশ্চিত করুন');
  }
  async function applyImp() {
    const I = S.imp, docs = {}, { imgs: raw, pics, logo, settings: st } = I.book; await flush(); await pull(); calcImp();
    const small = {}; for (const k of new Set(Object.values(pics).flatMap(p => Object.values(p)))) small[k] = await shrink(raw[k]).catch(() => '');
    I.res.forEach((r, i) => {
      const n = r.m.season; if (st) { n.weekFrom = st.weekFrom; if (st.weekTo > (n.weekTo || '')) n.weekTo = st.weekTo; } if (logo) n.logo = logo;
      const plms = new Set(n.blocks.map(b => b.plm)), im = { ...(data('img:' + r.sid) || {}) }, pc = { ...(im.pics || {}) }; for (const b of n.blocks) if (raw[b.img]) im[b.img] = raw[b.img]; if (logo) im[logo] = raw[logo];
      for (const [p, x] of Object.entries(pics)) if (plms.has(p)) { pc[p] = { ...(pc[p] || {}), ...x }; Object.values(x).forEach(k => im[k] = small[k]); } im.pics = pc;
      docs['season:' + r.sid] = n; docs['prod:' + r.sid] = r.m.prod; docs['img:' + r.sid] = im;
    });
    if (st && (!data('settings') || I.useSet)) { const { weekFrom, weekTo, ...x } = st; docs.settings = { ...(data('settings') || {}), ...x }; }
    await putDocs(docs, `Excel update: ${I.name} (${I.res.map(r => r.m.season.name).join(', ')})`, true);
    S.sid = I.res[0].sid; mem.set('sid', S.sid); S.imp = null; S.view = 'dash'; render(); toast('Excel থেকে update হয়েছে');
  }

  // ---------------------------------------------------------------- settings
  const SET = [['ppmLead', 'Sewing input-এর কত দিন আগে PPM'], ['wfpLead', 'Sewing-এর পর Wash + Finish + Pack (দিন)'], ['sewHour', 'Line প্রতি ঘণ্টায় sewing (pcs)'], ['workHours', 'দিনে কত ঘণ্টা কাজ'], ['cutWipDays', 'Sewing-এর আগে cutting stock (দিন)'], ['backlogDays', 'Backlog alert (কত দিনের output)'], ['highSew', 'High daily sewing alert (pcs/line/day)'], ['delTol', 'ETD tolerance (%)'], ['ppmDays', '1st ETD-র কত দিন আগে PPM'], ['inputDays', '1st ETD-র কত দিন আগে Input'], ['alertDays', 'PPM/Input alert কত দিন আগে'], ['subDays', 'Subcontract alert – ETD-র কত দিন আগে'], ['sewLockDays', 'কত দিনের পুরনো entry input man বদলাতে পারবে'], ['newSewDays', 'New sewing start কত দিন দেখাবে'], ['lc1', 'Learning curve day 1 (%)'], ['lc2', 'Learning curve day 2 (%)'], ['lc3', 'Learning curve day 3 (%)']], PC = new Set(['delTol', 'lc1', 'lc2', 'lc3']);
  async function settingsView(m) {
    const s = settings(), D = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    m.innerHTML = `<form class="card" id="fset" style="display:grid;gap:14px"><h1>Dashboard Settings</h1><div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(230px,1fr));align-items:end">${SET.map(([k, l]) => `<label class="fld">${l}<input name="${k}" type="number" step="any" min="0" required value="${PC.has(k) ? +(s[k] * 100).toFixed(4) : s[k]}"></label>`).join('')}</div><div class="bar"><span>সাপ্তাহিক ছুটি:</span>${D.map((d, i) => `<label style="display:flex;gap:5px;align-items:center"><input type="checkbox" name="wk${i}" style="min-height:0"${s.weekend[i] === '1' ? ' checked' : ''}>${d}</label>`).join('')}</div><div><button class="pri">Save settings</button></div></form>
      <div class="two"><form class="card" id="fpw" style="display:grid;gap:12px;align-content:start"><h2>Password</h2><label class="fld">কার password<select name="role"><option value="manager">Manager (Dashboard, Season, Excel)</option>${`<option value="input">Data entry (${S.inputLocked ? 'এখন চালু' : 'এখন password ছাড়া খোলা'})</option>`}</select></label><label class="fld">বর্তমান Manager password<input name="current" type="password" autocomplete="current-password" required></label><label class="fld">নতুন password <input name="password" type="password" autocomplete="new-password"></label><p class="mut small">Manager: কমপক্ষে ৬ অক্ষর। Data entry: কমপক্ষে ৪ অক্ষর, ফাঁকা রাখলে password ছাড়াই খুলবে।</p><button class="pri">বদলান</button></form>
      <section class="card" style="display:grid;gap:12px;align-content:start"><h2>Backup</h2><p class="mut">${Api.offline ? 'Data শুধু এই browser-এ আছে। নিয়মিত backup download করে রাখুন।' : 'প্রতিদিন এবং প্রতিটি Excel update-এর আগে নিজে নিজে backup হয়।'}</p><div class="bar"><button id="bdown" class="pri">এখনকার backup download</button><button id="bup">Backup ফাইল থেকে ফেরত আনুন</button></div><div id="blist" class="scroll" style="max-height:230px;overflow:auto"></div></section></div>
      <section class="card"><h2>পরিবর্তনের হিসাব (Change log)</h2><p class="mut small">লাল = ${s.sewLockDays} দিনের বেশি পুরনো তারিখের data পরে বদলানো হয়েছে</p><div id="log" class="scroll" style="max-height:480px;overflow:auto;margin-top:8px"></div></section>`;
    try {
      const [bk, lg] = await Promise.all([Api.backups(), Api.log()]); if (!$('#blist')) return;
      $('#blist').innerHTML = bk.length ? `<table>${bk.map(b => `<tr><td>${esc(b.name.replace(/\.json$/, '').replace(/_/g, ' '))}</td><td class="r"><button data-restore="${esc(b.name)}">ফেরত আনুন</button></td></tr>`).join('')}</table>` : '<p class="mut">এখনও backup নেই</p>';
      $('#log').innerHTML = lg.length ? `<table><thead><tr><th>সময়</th><th>কে</th><th>কী</th><th>তারিখ</th><th class="r">আগে</th><th class="r">পরে</th></tr></thead><tbody>${lg.slice().reverse().slice(0, 500).map(l => `<tr class="${l.late ? 'late' : ''}"><td class="nw">${esc(new Date(l.t).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }))}</td><td>${esc(l.by || '–')}${l.role === 'manager' ? ' (M)' : ''}</td>${l.event ? `<td colspan="4">${esc(l.event)}</td>` : `<td><b>${esc(NAME[l.k])}</b> ${esc(l.row)}</td><td class="nw">${dShort(l.date)}</td><td class="r">${num(l.old)}</td><td class="r">${num(l.new)}</td>`}</tr>`).join('')}</tbody></table>` : '<p class="mut">এখনও কোনো পরিবর্তন নেই</p>';
    } catch (e) { toast(say(e), 1); }
  }

  // ---------------------------------------------------------------- events
  document.addEventListener('click', async ev => {
    const t = ev.target.closest('button'); if (!t) return; const d = t.dataset;
    if (d.view) { S.view = d.view; scrollTo(0, 0); render(); }
    else if (d.proc) { S.proc = d.proc; mem.set('proc', S.proc); render(); }
    else if (d.day) { const n = addDays(S.date, +d.day); if (n <= S.today) { S.date = n; render(); } }
    else if (d.risk) { S.risk = d.risk; paintRisk(); }
    else if (d.tab) { tab = d.tab; render(); }
    else if (d.edit) editBlock(season().blocks.find(b => b.id === d.edit));
    else if ('close' in d) dlg.close();
    else if ('addrow' in d) { edit.b.rows.push(blankRow()); drawEdit(); }
    else if ('delrow' in d) { const i = +t.closest('tr').dataset.i, r = edit.b.rows[i], n = r.id && !edit.isNew ? E.sum(Object.values(E.rowTotals(r, prod()[r.id]))) : 0; if (n && !d.sure) { d.sure = 1; t.textContent = 'নিশ্চিত?'; toast('এই colour-এ production data আছে। মুছতে আবার চাপুন।', 1); } else { edit.b.rows.splice(i, 1); drawEdit(); } }
    else if ('copy' in d) { const b = structuredClone(edit.b); b.id = ''; b.line = ''; b.ppm = ''; b.input = ['', '', '']; b.rows.forEach(r => { r.id = ''; r.base = {}; r.final = ''; r.remarks = ''; }); editBlock(b, true); }
    else if ('saveblk' in d) run(t, saveBlock);
    else if ('delblk' in d) { const b = edit.b; confirmDlg(`${b.line} · PLM ${b.plm} মুছবেন?`, 'এই line-এর সব colour ও production data মুছে যাবে। আগে backup রাখা হবে।', 'হ্যাঁ, মুছুন', async () => { const sn = structuredClone(season()), p = structuredClone(prod()), x = sn.blocks.find(y => y.id === b.id); x.rows.forEach(r => delete p[r.id]); sn.blocks = sn.blocks.filter(y => y !== x); await putDocs({ ['season:' + S.sid]: sn, ['prod:' + S.sid]: p }, `Deleted ${b.line} · PLM ${b.plm}`, true); }); }
    else if ('img' in d) { const f = await pickFile('image/*'); if (f) run(t, async () => { const k = 'u' + Date.now().toString(36); (edit.imgs ??= {})[k] = await shrink(await asUrl(f), 360); edit.b.img = k; toast('ছবি নেওয়া হয়েছে, Save চাপুন'); }); }
    else if (d.pic) { const [plm, k] = d.pic.split('|'), f = await pickFile('image/*'); if (f) run(t, async () => { const id = 'p' + Date.now().toString(36), im = structuredClone(imgs()); im[id] = await shrink(await asUrl(f)); im.pics ??= {}; const old = (im.pics[plm] ??= {})[k]; im.pics[plm][k] = id; if (old && !JSON.stringify(im.pics).includes(`"${old}"`)) delete im[old]; await putDocs({ ['img:' + S.sid]: im }, `Picture PLM ${plm} ${k}`); render(); }); }
    else if (d.restore) confirmDlg('এই backup ফেরত আনবেন?', `${d.restore.replace('.json', '')}: এখনকার data-র জায়গায় backup-এর data বসবে। এখনকার data-রও একটি backup রাখা হবে।`, 'ফেরত আনুন', async () => { S.queue = []; mem.set('queue', []); await Api.restore({ name: d.restore, by: S.by }); await pull(true); });
    else switch (t.id) {
      case 'logout': await Api.logout(); S.view = 'entry'; S.imp = null; await pull(true).catch(() => {}); render(); break;
      case 'print': print(); break;
      case 'asofauto': S.asOf = ''; render(); break;
      case 'xl': save(new Blob([Book.write(season(), prod(), autoAsOf())], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `Sparrow_Production_${S.sid}_${S.today}.xlsx`); break;
      case 'addblk': editBlock({ id: '', line: '', plm: '', style: '', desc: '', ppm: '', input: [], img: '', rows: [blankRow()] }, true); break;
      case 'snew': seasonForm(true); break; case 'sedit': seasonForm(false); break;
      case 'pick': { const f = await pickFile('.xlsx,.xlsm'); run(t, () => takeFile(f)); break; }
      case 'icancel': S.imp = null; render(); break;
      case 'iapply': run(t, applyImp); break;
      case 'bdown': save(new Blob([JSON.stringify({ app: 'sparrow-production', docs: Object.fromEntries(Object.keys(S.docs).filter(k => data(k)).map(k => [k, data(k)])) })], { type: 'application/json' }), `Sparrow_Backup_${S.today}.json`); break;
      case 'bup': { const f = await pickFile('.json'); if (!f) break; let j; try { j = JSON.parse(await f.text()); } catch {} if (!j || j.app !== 'sparrow-production' || !j.docs) { toast('এটি এই app-এর backup ফাইল নয়।', 1); break; } confirmDlg('Backup ফাইল থেকে ফেরত আনবেন?', `${f.name}: এখনকার data-র জায়গায় এই ফাইলের data বসবে।`, 'ফেরত আনুন', async () => { S.queue = []; mem.set('queue', []); await Api.restore({ docs: j.docs, by: S.by }); await pull(true); }); }
    }
  });
  document.addEventListener('change', ev => {
    const t = ev.target;
    if (t.closest('.ent')) return setEntry(t);
    if (dlg.contains(t) && edit) return editField(t);
    switch (t.id) {
      case 'showpw': $('#pw').type = t.checked ? 'text' : 'password'; return;
      case 'sid': S.sid = t.value; mem.set('sid', S.sid); S.line = ''; S.asOf = ''; render(); return;
      case 'date': if (t.value && t.value <= S.today) S.date = t.value; render(); return;
      case 'by': S.by = t.value.trim(); mem.set('by', S.by); return;
      case 'fline': S.line = t.value; render(); return; case 'fall': S.all = t.checked; render(); return;
      case 'asof': S.asOf = t.value && t.value <= S.today ? t.value : ''; render(); return; case 'upd': S.upd = t.value && t.value <= S.today ? t.value : ''; { const y = scrollY; render(); scrollTo(0, y); } return;
      case 'useset': S.imp.useSet = t.checked; return;
    }
    const sec = t.closest('[data-s]'); if (sec && S.imp) { const o = S.imp.opt[+sec.dataset.s]; if (t.type === 'radio') o.production = t.value; if ('rm' in t.dataset) o.removeMissing = t.checked; calcImp(); render(); }
  });
  function editField(t) {
    const b = edit.b, d = t.dataset, tr = t.closest('tr[data-i]'); if (d.f) b[d.f] = t.value; else if (d.in) b.input[+d.in] = t.value;
    else if (tr) { const r = b.rows[+tr.dataset.i]; if (d.e) { const [j, k] = d.e.split(',').map(Number); r.etd[j][k] = k ? cleanN(t.value) : t.value; const s = E.sum(r.etd.map(e => e[1])); if (k && s) { r.qty = s; $('[data-r=qty]', tr).value = s; } } else if (d.r) r[d.r] = d.r === 'qty' ? cleanN(t.value) : t.value; }
  }
  let it; document.addEventListener('input', ev => {
    const t = ev.target, later = fn => { clearTimeout(it); it = setTimeout(fn, 250); }, keep = id => { const el = $('#' + id); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } };
    if (t.id === 'fq') { S.q = t.value; later(() => { render(); keep('fq'); }); } if (t.id === 'rq') { S.rq = t.value; later(paintRisk); } if (t.id === 'sq') { sq = t.value; later(() => { render(); keep('sq'); }); }
  });
  document.addEventListener('keydown', ev => { // Enter / arrows move down the column, like Excel
    const t = ev.target; if (!t.matches || !t.matches('.ent input') || !['Enter', 'ArrowDown', 'ArrowUp'].includes(ev.key)) return; ev.preventDefault();
    const col = $$(`.ent input[data-k=${t.dataset.k}]`), n = col[col.indexOf(t) + (ev.key === 'ArrowUp' ? -1 : 1)]; if (n) { n.focus(); n.select(); } else t.blur();
  });
  document.addEventListener('submit', ev => {
    ev.preventDefault(); const f = ev.target, b = $('button.pri', f);
    if (f.id === 'login') run(b, async () => { const msg = $('#pwmsg'); msg.hidden = true; try { await Api.login($('#pw').value.trim(), S.view === 'entry' ? 'input' : ''); } catch (e) { msg.textContent = e.code === 403 ? 'Password ঠিক নয়। ছোট/বড় হাতের অক্ষর (Caps Lock) দেখুন, keyboard English-এ আছে কিনা দেখুন।' : say(e); msg.hidden = false; return; } await pull(true); if (!isMgr()) S.view = 'entry'; render(); });
    if (f.id === 'fset') run(b, async () => { const s = { ...(data('settings') || {}), weekend: [0, 1, 2, 3, 4, 5, 6].map(i => f['wk' + i].checked ? '1' : '0').join('') }; for (const [k] of SET) { const v = +f[k].value; if (!(v >= 0)) throw new Error('সংখ্যা ঠিক করুন'); s[k] = PC.has(k) ? v / 100 : v; } if (!s.sewHour || !s.workHours || !Number.isInteger(s.sewLockDays)) throw new Error('Capacity ০ হবে না, দিন পূর্ণ সংখ্যা হবে।'); if (s.weekend === '1111111') throw new Error('সব দিন ছুটি হতে পারে না।'); await putDocs({ settings: s }, 'Changed dashboard settings'); render(); toast('Settings save হয়েছে'); });
    if (f.id === 'fpw') run(b, async () => { try { await Api.password({ role: f.role.value, current: f.current.value.trim(), password: f.password.value.trim() }); } catch (e) { throw e.code === 400 ? new Error('নতুন password ছোট হয়ে গেছে।') : e; } await pull(); render(); toast('Password বদলানো হয়েছে'); });
  });
  dlg.addEventListener('close', () => { edit = null; });
  const stop = e => { if ($('#drop')) { e.preventDefault(); $('#drop').classList.toggle('on', e.type === 'dragover'); } };
  addEventListener('dragover', stop); addEventListener('dragleave', stop); addEventListener('drop', e => { stop(e); if ($('#drop') && e.dataTransfer.files[0]) run(null, () => takeFile(e.dataTransfer.files[0])); });
  document.addEventListener('pointermove', e => { const t = e.target.closest && e.target.closest('[data-tip]'), tip = $('#tip'); tip.hidden = !t; if (t) { tip.textContent = t.dataset.tip; tip.style.left = Math.min(e.clientX + 14, innerWidth - tip.offsetWidth - 8) + 'px'; tip.style.top = Math.max(8, e.clientY - tip.offsetHeight - 12) + 'px'; } });
  let rz; addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => S.view === 'dash' && charts(), 150); }); addEventListener('beforeprint', () => charts());

  pull().then(render).catch(e => { $('#main').innerHTML = `<p class="card">${esc(say(e))}</p>`; setTimeout(() => location.reload(), 5000); });
  setInterval(() => { if (S.boot && !document.hidden) tick(); }, 4000);
})();
