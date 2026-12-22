// Sparrow Production: a single-file desktop app. It serves the web interface on this PC and,
// for other devices on the same network, keeps the data as JSON files beside the program.
package main

import (
	"bufio"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"
)

//go:embed dist/app.html
var page []byte

// initialPassword is the first manager password. Set at build time so it is not in the source.
var initialPassword = ""

const maxBody = 64 << 20

var keyRe = regexp.MustCompile(`^(settings|(season|prod|img):[A-Za-z0-9_-]{1,40})$`)
var procs = map[string]bool{"cut": true, "sew": true, "wash": true, "fin": true, "pack": true}

type doc struct {
	Rev  int64           `json:"rev"`
	Data json.RawMessage `json:"data"`
}
type secret struct{ Salt, Hash string }
type meta struct {
	Rev      int64
	Manager  *secret
	Input    *secret
	InputSet bool `json:"inputSet"`
}
type session struct {
	role string
	exp  time.Time
}
type store struct {
	sync.Mutex
	dir    string
	meta   meta
	docs   map[string]*doc
	tokens map[string]session
	fails  map[string][]time.Time
}

func hash(pw string, salt []byte) string {
	k, err := pbkdf2.Key(sha256.New, pw, salt, 210000, 32)
	if err != nil {
		panic(err)
	}
	return hex.EncodeToString(k)
}
func newSecret(pw string) *secret {
	s := make([]byte, 16)
	rand.Read(s)
	return &secret{hex.EncodeToString(s), hash(pw, s)}
}
func (s *secret) ok(pw string) bool {
	if s == nil {
		return false
	}
	salt, _ := hex.DecodeString(s.Salt)
	return subtle.ConstantTimeCompare([]byte(hash(pw, salt)), []byte(s.Hash)) == 1
}

func writeFile(path string, b []byte) error {
	f, err := os.OpenFile(path+".tmp", os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	_, err = f.Write(b)
	if err == nil {
		err = f.Sync()
	}
	if e := f.Close(); err == nil {
		err = e
	}
	if err != nil {
		return err
	}
	return os.Rename(path+".tmp", path)
}
func (s *store) docPath(key string) string {
	return filepath.Join(s.dir, "docs", strings.Replace(key, ":", "_", 1)+".json")
}

func open(dir string) (*store, error) {
	s := &store{dir: dir, docs: map[string]*doc{}, tokens: map[string]session{}, fails: map[string][]time.Time{}}
	for _, d := range []string{"docs", "backups"} {
		if err := os.MkdirAll(filepath.Join(dir, d), 0o700); err != nil {
			return nil, err
		}
	}
	b, err := os.ReadFile(filepath.Join(dir, "meta.json"))
	if err == nil {
		if err = json.Unmarshal(b, &s.meta); err != nil {
			return nil, fmt.Errorf("meta.json: %w", err)
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	files, _ := filepath.Glob(filepath.Join(dir, "docs", "*.json"))
	for _, f := range files {
		b, err := os.ReadFile(f)
		if err != nil {
			return nil, err
		}
		d := &doc{}
		if err := json.Unmarshal(b, d); err != nil {
			return nil, fmt.Errorf("%s: %w", f, err)
		}
		key := strings.Replace(strings.TrimSuffix(filepath.Base(f), ".json"), "_", ":", 1)
		if keyRe.MatchString(key) {
			s.docs[key] = d
			s.meta.Rev = max(s.meta.Rev, d.Rev)
		}
	}
	if s.meta.Manager == nil {
		if initialPassword == "" {
			return nil, errors.New("no manager password: build with -ldflags \"-X main.initialPassword=...\" or run once with -set-password")
		}
		s.meta.Manager = newSecret(initialPassword)
	}
	// Data entry starts with the same password; once set up, clearing it in Settings stays cleared.
	if !s.meta.InputSet && initialPassword != "" {
		if s.meta.Input == nil {
			s.meta.Input = newSecret(initialPassword)
		}
		s.meta.InputSet = true
	}
	return s, s.saveMeta()
}
func (s *store) saveMeta() error {
	b, _ := json.Marshal(s.meta)
	return writeFile(filepath.Join(s.dir, "meta.json"), b)
}

// put stores one document (data nil deletes it, keeping a tombstone so other devices notice).
func (s *store) put(key string, data json.RawMessage) error {
	if data == nil {
		data = json.RawMessage("null")
	}
	d := &doc{s.meta.Rev + 1, data}
	b, err := json.Marshal(d)
	if err != nil {
		return err
	}
	if err := writeFile(s.docPath(key), b); err != nil {
		return err
	}
	s.meta.Rev++
	s.docs[key] = d
	return nil
}

func (s *store) backup(label string) error {
	out := map[string]json.RawMessage{}
	for k, d := range s.docs {
		if string(d.Data) != "null" {
			out[k] = d.Data
		}
	}
	if len(out) == 0 {
		return nil
	}
	b, err := json.Marshal(map[string]any{"app": "sparrow-production", "docs": out})
	if err != nil {
		return err
	}
	dir := filepath.Join(s.dir, "backups")
	if err := writeFile(filepath.Join(dir, time.Now().Format("2006-01-02_150405")+"_"+label+".json"), b); err != nil {
		return err
	}
	// daily files and the ones made before a change are trimmed separately
	for _, l := range []string{"daily", "before-import", "before-restore"} {
		old, _ := filepath.Glob(filepath.Join(dir, "*_"+l+".json"))
		sort.Strings(old)
		for len(old) > 40 {
			os.Remove(old[0])
			old = old[1:]
		}
	}
	return nil
}
func (s *store) dailyBackup() {
	s.Lock()
	defer s.Unlock()
	if m, _ := filepath.Glob(filepath.Join(s.dir, "backups", time.Now().Format("2006-01-02")+"_*_daily.json")); len(m) == 0 {
		if err := s.backup("daily"); err != nil {
			log.Println("backup:", err)
		}
	}
}

type logLine struct {
	T     string  `json:"t"`
	By    string  `json:"by"`
	Role  string  `json:"role"`
	Sid   string  `json:"sid"`
	Row   string  `json:"row"`
	K     string  `json:"k"`
	Date  string  `json:"date"`
	Old   float64 `json:"old"`
	New   float64 `json:"new"`
	Late  bool    `json:"late,omitempty"`
	Event string  `json:"event,omitempty"`
}

func (s *store) addLog(ls []logLine) {
	f, err := os.OpenFile(filepath.Join(s.dir, "log.jsonl"), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		log.Println("log:", err)
		return
	}
	defer f.Close()
	for _, l := range ls {
		b, _ := json.Marshal(l)
		f.Write(append(b, '\n'))
	}
}

func clip(s string, n int) string {
	if r := []rune(strings.TrimSpace(s)); len(r) > n {
		return string(r[:n])
	} else {
		return string(r)
	}
}

type httpErr struct {
	code int
	msg  string
}

func (e httpErr) Error() string { return e.msg }
func bad(code int, m string) error {
	return httpErr{code, m}
}

type handler func(role string, r *http.Request) (any, error)

// api wraps a handler with role checks. need: "" anyone, "input" data entry, "manager".
func (s *store) api(need string, h handler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		if r.Header.Get("X-App") != "1" { // forces a CORS preflight, so other sites cannot call the API
			w.WriteHeader(400)
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, maxBody)
		s.Lock()
		defer s.Unlock()
		role := ""
		tok := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		if t, ok := s.tokens[tok]; ok && time.Now().Before(t.exp) {
			role = t.role
		} else if s.meta.Input == nil {
			role = "input"
		}
		var out any
		var err error
		if need == "manager" && role != "manager" || need == "input" && role == "" {
			err = bad(401, "login")
		} else {
			out, err = h(role, r)
		}
		if err != nil {
			code := 500
			var he httpErr
			if errors.As(err, &he) {
				code = he.code
			}
			w.WriteHeader(code)
			out = map[string]string{"error": err.Error()}
		}
		json.NewEncoder(w).Encode(out)
	}
}
func body(r *http.Request, v any) error {
	b, err := io.ReadAll(r.Body)
	if err != nil {
		return bad(413, "too large")
	}
	if json.Unmarshal(b, v) != nil {
		return bad(400, "bad request")
	}
	return nil
}

func (s *store) lockDays() int {
	v := struct{ SewLockDays *int }{}
	if d := s.docs["settings"]; d != nil {
		json.Unmarshal(d.Data, &v)
	}
	if v.SewLockDays != nil {
		return *v.SewLockDays
	}
	return 2
}

func (s *store) routes() http.Handler {
	m := http.NewServeMux()
	m.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'self'")
		w.Write(page)
	})
	m.HandleFunc("GET /api/ping", func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, "sparrow-production") })

	m.HandleFunc("GET /api/state", s.api("", func(role string, r *http.Request) (any, error) {
		out := map[string]any{"rev": s.meta.Rev, "role": role, "inputLocked": s.meta.Input != nil, "today": time.Now().Format("2006-01-02")}
		if role == "" {
			return out, nil
		}
		var since int64
		fmt.Sscan(r.URL.Query().Get("since"), &since)
		ch := map[string]*doc{}
		for k, d := range s.docs {
			if d.Rev > since {
				ch[k] = d
			}
		}
		out["docs"] = ch
		return out, nil
	}))

	m.HandleFunc("POST /api/login", s.api("", func(_ string, r *http.Request) (any, error) {
		var q struct{ Password, As string }
		if err := body(r, &q); err != nil {
			return nil, err
		}
		ip, _, _ := net.SplitHostPort(r.RemoteAddr)
		var recent []time.Time
		for _, t := range s.fails[ip] {
			if time.Since(t) < 5*time.Minute {
				recent = append(recent, t)
			}
		}
		if s.fails[ip] = recent; len(recent) >= 8 {
			return nil, bad(429, "wait")
		}
		role := ""
		// both roles may share a password: the data entry screen then gives data entry rights only
		if q.As == "input" && s.meta.Input.ok(q.Password) {
			role = "input"
		} else if s.meta.Manager.ok(q.Password) {
			role = "manager"
		} else if s.meta.Input.ok(q.Password) {
			role = "input"
		} else {
			s.fails[ip] = append(recent, time.Now())
			return nil, bad(403, "wrong password")
		}
		delete(s.fails, ip)
		for k, t := range s.tokens {
			if time.Now().After(t.exp) {
				delete(s.tokens, k)
			}
		}
		b := make([]byte, 24)
		rand.Read(b)
		tok := hex.EncodeToString(b)
		s.tokens[tok] = session{role, time.Now().Add(16 * time.Hour)}
		return map[string]string{"token": tok, "role": role}, nil
	}))

	m.HandleFunc("POST /api/logout", s.api("", func(_ string, r *http.Request) (any, error) {
		delete(s.tokens, strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))
		return map[string]bool{"ok": true}, nil
	}))

	// one or more daily quantities; q is the full quantity for that date, so sending it twice is harmless
	m.HandleFunc("POST /api/entries", s.api("input", func(role string, r *http.Request) (any, error) {
		var q struct {
			Sid, By string
			Entries []struct {
				Row, Label, K, Date string
				Q                   float64
			}
		}
		if err := body(r, &q); err != nil {
			return nil, err
		}
		key := "prod:" + q.Sid
		d := s.docs[key]
		if !keyRe.MatchString(key) || d == nil || string(d.Data) == "null" {
			return nil, bad(404, "season not found")
		}
		p := map[string]map[string]map[string]float64{}
		if err := json.Unmarshal(d.Data, &p); err != nil {
			return nil, err
		}
		now := time.Now()
		today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
		lock := s.lockDays()
		var ls []logLine
		for _, e := range q.Entries {
			day, err := time.Parse("2006-01-02", e.Date)
			if err != nil || !procs[e.K] || e.Row == "" || len(e.Row) > 300 || e.Q != float64(int64(e.Q)) || e.Q > 1e6 || e.Q < -1e6 {
				return nil, bad(400, "bad entry")
			}
			age := int(today.Sub(day).Hours() / 24)
			if age < 0 {
				return nil, bad(400, "future date")
			}
			if role != "manager" && age > lock {
				return nil, bad(423, "locked date")
			}
			if p[e.Row] == nil {
				p[e.Row] = map[string]map[string]float64{}
			}
			if p[e.Row][e.K] == nil {
				p[e.Row][e.K] = map[string]float64{}
			}
			old := p[e.Row][e.K][e.Date]
			if old == e.Q {
				continue
			}
			if e.Q == 0 {
				delete(p[e.Row][e.K], e.Date)
			} else {
				p[e.Row][e.K][e.Date] = e.Q
			}
			ls = append(ls, logLine{T: now.Format(time.RFC3339), By: clip(q.By, 40), Role: role, Sid: q.Sid, Row: clip(e.Label, 160), K: e.K, Date: e.Date, Old: old, New: e.Q, Late: age > lock})
		}
		if len(ls) > 0 {
			b, _ := json.Marshal(p)
			if err := s.put(key, b); err != nil {
				return nil, err
			}
			s.addLog(ls)
		}
		return map[string]any{"rev": s.docs[key].Rev}, nil
	}))

	m.HandleFunc("POST /api/docs", s.api("manager", func(role string, r *http.Request) (any, error) {
		var q struct {
			By, Event string
			Backup    bool
			Docs      map[string]struct {
				If   int64
				Data json.RawMessage
			}
		}
		if err := body(r, &q); err != nil {
			return nil, err
		}
		keys := []string{}
		for k, d := range q.Docs {
			var cur int64
			if s.docs[k] != nil {
				cur = s.docs[k].Rev
			}
			if !keyRe.MatchString(k) {
				return nil, bad(400, "bad key")
			}
			if cur != d.If {
				return nil, bad(409, "changed on another device")
			}
			keys = append(keys, k)
		}
		if q.Backup {
			if err := s.backup("before-import"); err != nil {
				return nil, err
			}
		}
		sort.Strings(keys)
		for _, k := range keys {
			if err := s.put(k, q.Docs[k].Data); err != nil {
				return nil, err
			}
		}
		if q.Event != "" {
			s.addLog([]logLine{{T: time.Now().Format(time.RFC3339), By: clip(q.By, 40), Role: role, Event: clip(q.Event, 300)}})
		}
		return map[string]any{"rev": s.meta.Rev}, nil
	}))

	m.HandleFunc("GET /api/log", s.api("manager", func(string, *http.Request) (any, error) {
		f, err := os.Open(filepath.Join(s.dir, "log.jsonl"))
		if err != nil {
			return []any{}, nil
		}
		defer f.Close()
		ring := []json.RawMessage{}
		sc := bufio.NewScanner(f)
		sc.Buffer(nil, 1<<20)
		for sc.Scan() {
			if b := append(json.RawMessage{}, sc.Bytes()...); json.Valid(b) {
				ring = append(ring, b)
			}
			if len(ring) > 4000 {
				ring = append([]json.RawMessage{}, ring[2000:]...)
			}
		}
		return ring[max(0, len(ring)-2000):], nil
	}))

	m.HandleFunc("POST /api/password", s.api("manager", func(_ string, r *http.Request) (any, error) {
		var q struct{ Role, Password, Current string }
		if err := body(r, &q); err != nil {
			return nil, err
		}
		if !s.meta.Manager.ok(q.Current) {
			return nil, bad(403, "wrong password")
		}
		switch {
		case q.Role == "manager" && len(q.Password) >= 6:
			s.meta.Manager = newSecret(q.Password)
		case q.Role == "input" && q.Password == "":
			s.meta.Input = nil
		case q.Role == "input" && len(q.Password) >= 4:
			s.meta.Input = newSecret(q.Password)
		default:
			return nil, bad(400, "too short")
		}
		me := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		for k, t := range s.tokens {
			if t.role == q.Role && k != me {
				delete(s.tokens, k)
			}
		}
		return map[string]bool{"ok": true}, s.saveMeta()
	}))

	m.HandleFunc("GET /api/backups", s.api("manager", func(string, *http.Request) (any, error) {
		out := []map[string]any{}
		fs, _ := filepath.Glob(filepath.Join(s.dir, "backups", "*.json"))
		sort.Sort(sort.Reverse(sort.StringSlice(fs)))
		for _, f := range fs {
			if st, err := os.Stat(f); err == nil {
				out = append(out, map[string]any{"name": filepath.Base(f), "size": st.Size()})
			}
		}
		return out, nil
	}))

	// restore from a named backup on this PC or from the contents of a downloaded one
	m.HandleFunc("POST /api/restore", s.api("manager", func(role string, r *http.Request) (any, error) {
		var q struct {
			Name, By string
			Docs     map[string]json.RawMessage
		}
		if err := body(r, &q); err != nil {
			return nil, err
		}
		if q.Name != "" {
			b, err := os.ReadFile(filepath.Join(s.dir, "backups", filepath.Base(q.Name)))
			if err != nil || json.Unmarshal(b, &q) != nil {
				return nil, bad(404, "backup not found")
			}
		}
		if len(q.Docs) == 0 {
			return nil, bad(400, "empty backup")
		}
		for k := range q.Docs {
			if !keyRe.MatchString(k) {
				return nil, bad(400, "bad key")
			}
		}
		if err := s.backup("before-restore"); err != nil {
			return nil, err
		}
		for k := range s.docs {
			if q.Docs[k] == nil && string(s.docs[k].Data) != "null" {
				if err := s.put(k, nil); err != nil {
					return nil, err
				}
			}
		}
		for k, d := range q.Docs {
			if err := s.put(k, d); err != nil {
				return nil, err
			}
		}
		s.addLog([]logLine{{T: time.Now().Format(time.RFC3339), By: clip(q.By, 40), Role: role, Event: "Restored backup " + clip(q.Name, 80)}})
		return map[string]any{"rev": s.meta.Rev}, nil
	}))
	return m
}

func openBrowser(url string) {
	switch runtime.GOOS {
	case "windows":
		exec.Command("rundll32", "url.dll,FileProtocolHandler", url).Start()
	case "darwin":
		exec.Command("open", url).Start()
	default:
		exec.Command("xdg-open", url).Start()
	}
}
func lanAddrs() (out []string) {
	as, _ := net.InterfaceAddrs()
	for _, a := range as {
		if n, ok := a.(*net.IPNet); ok && n.IP.To4() != nil && n.IP.IsPrivate() {
			out = append(out, n.IP.String())
		}
	}
	return
}
func fatal(a ...any) {
	fmt.Println(a...)
	if runtime.GOOS == "windows" {
		fmt.Println("\nPress Enter to close.")
		fmt.Scanln()
	}
	os.Exit(1)
}

func main() {
	exe, _ := os.Executable()
	dir := flag.String("data", filepath.Join(filepath.Dir(exe), "SparrowData"), "data folder")
	port := flag.String("port", "8787", "port")
	local := flag.Bool("local", false, "this PC only, no other devices")
	quiet := flag.Bool("no-browser", false, "do not open the browser")
	setpw := flag.String("set-password", "", "reset the manager password and exit")
	flag.Parse()
	url := "http://localhost:" + *port

	if *setpw != "" {
		initialPassword = *setpw
	}
	host := ""
	if *local {
		host = "127.0.0.1"
	}
	ln, err := net.Listen("tcp", net.JoinHostPort(host, *port))
	if err != nil {
		c := http.Client{Timeout: 2 * time.Second}
		if res, e := c.Get(url + "/api/ping"); e == nil {
			b, _ := io.ReadAll(io.LimitReader(res.Body, 64))
			if string(b) == "sparrow-production" { // already running
				openBrowser(url)
				return
			}
		}
		fatal("Port", *port, "is in use:", err)
	}
	s, err := open(*dir)
	if err != nil {
		fatal("Cannot open the data folder:", err)
	}
	if *setpw != "" {
		s.meta.Manager = newSecret(*setpw)
		if err := s.saveMeta(); err != nil {
			fatal(err)
		}
		fmt.Println("Manager password changed.")
		return
	}
	go func() {
		for {
			s.dailyBackup()
			time.Sleep(time.Hour)
		}
	}()
	fmt.Println("\n  SPARROW PRODUCTION is running.  Keep this window open; close it to stop the app.")
	fmt.Println("\n  This PC:        ", url)
	if !*local {
		for _, a := range lanAddrs() {
			fmt.Println("  Phone / other PC:", "http://"+a+":"+*port)
		}
	}
	fmt.Println("  Data folder:    ", *dir)
	if !*quiet {
		openBrowser(url)
	}
	srv := &http.Server{Handler: s.routes(), ReadHeaderTimeout: 10 * time.Second}
	fatal(srv.Serve(ln))
}
