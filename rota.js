// Durak sıralama (gezgin satıcı problemi). Arayüzden bağımsızdır, Node ile test edilir.
// cost[i][j]: i'den j'ye maliyet (metre veya saniye). Gidiş ve dönüş farklı olabilir (bölünmüş yol, tek yön).
// 0. düğüm başlangıçtır. end verilirse rota o düğümde biter, verilmezse son durakta biter.
(function (root) {
  'use strict';

  const EXACT_LIMIT = 12; // bu sayıya kadar kesin en iyi sıra hesaplanır

  function pathCost(cost, path) {
    let sum = 0;
    for (let i = 1; i < path.length; i++) sum += cost[path[i - 1]][path[i]];
    return sum;
  }

  // Held-Karp: bütün sıralamaların en iyisini kesin bulur.
  function exact(cost, stops, end) {
    const n = stops.length;
    const size = 1 << n;
    const best = new Float64Array(size * n).fill(Infinity);
    const prev = new Int8Array(size * n).fill(-1);
    for (let i = 0; i < n; i++) best[(1 << i) * n + i] = cost[0][stops[i]];
    for (let mask = 1; mask < size; mask++) {
      for (let last = 0; last < n; last++) {
        const cur = best[mask * n + last];
        if (cur === Infinity) continue;
        for (let next = 0; next < n; next++) {
          if (mask & (1 << next)) continue;
          const to = (mask | (1 << next)) * n + next;
          const c = cur + cost[stops[last]][stops[next]];
          if (c < best[to]) { best[to] = c; prev[to] = last; }
        }
      }
    }
    let last = 0, bestTotal = Infinity;
    for (let i = 0; i < n; i++) {
      const c = best[(size - 1) * n + i] + (end == null ? 0 : cost[stops[i]][end]);
      if (c < bestTotal) { bestTotal = c; last = i; }
    }
    const order = [];
    let mask = size - 1;
    while (last !== -1) {
      order.push(stops[last]);
      const p = prev[mask * n + last];
      mask ^= 1 << last;
      last = p;
    }
    return order.reverse();
  }

  function nearestNeighbour(cost, stops, first) {
    const left = new Set(stops);
    const order = [first];
    left.delete(first);
    while (left.size) {
      const from = order[order.length - 1];
      let pick = -1, min = Infinity;
      for (const s of left) if (cost[from][s] < min || pick < 0) { min = cost[from][s]; pick = s; }
      order.push(pick);
      left.delete(pick);
    }
    return order;
  }

  // path = [0, ...duraklar, (bitiş)]. Uçlar sabit kalır, iyileşme bitene kadar 2-opt ve or-opt uygular.
  function improve(cost, path, fixedEnd) {
    const EPS = 1e-7;
    const lastMovable = path.length - (fixedEnd ? 2 : 1);
    const edge = (a, b) => (b === undefined ? 0 : cost[a][b]);
    let improved = true;
    while (improved) {
      improved = false;
      // 2-opt: bir parçayı ters çevir. Dönüş yönü farklı maliyetli olduğu için parça içi de hesaba katılır.
      for (let i = 1; i < lastMovable; i++) {
        let forward = 0, backward = 0;
        for (let j = i + 1; j <= lastMovable; j++) {
          forward += cost[path[j - 1]][path[j]];
          backward += cost[path[j]][path[j - 1]];
          const before = cost[path[i - 1]][path[i]] + forward + edge(path[j], path[j + 1]);
          const after = cost[path[i - 1]][path[j]] + backward + edge(path[i], path[j + 1]);
          if (after < before - EPS) {
            for (let a = i, b = j; a < b; a++, b--) { const t = path[a]; path[a] = path[b]; path[b] = t; }
            improved = true;
            forward = 0; backward = 0;
            j = i; // parça değişti, toplamları baştan kur
          }
        }
      }
      // or-opt: 1-3 duraklık parçayı başka yere taşı.
      for (let len = 1; len <= 3; len++) {
        for (let i = 1; i + len - 1 <= lastMovable; i++) {
          const j = i + len - 1;
          const removed = cost[path[i - 1]][path[i]] + edge(path[j], path[j + 1]) -
            (path[j + 1] === undefined ? 0 : cost[path[i - 1]][path[j + 1]]);
          let gain = EPS, target = -1;
          for (let k = 0; k <= lastMovable; k++) {
            if (k >= i - 1 && k <= j) continue;
            const next = path[k + 1];
            const added = cost[path[k]][path[i]] + edge(path[j], next) - edge(path[k], next);
            if (removed - added > gain) { gain = removed - added; target = k; }
          }
          if (target >= 0) {
            const seg = path.splice(i, len);
            path.splice(target < i ? target + 1 : target + 1 - len, 0, ...seg);
            improved = true;
          }
        }
      }
    }
    return path;
  }

  function seededRandom(seed) {
    return function () {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Çok sayıda durak için: en yakın komşu + yerel iyileştirme + rastgele sarsma.
  function heuristic(cost, stops, end, opts) {
    const o = Object.assign({ rounds: 600, ms: 900 }, opts);
    const fixedEnd = end != null;
    const wrap = (order) => (fixedEnd ? [0, ...order, end] : [0, ...order]);
    const byStart = stops.slice().sort((a, b) => cost[0][a] - cost[0][b]);
    const seeds = byStart.length > 8 ? byStart.slice(0, 5).concat(byStart.slice(-3)) : byStart;
    let best = null, bestCost = Infinity;
    for (const s of seeds) {
      const p = improve(cost, wrap(nearestNeighbour(cost, stops, s)), fixedEnd);
      const c = pathCost(cost, p);
      if (c < bestCost) { best = p; bestCost = c; }
    }
    const rnd = seededRandom(stops.length);
    const n = stops.length;
    const until = Date.now() + o.ms;
    let cur = best, curCost = bestCost;
    for (let r = 0; n >= 4 && r < o.rounds && Date.now() < until; r++) {
      // double-bridge: üç yerden kesip ortadaki iki parçanın yerini değiştir
      const cuts = new Set();
      while (cuts.size < 3) cuts.add(1 + Math.floor(rnd() * n));
      const [a, b, c] = [...cuts].sort((x, y) => x - y);
      const p = improve(cost, [...cur.slice(0, a), ...cur.slice(b, c), ...cur.slice(a, b), ...cur.slice(c)], fixedEnd);
      const pc = pathCost(cost, p);
      if (pc <= curCost * 1.002) { cur = p; curCost = pc; }
      if (pc < bestCost - 1e-7) { best = p; bestCost = pc; }
    }
    return best.slice(1, fixedEnd ? -1 : undefined);
  }

  // Durak düğümlerinin uğranma sırasını döndürür (başlangıç ve bitiş hariç).
  function solve(cost, end) {
    const stops = [];
    for (let i = 1; i < cost.length; i++) if (i !== end) stops.push(i);
    if (stops.length < 2) return stops;
    return stops.length <= EXACT_LIMIT ? exact(cost, stops, end) : heuristic(cost, stops, end);
  }

  /* ---------- Açılış ve kapanış saati olan duraklar ---------- */
  const TIMED_EXACT_LIMIT = 9;

  // cost: en aza indirilecek maliyet, secs: yol süreleri. windows[i] = {open, close}: çıkıştan itibaren saniye, yoksa null.
  // o.service: her durakta geçen saniye. o.wait: bir saniye beklemenin maliyet karşılığı.
  // Önce geç kalınan durak sayısı, sonra gecikme, sonra yol ve bekleme azaltılır.
  function timedCost(cost, secs, end, windows, o, order, limit = Infinity) {
    let t = 0, c = 0, prev = 0;
    for (const n of order) {
      c += cost[prev][n];
      t += secs[prev][n];
      const w = windows[n];
      if (w) {
        if (t < w.open) { c += (w.open - t) * o.wait; t = w.open; }
        if (t > w.close) c += o.wait * (360000 + 50 * (t - w.close));
      }
      t += o.service;
      prev = n;
      if (c >= limit) return Infinity;
    }
    return end == null ? c : c + cost[prev][end];
  }

  function timedExact(cost, secs, end, windows, o, stops) {
    let best = null, bestCost = Infinity;
    const path = [];
    const left = new Set(stops);
    (function go() {
      if (!left.size) {
        const c = timedCost(cost, secs, end, windows, o, path);
        if (c < bestCost) { bestCost = c; best = path.slice(); }
        return;
      }
      if (timedCost(cost, secs, null, windows, o, path) >= bestCost) return;
      for (const s of [...left]) {
        left.delete(s); path.push(s);
        go();
        path.pop(); left.add(s);
      }
    })();
    return best;
  }

  function timedHeuristic(cost, secs, end, windows, o, stops) {
    const until = Date.now() + (o.ms || 1500);
    const n = stops.length;
    const value = (order, limit) => timedCost(cost, secs, end, windows, o, order, limit);
    function descend(order) {
      let cur = order, curCost = value(cur), improved = true;
      const attempt = (cand) => {
        const c = value(cand, curCost);
        if (c < curCost - 1e-6) { cur = cand; curCost = c; improved = true; }
      };
      while (improved && Date.now() < until) {
        improved = false;
        for (let len = 1; len <= Math.min(3, n - 1); len++) for (let i = 0; i + len <= n; i++) for (let k = 0; k <= n - len; k++) {
          if (k === i) continue;
          const seg = cur.slice(i, i + len);
          const rest = cur.slice(0, i).concat(cur.slice(i + len));
          attempt(rest.slice(0, k).concat(seg, rest.slice(k)));
        }
        for (let i = 0; i < n - 1; i++) for (let j = i + 1; j < n; j++) {
          attempt(cur.slice(0, i).concat(cur.slice(i, j + 1).reverse(), cur.slice(j + 1)));
        }
      }
      return [cur, curCost];
    }
    const free = solve(cost, end);
    const by = (key, none) => free.slice().sort((a, b) => ((windows[a] || {})[key] ?? none) - ((windows[b] || {})[key] ?? none));
    let best = free, bestCost = value(free);
    for (const seed of [free, free.slice().reverse(), by('close', 1e9), by('open', 0)]) {
      const [p, c] = descend(seed);
      if (c < bestCost) { best = p; bestCost = c; }
    }
    const rnd = seededRandom(n);
    for (let round = 0; round < 400 && Date.now() < until; round++) {
      const [a, b, c] = [rnd(), rnd(), rnd()].map((x) => Math.floor(x * (n + 1))).sort((x, y) => x - y);
      const [p, pc] = descend([...best.slice(0, a), ...best.slice(b, c), ...best.slice(a, b), ...best.slice(c)]);
      if (pc < bestCost - 1e-6) { best = p; bestCost = pc; }
    }
    return best;
  }

  function solveTimed(cost, secs, end, windows, o) {
    const stops = [];
    for (let i = 1; i < cost.length; i++) if (i !== end) stops.push(i);
    if (stops.length < 2) return stops;
    return (stops.length <= TIMED_EXACT_LIMIT ? timedExact : timedHeuristic)(cost, secs, end, windows, o, stops);
  }

  const api = { solve, exact, heuristic, pathCost, solveTimed, timedExact, timedHeuristic, timedCost };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Rota = api;
})(typeof self !== 'undefined' ? self : this);
