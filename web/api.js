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
    async login(password, as) { const r = await call('POST', 'login', { password, as }); setTok(r.token); return r; },
    async logout() { await call('POST', 'logout').catch(() => {}); setTok(''); },
  };

  // ---- offline store
  let D = null, idb = null;
  // PBKDF2-SHA256. Previews and plain-http pages have no crypto.subtle, so there is a plain JS version too.
  const ROUNDS = 210000, hexOf = u => [...u].map(b => b.toString(16).padStart(2, '0')).join('');
  function slowHash(pw, salt) {
    const frac = x => ((x - Math.floor(x)) * 4294967296) | 0, pr = []; for (let n = 2; pr.length < 64; n++) if (pr.every(p => n % p)) pr.push(n);
    const K = Int32Array.from(pr, p => frac(Math.cbrt(p))), H0 = Int32Array.from(pr.slice(0, 8), p => frac(Math.sqrt(p))), W = new Int32Array(64);
    const block = (st, m) => { // one SHA-256 block of 16 words
      for (let i = 0; i < 16; i++) W[i] = m[i];
      for (let i = 16; i < 64; i++) { const x = W[i - 15], y = W[i - 2]; W[i] = (W[i - 16] + W[i - 7] + ((x >>> 7 | x << 25) ^ (x >>> 18 | x << 14) ^ x >>> 3) + ((y >>> 17 | y << 15) ^ (y >>> 19 | y << 13) ^ y >>> 10)) | 0; }
      let [a, b, c, d, e, f, g, h] = st;
      for (let i = 0; i < 64; i++) { const t = (h + ((e >>> 6 | e << 26) ^ (e >>> 11 | e << 21) ^ (e >>> 25 | e << 7)) + (e & f ^ ~e & g) + K[i] + W[i]) | 0, u = (((a >>> 2 | a << 30) ^ (a >>> 13 | a << 19) ^ (a >>> 22 | a << 10)) + (a & b ^ a & c ^ b & c)) | 0; h = g; g = f; f = e; e = d + t | 0; d = c; c = b; b = a; a = t + u | 0; }
      const r = new Int32Array(8); [a, b, c, d, e, f, g, h].forEach((v, i) => r[i] = st[i] + v); return r;
    };
    const words = (u8, before) => { const n = Math.ceil((u8.length + 9) / 64) * 64, v = new DataView(new ArrayBuffer(n)); u8.forEach((b, i) => v.setUint8(i, b)); v.setUint8(u8.length, 128); v.setUint32(n - 4, (before + u8.length) * 8); return Int32Array.from({ length: n / 4 }, (_, i) => v.getInt32(i * 4)); };
    const sha = (st, u8, before) => { const w = words(u8, before); for (let i = 0; i < w.length; i += 16) st = block(st, w.subarray(i, i + 16)); return st; };
    const bytes = st => { const v = new DataView(new ArrayBuffer(32)); st.forEach((x, i) => v.setInt32(i * 4, x)); return new Uint8Array(v.buffer); };
    const te = new TextEncoder(); let key = te.encode(pw); if (key.length > 64) key = bytes(sha(H0, key, 0));
    const pad = x => { const v = new DataView(new ArrayBuffer(64)); for (let i = 0; i < 64; i++) v.setUint8(i, (key[i] || 0) ^ x); return block(H0, Int32Array.from({ length: 16 }, (_, i) => v.getInt32(i * 4))); };
    const I = pad(0x36), O = pad(0x5c), m = new Int32Array(16); m[8] = 0x80000000 | 0; m[15] = 96 * 8;
    const outer = st => { m.set(st); return block(O, m); };
    let u = outer(sha(I, new Uint8Array([...te.encode(salt), 0, 0, 0, 1]), 64)); const out = u.slice();
    for (let n = 1; n < ROUNDS; n++) { m.set(u); u = outer(block(I, m)); for (let i = 0; i < 8; i++) out[i] ^= u[i]; }
    return hexOf(bytes(out));
  }
  const hash = async (pw, salt) => {
    if (!(globalThis.crypto && crypto.subtle)) { await new Promise(r => setTimeout(r, 30)); return slowHash(pw, salt); }
    const e = new TextEncoder(), k = await crypto.subtle.importKey('raw', e.encode(pw), 'PBKDF2', false, ['deriveBits']); return hexOf(new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: e.encode(salt), iterations: ROUNDS }, k, 256)));
  };
  const ask = r => new Promise((a, b) => { r.onsuccess = () => a(r.result); r.onerror = () => b(r.error); });
  async function load() {
    if (D) return D;
    try { const o = indexedDB.open('sparrow', 1); o.onupgradeneeded = () => o.result.createObjectStore('kv'); idb = await ask(o); D = await ask(idb.transaction('kv').objectStore('kv').get('store')); } catch { idb = null; }
    D ??= { rev: 1, docs: Object.fromEntries(Object.entries(window.SEED || {}).map(([k, data]) => [k, { rev: 1, data }])), log: [], pw: PW };
    D.inputPw ??= PW; // '' = open without a password
    return D;
  }
  const save = async () => { if (idb) { const t = idb.transaction('kv', 'readwrite'); t.objectStore('kv').put(D, 'store'); await new Promise((a, b) => { t.oncomplete = a; t.onerror = t.onabort = () => b(new ApiError(507, 'এই browser-এ জায়গা নেই, data save হয়নি')); }); } };
  const role = () => token === 'local' ? 'manager' : token === 'entry' || !D.inputPw ? 'input' : '', need = () => { if (role() !== 'manager') throw new ApiError(401, 'login'); };
  const stamp = () => new Date().toISOString();
  const local = {
    async state(since) { await load(); if (!role()) return { rev: 0, role: '', inputLocked: true, today: today(), docs: {} }; return structuredClone({ rev: D.rev, role: role(), inputLocked: !!D.inputPw, today: today(), docs: Object.fromEntries(Object.entries(D.docs).filter(([, d]) => d.rev > since)) }); },
    async login(pw, as) { await load(); const h = await hash(pw, 'sparrow-offline'), r = as === 'input' && h === D.inputPw ? 'entry' : h === D.pw ? 'local' : h === D.inputPw ? 'entry' : ''; if (!r) throw new ApiError(403, 'wrong password'); setTok(r); return { role: role() }; },
    async logout() { setTok(''); },
    async entries({ sid, by, entries }) {
      await load(); if (!role()) throw new ApiError(401, 'login'); const d = D.docs['prod:' + sid], lock = ((D.docs.settings || {}).data || {}).sewLockDays ?? 2, T = Engine.toSerial(today()); if (!d) throw new ApiError(404, 'season not found');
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
    async password({ role: r, password, current }) { await load(); need(); if (await hash(current, 'sparrow-offline') !== D.pw) throw new ApiError(403, 'wrong password'); const mgr = r === 'manager'; if (password.length < (mgr ? 6 : 4) && (mgr || password)) throw new ApiError(400, 'too short'); D[mgr ? 'pw' : 'inputPw'] = password && await hash(password, 'sparrow-offline'); await save(); return {}; },
    async backups() { await load(); need(); return D.undo ? [{ name: 'before-import', size: 0 }] : []; },
    async restore({ name, docs }) { await load(); need(); const src = name ? D.undo : docs; if (!src || !Object.keys(src).length) throw new ApiError(400, 'empty backup'); for (const k of Object.keys(D.docs)) if (!(k in src)) D.docs[k] = { rev: ++D.rev, data: null }; for (const [k, v] of Object.entries(src)) D.docs[k] = { rev: ++D.rev, data: structuredClone(v) }; await save(); return { rev: D.rev }; },
  };
  function today() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
  return { offline, slowHash, get temporary() { return offline && !!D && !idb; }, ...(offline ? local : server) };
})();
