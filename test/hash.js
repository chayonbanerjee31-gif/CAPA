// The plain JS password hash must equal the standard one. Run: node test/hash.js
const assert = require('assert'), crypto = require('crypto'), fs = require('fs'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '../web/api.js'), 'utf8');
const Api = new Function('window', 'location', 'sessionStorage', src + ';return Api')({ OFFLINE: true }, { protocol: 'file:' }, { getItem: () => '' });
for (const pw of ['abcdef', 'Test1234', 'পাসওয়ার্ড১২৩', 'x'.repeat(64), 'y'.repeat(90)]) assert.equal(Api.slowHash(pw, 'sparrow-offline'), crypto.pbkdf2Sync(pw, 'sparrow-offline', 210000, 32, 'sha256').toString('hex'));
console.log('ok');
