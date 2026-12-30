const test = require('node:test');
const assert = require('node:assert');
const G = require('./gun.js');
const at = (h, m = 0, d = 30) => new Date(2026, 11, d, h, m).getTime();

test('para yazımları', () => {
  for (const [t, n] of [['1.250,50', 1250.5], ['1250.5', 1250.5], ['1.250', 1250], ['1.250 ₺', 1250], ['850 TL', 850], ['8,5', 8.5], ['', 0], [undefined, 0], ['abc', null], ['-5', null]]) {
    assert.strictEqual(G.parseNumber(t), n, String(t));
  }
  assert.strictEqual(G.money(12400), '12.400 ₺');
  assert.strictEqual(G.money(1250.5), '1.250,50 ₺');
});
test('çıkış saati', () => {
  assert.strictEqual(G.departure(at(6), '07:30'), at(7, 30));
  assert.strictEqual(G.departure(at(9), '07:30'), at(9)); // geç kalındı, şimdi çıkılıyor
  assert.strictEqual(G.departure(at(21), '07:30'), at(7, 30, 31)); // akşamdan yarın planlanıyor
  assert.strictEqual(G.departure(at(9), ''), at(9));
});
test('varış saatleri: bekleme, durak süresi ve gecikme', () => {
  const legs = [{ s: 3600 }, { s: 1800 }, { s: 1800 }];
  const out = G.schedule(at(8), at(8), legs, [{ open: '10:00' }, { close: '10:30' }], 10);
  assert.deepStrictEqual(out.map((x) => G.clock(x.at)), ['09:00', '10:40', '11:20']);
  assert.deepStrictEqual(out.map((x) => [x.early, x.late]), [[true, false], [false, true], [false, false]]);
  assert.strictEqual(G.schedule(at(8), at(9, 30), legs, [], 10)[0].at, at(9, 30)); // geçmişe varış yazılmaz
});
test('ürün toplamı', () => {
  assert.deepStrictEqual(G.orderTotals(['3 kutu vanilya, 2 kutu çikolata', '1 kutu Vanilya\n1,5 kg limon', 'külah', '', undefined]),
    ['4 kutu vanilya', '2 kutu çikolata', '1,5 kg limon', 'külah']);
});
test('yakıt', () => {
  assert.strictEqual(G.fuelCost(500000, 8, 50), 2000);
  assert.strictEqual(G.fuelCost(500000, 0, 50), null);
});
