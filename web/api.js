/* Storage. Normally talks to the app's server; the offline page (opened as a file) keeps data in this browser. */
const Api = (() => {
  const offline = location.protocol === 'file:' || !!window.OFFLINE, PW = '__PWHASH__';
  let token = ''; try { token = sessionStorage.getItem('tok') || ''; } catch {}
  const setTok = t => { token = t; try { t ? sessionStorage.setItem('tok', t) : sessionStorage.removeItem('tok'); } catch {} };
  class ApiError extends Error { constructor(code, m) { super(m); this.code = code; } }

  async function call(method, path, body) {
    let r; try { r = await fetch('/api/' + path, { method, headers: { 'X-App': '1', Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body && JSON.stringify(body) }); } catch { throw new ApiError(0, 'offline'); }
    const j = await r.json().catch(() => ({})); if (!r.ok) throw new ApiError(r.status, j.error || 'error'); return j;
  }
  const server = {
    state: since => call('GET', 'state?since=' + since), entries: b => call('POST', 'entries', b), docs: b => call('POST', 'docs', b), log: () => call('GET', 'log'),
    password: b => call('POST', 'password', b), backups: () => call('GET', 'backups'), restore: b => call('POST', 'restore', b),
    async login(password) { const r = await call('POST', 'login', { password }); setTok(r.token); return r; },
    async logout() { await call('POST', 'logout').catch(() => {}); setTok(''); },
  };

  // ---- offline store
  let D = null, idb = null;
  const hash = async (pw, salt) => { const e = new TextEncoder(), k = await crypto.subtle.importKey('raw', e.encode(pw), 'PBKDF2', false, ['deriveBits']); return [...new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: e.encode(salt), iterations: 210000 }, k, 256))].map(b => b.toString(16).padStart(2, '0')).join(''); };
  const ask = r => new Promise((a, b) => { r.onsuccess = () => a(r.result); r.onerror = () => b(r.error); });
  async function load() {
    if (D) return D;
    try { const o = indexedDB.open('sparrow', 1); o.onupgradeneeded = () => o.result.createObjectStore('kv'); idb = await ask(o); D = await ask(idb.transaction('kv').objectStore('kv').get('store')); } catch { idb = null; }
    D ??= { rev: 1, docs: Object.fromEntries(Object.entries(window.SEED || {}).map(([k, data]) => [k, { rev: 1, data }])), log: [], pw: PW };
    return D;
  }
  const save = async () => { if (idb) { const t = idb.transaction('kv', 'readwrite'); t.objectStore('kv').put(D, 'store'); await new Promise((a, b) => { t.oncomplete = a; t.onerror = t.onabort = () => b(new ApiError(507, 'এই browser-এ জায়গা নেই, data save হয়নি')); }); } };
  const role = () => token === 'local' ? 'manager' : 'input', need = () => { if (role() !== 'manager') throw new ApiError(401, 'login'); };
  const stamp = () => new Date().toISOString();
  const local = {
    async state(since) { await load(); return structuredClone({ rev: D.rev, role: role(), today: today(), docs: Object.fromEntries(Object.entries(D.docs).filter(([, d]) => d.rev > since)) }); },
    async login(pw) { await load(); if (await hash(pw, 'sparrow-offline') !== D.pw) throw new ApiError(403, 'wrong password'); setTok('local'); return { role: 'manager' }; },
    async logout() { setTok(''); },
    async entries({ sid, by, entries }) {
      await load(); const d = D.docs['prod:' + sid], lock = ((D.docs.settings || {}).data || {}).sewLockDays ?? 2, T = Engine.toSerial(today()); if (!d) throw new ApiError(404, 'season not found');
      for (const e of entries) { const age = T - Engine.toSerial(e.date); if (age < 0) throw new ApiError(400, 'future date'); if (role() !== 'manager' && age > lock) throw new ApiError(423, 'locked date'); }
      for (const e of entries) { const m = (d.data[e.row] ??= {})[e.k] ??= {}, old = m[e.date] || 0; if (old === e.q) continue; if (e.q) m[e.date] = e.q; else delete m[e.date]; D.log.push({ t: stamp(), by, role: role(), sid, row: e.label, k: e.k, date: e.date, old, new: e.q, late: T - Engine.toSerial(e.date) > lock }); }
      D.log = D.log.slice(-3000); d.rev = ++D.rev; await save(); return { rev: d.rev };
    },
    async docs({ docs, event, by, backup }) {
      await load(); need(); for (const [k, d] of Object.entries(docs)) if (((D.docs[k] || {}).rev || 0) !== d.if) throw new ApiError(409, 'changed');
      if (backup && Object.values(D.docs).some(d => d.data)) D.undo = Object.fromEntries(Object.entries(D.docs).filter(([, d]) => d.data).map(([k, d]) => [k, structuredClone(d.data)]));
      for (const [k, d] of Object.entries(docs)) D.docs[k] = { rev: ++D.rev, data: structuredClone(d.data ?? null) };
      if (event) D.log.push({ t: stamp(), by, role: 'manager', event }); await save(); return { rev: D.rev };
    },
    async log() { await load(); need(); return structuredClone(D.log.slice(-2000)); },
    async password({ role: r, password, current }) { await load(); need(); if (await hash(current, 'sparrow-offline') !== D.pw) throw new ApiError(403, 'wrong password'); if (r !== 'manager') throw new ApiError(400, 'offline'); if (password.length < 6) throw new ApiError(400, 'too short'); D.pw = await hash(password, 'sparrow-offline'); await save(); return {}; },
    async backups() { await load(); need(); return D.undo ? [{ name: 'before-import', size: 0 }] : []; },
    async restore({ name, docs }) { await load(); need(); const src = name ? D.undo : docs; if (!src || !Object.keys(src).length) throw new ApiError(400, 'empty backup'); for (const k of Object.keys(D.docs)) if (!(k in src)) D.docs[k] = { rev: ++D.rev, data: null }; for (const [k, v] of Object.entries(src)) D.docs[k] = { rev: ++D.rev, data: structuredClone(v) }; await save(); return { rev: D.rev }; },
  };
  function today() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
  return { offline, ...(offline ? local : server) };
})();
