// Gün hesapları: para, saat, varış tahmini, ürün toplamı, yakıt. Arayüzden bağımsızdır, Node ile test edilir.
(function (root) {
  'use strict';

  // "1.250,50", "1250.5", "1.250 ₺" gibi yazımları sayıya çevirir. Boşsa 0, anlaşılmazsa null.
  function parseNumber(text) {
    let t = String(text ?? '').replace(/[\s₺]|tl/gi, '');
    if (!t) return 0;
    if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.');
    else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '');
    return /^\d+(\.\d+)?$/.test(t) ? +t : null;
  }
  const money = (n) => `${n.toLocaleString('tr-TR', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })} ₺`;

  const isClock = (t) => typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
  const clock = (ms) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  function atClock(day, text) { // o günün verilen saati
    const d = new Date(day);
    const [hour, min] = text.split(':');
    d.setHours(+hour, +min, 0, 0);
    return d.getTime();
  }
  // Ayarlanan çıkış saati yakında geçtiyse şimdi çıkılıyor demektir; 6 saatten çok geçtiyse yarın içindir.
  function departure(now, text) {
    if (!isClock(text)) return now;
    const t = atClock(now, text);
    if (t >= now) return t;
    if (now - t <= 6 * 3600e3) return now;
    const next = new Date(t);
    next.setDate(next.getDate() + 1);
    return next.getTime();
  }

  // Sıradaki duraklara varış saatleri. from: son hareket anı, now: ilk varış bundan önce olamaz.
  function schedule(from, now, legs, stops, serviceMin) {
    let t = from;
    return legs.map((leg, i) => {
      t += leg.s * 1000;
      if (i === 0) t = Math.max(t, now);
      const s = stops[i] || {};
      const at = t;
      const open = isClock(s.open) ? atClock(from, s.open) : -Infinity;
      const close = isClock(s.close) ? atClock(from, s.close) : Infinity;
      t = Math.max(t, open) + serviceMin * 60000;
      return { at, early: at < open, late: at > close };
    });
  }

  // "3 kutu vanilya, 2 kutu çikolata" metinlerini toplar. Sayıyla başlamayan parçalar olduğu gibi kalır.
  function orderTotals(texts) {
    const sums = new Map();
    for (const text of texts) {
      for (const raw of String(text || '').replace(/(\d),(\d)/g, '$1.$2').split(/[,;\n]/)) {
        const part = raw.trim().replace(/\s+/g, ' ');
        if (!part) continue;
        const m = part.match(/^(\d+(?:\.\d+)?)\s*(.+)$/);
        const label = m ? m[2] : part;
        const key = label.toLocaleLowerCase('tr');
        const old = sums.get(key) || { label, n: 0 };
        old.n += m ? +m[1] : 0;
        sums.set(key, old);
      }
    }
    return [...sums.values()].map((x) => (x.n ? `${(+x.n.toFixed(2)).toLocaleString('tr-TR')} ${x.label}` : x.label));
  }

  // Yakıt tutarı; tüketim veya fiyat girilmediyse null
  const fuelCost = (m, litres, price) => (litres > 0 && price > 0 ? (m / 100000) * litres * price : null);

  const api = { parseNumber, money, isClock, clock, atClock, departure, schedule, orderTotals, fuelCost };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Gun = api;
})(typeof self !== 'undefined' ? self : this);
