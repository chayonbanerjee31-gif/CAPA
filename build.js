// Joins web/ into one HTML file, then (with Go installed) builds the desktop programs.
// Usage: INITIAL_PASSWORD=... node build.js [--html-only]
const fs = require('fs'), path = require('path'), crypto = require('crypto'), { execFileSync } = require('child_process');
const rd = f => fs.readFileSync(path.join(__dirname, 'web', f), 'utf8'), pw = process.env.INITIAL_PASSWORD;
if (!pw || pw.length < 6) { console.error('Set INITIAL_PASSWORD (6+ characters): the first manager password.'); process.exit(1); }
const safe = s => s.replace(/<\/script/gi, '<\\/script');
// fflate is UMD; give it a global whatever the surroundings
const js = ['vendor/fflate.js', 'engine.js', 'xlsx.js', 'api.js', 'app.js'].map(f => `<script>/* ${f} */\n${safe(rd(f))}\n</script>`).join('\n');
const html = (offline, seed) => rd('index.html').replace('/*STYLE*/', () => rd('style.css')).replace('<!--SCRIPTS-->', () =>
  (offline ? `<script>window.OFFLINE=true;window.SEED=${seed ? safe(seed) : 'null'};</script>\n` : '') + js.replace('__PWHASH__', offline ? crypto.pbkdf2Sync(pw, 'sparrow-offline', 210000, 32, 'sha256').toString('hex') : ''));
fs.mkdirSync('dist', { recursive: true });
fs.writeFileSync('dist/app.html', html(false));
const seed = process.env.SEED_BACKUP && JSON.stringify(JSON.parse(fs.readFileSync(process.env.SEED_BACKUP, 'utf8')).docs);
fs.writeFileSync('dist/Sparrow-Offline.html', html(true, seed));
if (!process.argv.includes('--html-only')) for (const [os, arch, out] of [['windows', 'amd64', 'SparrowProduction.exe'], [process.platform === 'darwin' ? 'darwin' : 'linux', process.arch === 'arm64' ? 'arm64' : 'amd64', 'sparrow-production']]) {
  execFileSync('go', ['build', '-trimpath', '-ldflags', `-s -w -X main.initialPassword=${pw}`, '-o', 'dist/' + out, '.'], { cwd: __dirname, stdio: 'inherit', env: { ...process.env, GOOS: os, GOARCH: arch, CGO_ENABLED: '0' } });
}
