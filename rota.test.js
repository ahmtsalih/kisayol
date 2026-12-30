// Çalıştır: node --test
const test = require('node:test');
const assert = require('node:assert');
const { solve, exact, heuristic, pathCost, solveTimed, timedExact, timedHeuristic, timedCost } = require('./rota.js');

function matrix(n, seed) {
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const p = Array.from({ length: n }, () => [rnd() * 200, rnd() * 15]); // sahil şeridi gibi uzun ve dar
  return p.map((a) => p.map((b) => (a === b ? 0 : Math.hypot(a[0] - b[0], a[1] - b[1]) * (1 + rnd() * 0.3))));
}
function* perms(a) {
  if (a.length < 2) { yield a; return; }
  for (let i = 0; i < a.length; i++) for (const r of perms([...a.slice(0, i), ...a.slice(i + 1)])) yield [a[i], ...r];
}
const full = (o, end) => (end == null ? [0, ...o] : [0, ...o, end]);
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} != ${b}`);

test('kesin çözüm bütün sıralamaların en iyisiyle aynı', () => {
  for (let seed = 1; seed <= 12; seed++) for (const end of [undefined, 7]) {
    const m = matrix(8, seed);
    const stops = [1, 2, 3, 4, 5, 6, 7].filter((i) => i !== end);
    let best = Infinity;
    for (const p of perms(stops)) best = Math.min(best, pathCost(m, full(p, end)));
    close(pathCost(m, full(solve(m, end), end)), best);
  }
});

test('sezgisel çözüm 12 durakta en iyiye en fazla %1 uzak', () => {
  for (let seed = 1; seed <= 15; seed++) for (const end of [undefined, 13]) {
    const m = matrix(end ? 14 : 13, seed);
    const stops = Array.from({ length: 12 }, (_, i) => i + 1);
    const opt = pathCost(m, full(exact(m, stops, end), end));
    const got = pathCost(m, full(heuristic(m, stops, end), end));
    assert.ok(got <= opt * 1.01 + 1e-9, `seed ${seed} end ${end}: ${got} / ${opt}`);
  }
});

test('98 durakta her durak bir kez, 3 saniyenin altında', () => {
  for (const end of [undefined, 99]) {
    const m = matrix(end ? 100 : 99, 5);
    const t = Date.now();
    const o = solve(m, end);
    assert.ok(Date.now() - t < 3000);
    assert.deepStrictEqual([...o].sort((a, b) => a - b), Array.from({ length: 98 }, (_, i) => i + 1));
  }
});

test('0 ve 1 durak', () => {
  assert.deepStrictEqual(solve([[0]]), []);
  assert.deepStrictEqual(solve([[0, 5], [5, 0]]), [1]);
  assert.deepStrictEqual(solve([[0, 5, 0], [5, 0, 5], [0, 5, 0]], 2), [1]);
});

/* Açılış ve kapanış saatleri */
const HOUR = 3600;
const opt = { service: 600, wait: 14 };
const line = (...km) => km.map((a) => km.map((b) => Math.abs(a - b) * 1000)); // düz yol üstünde noktalar
const drive = (m) => m.map((row) => row.map((v) => v / 14));
function randomWindows(n, seed) {
  let s = seed;
  const rnd = () => ((s = (s * 48271) % 2147483647) / 2147483647);
  return Array.from({ length: n }, (_, i) => (i && rnd() < 0.4 ? { open: rnd() * 2 * HOUR, close: (3 + rnd() * 5) * HOUR } : null));
}

test('geç açılan dükkân sona kalır, erken kapanan öne geçer', () => {
  const m = line(0, 10, 20, 30);
  assert.deepStrictEqual(solve(m), [1, 2, 3]);
  assert.deepStrictEqual(solveTimed(m, drive(m), undefined, [null, { open: 3 * HOUR, close: Infinity }, null, null], opt), [2, 3, 1]);
  assert.deepStrictEqual(solveTimed(m, drive(m), undefined, [null, null, null, { open: -Infinity, close: 2400 }], opt), [3, 2, 1]);
});

test('saat kısıtı yoksa saatli çözüm en kısa yolla aynı', () => {
  for (const seed of [3, 4, 5]) for (const end of [undefined, 7]) {
    const m = matrix(8, seed);
    close(pathCost(m, full(solveTimed(m, m, end, Array(8).fill(null), opt), end)), pathCost(m, full(solve(m, end), end)));
  }
});

test('saatli sezgisel çözüm 9 durakta kesin çözüme en fazla %1 uzak', () => {
  for (let seed = 1; seed <= 6; seed++) {
    const m = matrix(10, seed).map((row) => row.map((v) => v * 1000));
    const s = drive(m), w = randomWindows(10, seed), stops = [1, 2, 3, 4, 5, 6, 7, 8, 9];
    const best = timedCost(m, s, undefined, w, opt, timedExact(m, s, undefined, w, opt, stops));
    const got = timedCost(m, s, undefined, w, opt, timedHeuristic(m, s, undefined, w, { ...opt, ms: 400 }, stops));
    assert.ok(got <= best * 1.01 + 1e-6, `seed ${seed}: ${got} / ${best}`);
  }
});

test('98 saatli durakta her durak bir kez, 4 saniyenin altında', () => {
  const m = matrix(99, 5).map((row) => row.map((v) => v * 1000));
  const t = Date.now();
  const o = solveTimed(m, drive(m), undefined, randomWindows(99, 7), opt);
  assert.ok(Date.now() - t < 4000);
  assert.deepStrictEqual([...o].sort((a, b) => a - b), Array.from({ length: 98 }, (_, i) => i + 1));
});
