// Uygulama dosyası değişip sw.js içindeki SURUM değişmezse telefonlar eski sürümde kalır. Bu test onu yakalar.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

test('sw.js sürümü dosyalarla uyumlu', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, f));
  const sum = crypto.createHash('sha256');
  for (const f of ['index.html', 'style.css', 'rota.js', 'gun.js', 'hesap.js', 'app.js', 'manifest.webmanifest', 'icon-192.png']) sum.update(read(f));
  const want = sum.digest('hex').slice(0, 12);
  const have = read('sw.js').toString().match(/SURUM = '(\w+)'/)[1];
  assert.strictEqual(have, want, `sw.js içinde SURUM = '${want}' olmalı`);
});
