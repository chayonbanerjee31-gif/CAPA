"""Evaluates the source workbook's own Dashboard formulas (LET, LAMBDA, MAP, FILTER ...) so the
app's engine can be compared with them. Usage: excel_oracle.py book.xlsx YYYY-MM-DD(today) out.json"""
import sys, re, json, math, datetime as dt, warnings
import openpyxl
from openpyxl.utils import column_index_from_string as ci
warnings.filterwarnings('ignore'); sys.setrecursionlimit(20000)
MAXR = 760
class Err(Exception): pass
class Ref:
    def __init__(s, sh, r1, c1, r2, c2): s.sh, s.r1, s.c1, s.r2, s.c2 = sh, r1, c1, r2, c2
class Lam:
    def __init__(s, ps, body, env): s.ps, s.body, s.env = ps, body, env
NA = 'ERR:#N/A'; VAL = 'ERR:#VALUE!'
iserr = lambda v: isinstance(v, str) and v.startswith('ERR:')
isnum = lambda v: isinstance(v, (int, float)) and not isinstance(v, bool)

class Book:
    def __init__(s, path, today, data=None):
        f = openpyxl.load_workbook(path); v = openpyxl.load_workbook(data or path, data_only=True, read_only=False)
        ser = lambda x: (x - dt.datetime(1899, 12, 30)).days if isinstance(x, dt.datetime) else x
        s.data = {(c.row, c.column): ser(c.value) for row in v["SUM'27"].iter_rows(max_row=MAXR) for c in row if c.value is not None}
        for r in range(7, MAXR):   # the app writes "SB-24" and "SB 24" as one line name
            a = s.data.get((r, 1))
            if isinstance(a, str): s.data[(r, 1)] = re.sub(r'^([A-Z]+)-(?=\d)', lambda m: m[0] if m[1] == 'TBC' else m[1] + ' ', a)
        s.f = {}; s.names = {}
        for row in f['Dashboard'].iter_rows(max_row=1100):
            for c in row:
                x = c.value
                if x is None: continue
                s.f[(c.row, c.column)] = x.text if hasattr(x, 'text') else ser(x)
        for n, d in f.defined_names.items(): s.names[n] = d.attr_text
        s.today = today; s.memo = {}; s.ast = {}
    def parse(s, t):
        if t not in s.ast: s.ast[t] = Parser(t).parse()
        return s.ast[t]
    def cell(s, sh, r, c):
        if sh == 'S': return s.data.get((r, c))
        v = s.anchor(r, c); return v[0][0] if isinstance(v, list) else v
    def anchor(s, r, c):
        k = (r, c)
        if k not in s.memo:
            x = s.f.get(k)
            if isinstance(x, str) and x.startswith('='):
                s.memo[k] = 'ERR:#CYCLE'; s.pos = k
                try: v = s.val(s.ev(s.parse(x[1:]), {'_pos': k}))
                except Err as e: v = str(e)
                s.memo[k] = v
            else: s.memo[k] = x
        return s.memo[k]
    def val(s, x):
        if not isinstance(x, Ref): return x
        if x.r1 == x.r2 and x.c1 == x.c2: return s.cell(x.sh, x.r1, x.c1)
        if x.sh == 'S': g = s.data.get; return [[g((r, c)) for c in range(x.c1, x.c2 + 1)] for r in range(x.r1, x.r2 + 1)]
        return [[s.cell(x.sh, r, c) for c in range(x.c1, x.c2 + 1)] for r in range(x.r1, x.r2 + 1)]
    # ---- evaluation
    def ev(s, n, env):
        k = n[0]
        if k == 'c': return n[1]
        if k == 'arr': return [list(r) for r in n[1]]
        if k == 'ref':
            sh, a, b = n[1:]; return Ref(sh, a[0], a[1], b[0], b[1])
        if k == 'name':
            if n[1].lower() in env: return env[n[1].lower()]
            if n[1] in s.names: return s.ev(s.parse(s.names[n[1]]), {})
            raise Err('ERR:#NAME ' + n[1])
        if k == 'rng':
            a, b = s.ev(n[1], env), s.ev(n[2], env); return Ref(a.sh, min(a.r1, b.r1), min(a.c1, b.c1), max(a.r2, b.r2), max(a.c2, b.c2))
        if k == 'un': return s.bc(lambda a: a if iserr(a) else (-num(a) if n[1] == '-' else a) if not iserr(num(a)) or n[1] == '+' else VAL, s.val(s.ev(n[2], env)))
        if k == 'bin': return s.bc(OPS[n[1]], s.val(s.ev(n[2], env)), s.val(s.ev(n[3], env)))
        if k == 'call':
            f = n[1]; a = n[2]
            if f.lower() in env or f in s.names: return s.app(env.get(f.lower()) or s.ev(('name', f), env), [s.val(s.ev(x, env)) for x in a])
            if f == 'LET':
                e = dict(env)
                for i in range(0, len(a) - 1, 2): e[a[i][1].lower()] = s.ev(a[i + 1], e)
                return s.ev(a[-1], e)
            if f == 'LAMBDA': return Lam([x[1].lower() for x in a[:-1]], a[-1], env)
            if f == 'IF':
                t = s.val(s.ev(a[0], env))
                if not isinstance(t, list): return t if iserr(t) else s.ev(a[1], env) if truth(t) else (s.ev(a[2], env) if len(a) > 2 else False)
                return s.bc(lambda t, x, y: t if iserr(t) else x if truth(t) else y, t, s.val(s.ev(a[1], env)), s.val(s.ev(a[2], env)) if len(a) > 2 else False)
            if f in ('IFERROR',):
                try: v = s.val(s.ev(a[0], env))
                except Err as e: v = str(e)
                if not isinstance(v, list): return s.val(s.ev(a[1], env)) if iserr(v) else v
                return s.bc(lambda x, y: y if iserr(x) else x, v, s.val(s.ev(a[1], env)))
            if f == 'ANCHORARRAY':
                r = s.ev(a[0], env); v = s.anchor(r.r1, r.c1)
                if iserr(v): raise Err(v)
                return v
            args = [s.ev(x, env) if x is not None else None for x in a]
            if f == 'INDEX': return s.index(*args)
            if f in ('ROW', 'COLUMN'):
                if not args: return env['_pos'][0 if f == 'ROW' else 1]
                r = args[0]; return [[i] for i in range(r.r1, r.r2 + 1)] if f == 'ROW' and r.r2 > r.r1 else r.r1 if f == 'ROW' else r.c1
            if f == 'ROWS' and isinstance(args[0], Ref): return args[0].r2 - args[0].r1 + 1
            args = [s.val(x) for x in args]
            fn = getattr(s, 'f_' + f.replace('.', '_'), None)
            if fn: return fn(*args)
            if f in SCALAR: return s.bc(SCALAR[f], *args)
            raise Err('ERR:#NAME ' + f)
        raise Exception(n)
    def bc(s, fn, *a):
        A = [x for x in a if isinstance(x, list)]
        if not A: return fn(*a)
        R = max(len(x) for x in A); C = max(len(x[0]) for x in A); out = []
        def g(x, r, c):
            if not isinstance(x, list): return x
            h, w = len(x), len(x[0]); r = 0 if h == 1 else r; c = 0 if w == 1 else c
            return x[r][c] if r < h and c < w else NA
        return [[fn(*[g(x, r, c) for x in a]) for c in range(C)] for r in range(R)]
    def app(s, l, args):
        e = dict(l.env); e.update(zip(l.ps, args)); return s.val(s.ev(l.body, e))
    def index(s, x, r=None, c=None):
        r = s.val(r) if r is not None else 0; c = s.val(c) if c is not None else None
        if isinstance(r, list) : return s.bc(lambda i: one(s.index(x, i, c)), r)
        if iserr(r) or iserr(c): raise Err(VAL)
        if r == '' : raise Err(VAL)
        r = int(r or 0)
        if isinstance(x, Ref):
            if c is None:
                if x.r1 == x.r2: r, c = 0, r
                else: c = 0
            c = int(c or 0)
            if r > x.r2 - x.r1 + 1 or c > x.c2 - x.c1 + 1: raise Err('ERR:#REF!')
            return Ref(x.sh, x.r1 + r - 1 if r else x.r1, x.c1 + c - 1 if c else x.c1, x.r1 + r - 1 if r else x.r2, x.c1 + c - 1 if c else x.c2)
        if not isinstance(x, list): x = [[x]]
        if c is None:
            if len(x) == 1: r, c = 0, r
            else: c = 0
        c = int(c or 0)
        if r > len(x) or c > len(x[0]): raise Err('ERR:#REF!')
        rows = [x[r - 1]] if r else x; out = [[q[c - 1]] if c else list(q) for q in rows]
        return out[0][0] if len(out) == 1 and len(out[0]) == 1 else out
    # ---- lambda helpers
    def f_MAP(s, *a): l = a[-1]; return s.bc(lambda *x: one(s.app(l, x)), *a[:-1])
    def f_BYCOL(s, x, l): x = arr(x); return [[one(s.app(l, [[[r[c]] for r in x]])) for c in range(len(x[0]))]]
    def f_BYROW(s, x, l): return [[one(s.app(l, [[r]]))] for r in arr(x)]
    def f_REDUCE(s, i, x, l):
        for v in flat(x): i = s.app(l, [i, v])
        return i
    def f_SCAN(s, i, x, l):
        out = []
        for r in arr(x):
            o = []
            for v in r: i = s.app(l, [i, v]); o.append(i)
            out.append(o)
        return out
    # ---- arrays
    def f_FILTER(s, x, m, e=None):
        x = arr(x); m = arr(m)
        if len(m) == 1 and len(x) != 1 or len(m) == 1 and len(m[0]) == len(x[0]) and len(x) == 1:
            k = [i for i, v in enumerate(m[0]) if truth(v)]; o = [[r[i] for i in k] for r in x] if k else []
        else: o = [r for r, v in zip(x, m) if truth(v[0])]
        if not o:
            if e is None: raise Err('ERR:#CALC!')
            return e
        return o
    def f_UNIQUE(s, x):
        seen = set(); o = []
        for r in arr(x):
            k = tuple(v.lower() if isinstance(v, str) else v for v in r)
            if k not in seen: seen.add(k); o.append(r)
        return o
    def f_SORT(s, x): return sorted(arr(x), key=lambda r: key(r[0]))
    def f_SORTBY(s, x, *a):
        x = arr(x); idx = list(range(len(x)))
        for i in range((len(a) - 1) // 2 * 2, -1, -2):
            k = [r[0] for r in arr(a[i])]; o = a[i + 1] if i + 1 < len(a) else 1
            idx.sort(key=lambda j: key(k[j]), reverse=o == -1)
        return [x[j] for j in idx]
    def f_TOCOL(s, x, ig=0):
        o = [[v] for r in arr(x) for v in r if not (ig == 3 and (v is None or iserr(v)))]
        if not o: raise Err('ERR:#CALC!')
        return o
    def f_HSTACK(s, *a): a = [arr(x) for x in a]; h = max(map(len, a)); return [[v for x in a for v in (x[i] if i < len(x) else [NA] * len(x[0]))] for i in range(h)]
    def f_VSTACK(s, *a): a = [arr(x) for x in a]; w = max(len(x[0]) for x in a); return [r + [NA] * (w - len(r)) for x in a for r in x]
    def f_DROP(s, x, n): x = arr(x); return x[n:] if n > 0 else x[:n]
    def f_CHOOSECOLS(s, x, *c): return [[r[i - 1] for i in c] for r in arr(x)]
    def f_SEQUENCE(s, r, c=1, st=1, step=1): return [[st + (i * c + j) * step for j in range(int(c))] for i in range(int(r))]
    def f_TRANSPOSE(s, x): return [list(r) for r in zip(*arr(x))]
    def f_MMULT(s, a, b):
        b = arr(b); nz = [[(j, num(v)) for j, v in enumerate(r) if v] for r in b]; o = []
        for r in arr(a):
            t = [0] * len(b[0])
            for v, row in zip(r, nz):
                if v:
                    for j, w in row: t[j] += v * w
            o.append(t)
        return o
    def f_ROWS(s, x): return len(arr(x))
    def f_COLUMNS(s, x): return len(arr(x)[0])
    def f_XLOOKUP(s, k, a, b, e=None, m=0, d=1):
        a = [r[0] for r in arr(a)]; b = [r[0] for r in arr(b)]; ix = {}
        for i in (range(len(a)) if d == -1 else range(len(a) - 1, -1, -1)): ix[lk(a[i])] = b[i]
        el = lambda q: ix[lk(q)] if lk(q) in ix else (e if e is not None and not isinstance(e, list) else NA)
        if isinstance(e, list): return [[ix.get(lk(q[0]), e[i][0])] for i, q in enumerate(arr(k))]
        return s.bc(el, k)
    def f_XMATCH(s, k, a):
        ix = {}
        for i, v in enumerate(flat(a)): ix.setdefault(lk(v), i + 1)
        return s.bc(lambda q: ix.get(lk(q), NA), k)
    # ---- aggregates
    def nums(s, a):
        o = []
        for x in a:
            for v in flat(x):
                if iserr(v): raise Err(v)
                if isnum(v): o.append(v)
        return o
    def f_SUM(s, *a): return sum(s.nums(a))
    def f_MAX(s, *a): return max(s.nums(a), default=0)
    def f_MIN(s, *a): return min(s.nums(a), default=0)
    def f_COUNT(s, *a): return sum(isnum(v) for x in a for v in flat(x))
    def f_SUMPRODUCT(s, x): return sum(s.nums([x]))
    def ifs(s, x, a, fn):
        x = flat(x); cr = [flat(a[i]) for i in range(0, len(a), 2)]; ks = [a[i] for i in range(1, len(a), 2)]
        def one_(*k):
            t = []
            for i, v in enumerate(x):
                if isnum(v) and all(crit(c[i], q) for c, q in zip(cr, k)): t.append(v)
            return fn(t)
        return s.bc(one_, *ks)
    def f_SUMIFS(s, x, *a): return s.ifs(x, a, sum)
    def f_MAXIFS(s, x, *a): return s.ifs(x, a, lambda t: max(t, default=0))
    def f_MINIFS(s, x, *a): return s.ifs(x, a, lambda t: min(t, default=0))
    def f_AND(s, *a): return all(truth(v) for x in a for v in flat(x))
    def f_OR(s, *a): return any(truth(v) for x in a for v in flat(x))
    def f_TEXTJOIN(s, d, ig, *a): return d.join(txt(v) for x in a for v in flat(x) if not (ig and txt(v) == ''))
    def f_TODAY(s): return s.today
    def f_ISERROR(s, x): return s.bc(iserr, x)
    def f_N(s, x): return s.bc(lambda v: v if isnum(v) else 1 if v is True else 0, x)
    def f_NA(s): return NA

one = lambda v: v[0][0] if isinstance(v, list) else v
arr = lambda x: x if isinstance(x, list) else [[x]]
flat = lambda x: [v for r in x for v in r] if isinstance(x, list) else [x]
lk = lambda v: v.lower() if isinstance(v, str) else v
key = lambda v: (0, v) if isnum(v) else (1, str(v or '').lower())
def crit(v, q):
    if isinstance(q, str) and (m := re.match(r'(<=|>=|<|>)(.*)', q)):
        b = float(m[2]); return isnum(v) and {'<=': v <= b, '>=': v >= b, '<': v < b, '>': v > b}[m[1]]
    return lk(v) == lk(q)
def truth(v):
    if iserr(v): raise Err(v)
    if isinstance(v, str): raise Err(VAL)
    return bool(v)
def num(v):
    if v is None: return 0
    if isinstance(v, bool): return int(v)
    if isinstance(v, str):
        if iserr(v): return v
        try: return float(v) if '.' in v else int(v)
        except ValueError: return VAL
    return v
def txt(v):
    if v is None: return ''
    if v is True or v is False: return str(v).upper()
    if isinstance(v, float): return str(int(v)) if v == int(v) else repr(v)
    return str(v)
def arith(f):
    def g(a, b):
        a, b = num(a), num(b)
        if iserr(a): return a
        if iserr(b): return b
        try: return f(a, b)
        except ZeroDivisionError: return 'ERR:#DIV/0!'
    return g
def cmp(f):
    def g(a, b):
        if iserr(a): return a
        if iserr(b): return b
        rank = lambda v: 2 if isinstance(v, bool) else 1 if isinstance(v, str) else 0
        if a is None: a = '' if isinstance(b, str) else 0
        if b is None: b = '' if isinstance(a, str) else 0
        x, y = (rank(a), lk(a)), (rank(b), lk(b)); return f(x, y)
    return g
OPS = {'+': arith(lambda a, b: a + b), '-': arith(lambda a, b: a - b), '*': arith(lambda a, b: a * b), '/': arith(lambda a, b: a / b), '^': arith(lambda a, b: a ** b),
       '&': lambda a, b: a if iserr(a) else b if iserr(b) else txt(a) + txt(b), '=': cmp(lambda a, b: a == b), '<>': cmp(lambda a, b: a != b), '<': cmp(lambda a, b: a < b), '>': cmp(lambda a, b: a > b), '<=': cmp(lambda a, b: a <= b), '>=': cmp(lambda a, b: a >= b)}
rnd = lambda x, d=0: math.copysign(math.floor(float('%.14g' % (abs(x) * 10 ** d)) + .5) / 10 ** d, x) + 0
off = lambda n, w: w[(n + 5) % 7] == '1'      # serial 2 = Monday
def workday(a, n, w):
    a, n = int(a), int(n); st = 1 if n > 0 else -1; k = abs(n)
    while k:
        a += st
        if not off(a, w): k -= 1
    return a
def netdays(a, b, w):
    a, b = int(a), int(b)
    return -netdays(b, a, w) if a > b else sum(not off(d, w) for d in range(a, b + 1))
D = lambda n: dt.date(1899, 12, 30) + dt.timedelta(int(n))
def TEXT(v, f):
    if iserr(v): return v
    if not isnum(v): return txt(v)
    if f == '0.0%': return '%.1f%%' % rnd(v * 100, 1)
    if f in ('0', '#,##0'): return format(int(rnd(v)), ',' if ',' in f else '')
    if f == '0.0': return '%.1f' % rnd(v, 1)
    d = D(v); m = {'ddd': '%a', 'dd': '%d', 'd': str(d.day), 'mmm': '%b', 'mm': '%m', 'yyyy': '%Y', 'yy': '%y'}
    return re.sub(r'd+|m+|y+', lambda x: d.strftime(m[x[0]]), f)
SCALAR = {'TEXT': TEXT, 'ISNUMBER': isnum, 'TRIM': lambda v: re.sub(' +', ' ', txt(v)).strip(' '), 'UPPER': lambda v: txt(v).upper(), 'CHAR': chr, 'NOT': lambda v: not truth(v),
    'RIGHT': lambda v, n=1: txt(v)[-int(n):], 'LEFT': lambda v, n=1: v if iserr(v) else txt(v)[:int(n)], 'MID': lambda v, a, n: txt(v)[int(a) - 1:int(a) - 1 + int(n)],
    'SUBSTITUTE': lambda v, a, b: txt(v).replace(a, b), 'SEARCH': lambda a, b: (txt(b).lower().find(a.lower()) + 1) or VAL, 'INT': lambda v: math.floor(v), 'MOD': lambda a, b: a % b,
    'ROUND': lambda v, d: rnd(v, int(d)), 'ROUNDUP': lambda v, d: math.copysign(math.ceil(float('%.14g' % abs(v))), v), 'WEEKDAY': lambda n: (int(n) - 1) % 7 + 1,
    'DATE': lambda y, m, d: (dt.date(int(y), int(m), int(d)) - dt.date(1899, 12, 30)).days, 'WORKDAY.INTL': workday, 'NETWORKDAYS.INTL': netdays}

TOK = re.compile(r'''\s*(?:(?P<str>"(?:[^"]|"")*")|(?P<sh>'SUM\'\'27'!|Dashboard!)|(?P<num>\d+\.?\d*(?:E\+?\d+)?)|(?P<ref>\$?[A-Z]{1,3}\$?\d+(?![\w(.]))|(?P<col>\$[A-Z]{1,3}(?=:\$[A-Z])|(?<=:)\$[A-Z]{1,3}(?![\w$]))|(?P<id>[A-Za-z_][\w.]*)|(?P<op><>|<=|>=|[-+*/^&=<>(),:{};]))''')
class Parser:
    def __init__(s, t):
        t = re.sub(r'_xlfn\.|_xlpm\.|_xlws\.', '', t); s.t = []; i = 0
        while i < len(t):
            m = TOK.match(t, i)
            if not m:
                if not t[i:].strip(): break
                raise Exception('tok ' + t[i:i + 40])
            s.t.append((m.lastgroup, m[m.lastgroup])); i = m.end()
        s.t.append(('end', '')); s.i = 0
    def pk(s): return s.t[s.i]
    def nx(s): s.i += 1; return s.t[s.i - 1]
    def parse(s): e = s.ex(0); assert s.pk()[0] == 'end', s.pk(); return e
    P = {'=': 1, '<>': 1, '<': 1, '>': 1, '<=': 1, '>=': 1, '&': 2, '+': 3, '-': 3, '*': 4, '/': 4, '^': 5}
    def ex(s, p):
        l = s.un()
        while s.pk()[0] == 'op' and s.P.get(s.pk()[1], 0) > p: o = s.nx()[1]; l = ('bin', o, l, s.ex(s.P[o]))
        return l
    def un(s):
        if s.pk() in (('op', '-'), ('op', '+')): o = s.nx()[1]; return ('un', o, s.un())
        l = s.pr()
        while s.pk() == ('op', ':'): s.nx(); l = ('rng', l, s.pr())
        return l
    def pr(s, sh='D'):
        k, v = s.nx()
        if k == 'str': return ('c', v[1:-1].replace('""', '"'))
        if k == 'num': return ('c', float(v) if '.' in v or 'E' in v else int(v))
        if k == 'sh': return s.pr('S' if 'SUM' in v else 'D')
        if k == 'ref':
            a = s.co(v); b = a
            if s.pk() == ('op', ':') and s.t[s.i + 1][0] == 'ref': s.nx(); b = s.co(s.nx()[1])
            return ('ref', sh, a, b)
        if k == 'col': s.nx(); b = s.nx()[1]; return ('ref', sh, (1, ci(v[1:])), (MAXR, ci(b[1:])))
        if k == 'id':
            if s.pk() == ('op', '('):
                s.nx(); a = []
                if s.pk() == ('op', ')'): s.nx(); return ('call', v, a)
                while 1:
                    a.append(None if s.pk()[1] in (',', ')') and s.pk()[0] == 'op' else s.ex(0))
                    if s.nx()[1] == ')': return ('call', v, a)
            return ('c', v == 'TRUE') if v in ('TRUE', 'FALSE') else ('name', v)
        if v == '(': e = s.ex(0); assert s.nx()[1] == ')'; return e
        if v == '{':
            rows = [[]]
            while 1:
                k, x = s.nx(); rows[-1].append(x[1:-1] if k == 'str' else float(x)); d = s.nx()[1]
                if d == '}': return ('arr', rows)
                if d == ';': rows.append([])
        raise Exception(('parse', k, v))
    def co(s, v): m = re.match(r'\$?([A-Z]+)\$?(\d+)', v); r = int(m[2]); return (min(r, MAXR) if r > 1200 else r, ci(m[1]))

if __name__ == '__main__':
    path, today, out = sys.argv[1:4]   # optional 4th: another workbook in the same layout, used for the data
    b = Book(path, (dt.date.fromisoformat(today) - dt.date(1899, 12, 30)).days, *sys.argv[4:5])
    res = {}
    for name in 'CM CN CQ CR CS CT CU CV CW DE DF DG DO DP DQ DR FH FI GE GD NR DV FL FO FP FR FS LV LX LY LZ MA MB MC NB ND NC EE'.split():
        v = b.anchor(5, ci(name)); res[name] = [r[0] for r in v] if isinstance(v, list) else v
    for a in 'E6 E7 E16 F7 F15 F16 B7 B10 B12 B16 B17 O6 B44 O44 DX5 DZ5 MO5 MP5'.split():
        m = re.match(r'([A-Z]+)(\d+)', a); res[a] = b.anchor(int(m[2]), ci(m[1]))
    res['T'] = [b.anchor(r, ci('T')) for r in range(141, 153)]
    json.dump(res, open(out, 'w'), ensure_ascii=False, indent=0, default=str)
