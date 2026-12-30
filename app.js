'use strict';

/* ---------- Ayarlar ---------- */
const ROUTERS = ['https://routing.openstreetmap.de/routed-car', 'https://router.project-osrm.org'];
const REGION = { west: 37.0, south: 40.2, east: 42.0, north: 41.7 }; // Ordu'dan Artvin'e
const MAX_STOPS = 98; // yol servisi en fazla 100 nokta alıyor (başlangıç ve depo dahil)
const STORE = 'kisayol-v1';

/* ---------- Yardımcılar ---------- */
const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el) el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...kids.flat().filter((x) => x != null && x !== false));
  return el;
}
const fmtKm = (m) => (m < 950 ? `${Math.round(m / 50) * 50} m` : `${(m / 1000).toLocaleString('tr-TR', { maximumFractionDigits: m < 20000 ? 1 : 0 })} km`);
function fmtMin(s) {
  const t = Math.max(1, Math.round(s / 60));
  return t < 60 ? `${t} dk` : `${Math.floor(t / 60)} sa${t % 60 ? ` ${t % 60} dk` : ''}`;
}
function meters(a, b) {
  const r = Math.PI / 180;
  const x = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 +
    Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lng - a.lng) * r) / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(x));
}
const validPoint = (lat, lng) => Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;

class UserError extends Error {}

const ICONS = {
  list: '<path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/>',
  map: '<path d="m9 4-6 2v14l6-2 6 2 6-2V4l-6 2-6-2ZM9 4v14M15 6v14"/>',
  sum: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2V3ZM9 8h6M9 12h6"/>',
  gear: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  phone: '<path d="M5 4h4l1.6 4.4-2.2 1.6a12 12 0 0 0 5.6 5.6l1.6-2.2L20 15v4a1.6 1.6 0 0 1-1.8 1.6A16 16 0 0 1 3.4 5.8 1.6 1.6 0 0 1 5 4Z"/>',
  nav: '<path d="M20 4 4 11l7 2 2 7 7-16Z"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  pin: '<path d="M12 21s7-6.5 7-11.5a7 7 0 0 0-14 0C5 14.5 12 21 12 21Z"/><circle cx="12" cy="9.5" r="2.5"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16v4Z"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6.5 7l1 13h9l1-13"/>',
  minus: '<circle cx="12" cy="12" r="8.5"/><path d="M8 12h8"/>',
  plus: '<circle cx="12" cy="12" r="8.5"/><path d="M8 12h8M12 8v8"/>',
  target: '<circle cx="12" cy="12" r="6"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>',
  chev: '<path d="m9 6 6 6-6 6"/>',
  house: '<path d="M4 20v-9l8-7 8 7v9h-5v-6H9v6Z"/>',
};
const svg = (name, size = 20) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
function icon(name, size) { const t = document.createElement('template'); t.innerHTML = svg(name, size); return t.content.firstChild; }
// Düğme: yazı, basınca ne olacağı, sınıf, simge
const button = (label, run, cls = '', ic) => h('button', { type: 'button', className: cls, onclick: run }, ic && icon(ic), label);

/* ---------- Kayıtlı durum ---------- */
// stops: {id, name, lat, lng, on, phone, order, open, close, late, doneAt, closed, paid, legM}
//   on = bugün uğranacak, late = önceki günden kaldı, doneAt = uğrama zamanı (0 = uğranmadı),
//   closed = kapalıydı, paid = alınan para, legM = o durağa gelirken yapılan yol
// route: {order:[id], legs:[{m,s}], line, start, depo, arrived, depart, rev:{m,s}}  rev = ters yönün toplamı
// plans: {id, name, ids:[durak id]}  kayıtlı listeler
const state = { stops: [], depo: null, start: 'gps', end: 'son', goal: 'km', route: null, plans: [], leave: '', service: 10, fuelL: '', fuelP: '', backM: 0 };
try { Object.assign(state, JSON.parse(localStorage.getItem(STORE) || '{}')); } catch (e) { /* bozuk kayıt: boş başla */ }

function save() {
  try { localStorage.setItem(STORE, JSON.stringify(state)); }
  catch (e) { toast('Telefon kaydetmeye izin vermiyor. Gizli sekmedeysen normal sekmede aç.'); }
}
let edits = 0; // hesap sürerken liste değişti mi diye bakmak için
function commit() { edits++; save(); render(); }
const byId = (id) => state.stops.find((s) => s.id === id);
const todo = () => state.stops.filter((s) => s.on && !s.doneAt);

/* ---------- Harita ---------- */
const map = L.map('map', { zoomControl: false, attributionControl: false, fadeAnimation: false })
  .fitBounds([[40.85, 38.3], [41.1, 40.6]]);
L.control.attribution({ position: 'bottomleft', prefix: false }).addTo(map);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>, ' +
    'rota <a href="https://project-osrm.org" target="_blank" rel="noopener">OSRM</a>, ' +
    '<a href="https://www.openstreetmap.org/fixthemap" target="_blank" rel="noopener">hata bildir</a>',
}).addTo(map);
const lineLayer = L.layerGroup().addTo(map);
const stopLayer = L.layerGroup().addTo(map);

const dotIcon = (kind, label) => L.divIcon({ className: `dot ${kind}`, html: `<span>${label}</span>`, iconSize: [32, 32] });
$('pin').innerHTML = '<svg viewBox="0 0 36 48" width="32" height="43"><path d="M18 47C18 47 34 29 34 17A16 16 0 0 0 2 17C2 29 18 47 18 47Z" fill="#1b62d1" stroke="#fff" stroke-width="2"/><circle cx="18" cy="17" r="5.5" fill="#fff"/></svg>';
$('locate').append(icon('target', 22));

const wide = matchMedia('(min-width: 700px)');
const cardHeight = () => (wide.matches ? 0 : $('card').offsetHeight);
new ResizeObserver(() => $('mapwrap').style.setProperty('--card-h', `${cardHeight()}px`)).observe($('card'));
new ResizeObserver(() => map.invalidateSize()).observe($('map'));

function centerOn(p, zoom = map.getZoom()) { // kartın kapatmadığı alanın ortasına
  const px = map.project([p.lat, p.lng], zoom).add([0, cardHeight() / 2]);
  map.setView(map.unproject(px, zoom), zoom);
}
function fit(points) {
  if (!points.length) return;
  if (points.length === 1) return centerOn(points[0], 15);
  map.fitBounds(L.latLngBounds(points.map((p) => [p.lat, p.lng])), {
    paddingTopLeft: [28, 40], paddingBottomRight: [28, (cardHeight() || 150) + 24], maxZoom: 16,
  });
}

function decodeLine(str) { // Google/OSRM kodlanmış çizgi biçimi, 5 basamak
  const out = [];
  let i = 0, lat = 0, lng = 0;
  const read = () => {
    let shift = 0, val = 0, b;
    do { b = str.charCodeAt(i++) - 63; val |= (b & 31) << shift; shift += 5; } while (b >= 32);
    return val & 1 ? ~(val >> 1) : val >> 1;
  };
  while (i < str.length) { lat += read(); lng += read(); out.push({ lat: lat / 1e5, lng: lng / 1e5 }); }
  return out;
}

// Tamamlanan etapların bittiği yerden çizgiyi ikiye ayırır.
function splitLine(line, legs, doneLegs) {
  if (!doneLegs) return [[], line];
  const total = legs.reduce((t, l) => t + l.m, 0) || 1;
  const share = legs.slice(0, doneLegs).reduce((t, l) => t + l.m, 0) / total;
  const cum = [0];
  for (let i = 1; i < line.length; i++) cum.push(cum[i - 1] + meters(line[i - 1], line[i]));
  let cut = cum.findIndex((c) => c >= share * cum[cum.length - 1] - 1);
  if (cut < 0) cut = line.length - 1;
  return [line.slice(0, cut + 1), line.slice(cut)];
}

/* ---------- Konum (GPS) ---------- */
let me = null, meMark = null, watching = null, follow = false;

function onPosition(pos) {
  me = { lat: pos.coords.latitude, lng: pos.coords.longitude, at: Date.now() };
  if (!meMark) meMark = L.circleMarker([me.lat, me.lng], { radius: 8, color: '#fff', weight: 3, fillColor: '#0b8a5a', fillOpacity: 1, interactive: false }).addTo(map);
  meMark.setLatLng([me.lat, me.lng]);
  if (follow && !picking) centerOn(me);
}
function watch() {
  if (watching != null || !navigator.geolocation) return;
  watching = navigator.geolocation.watchPosition(onPosition, (e) => {
    if (e.code === 1) { navigator.geolocation.clearWatch(watching); watching = null; }
  }, { enableHighAccuracy: true, maximumAge: 5000 });
}
function locate() {
  if (me && Date.now() - me.at < 20000) return Promise.resolve(me);
  if (!navigator.geolocation || !window.isSecureContext) {
    return Promise.reject(new UserError('Bu adreste konum alınamıyor. Site https ile açılmalı.'));
  }
  return new Promise((ok, no) => navigator.geolocation.getCurrentPosition(
    (pos) => { onPosition(pos); watch(); ok(me); },
    (e) => no(new UserError(e.code === 1
      ? 'Konum izni kapalı. Tarayıcı ayarlarından izin ver ya da Ayarlar sekmesinde çıkış yeri olarak depoyu seç.'
      : 'Konum bulunamadı. Telefonun konumunu aç, açık alanda tekrar dene.')),
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 15000 },
  ));
}
function setFollow(on) { follow = on; $('locate').setAttribute('aria-pressed', on); }
map.on('dragstart', () => setFollow(false));
$('locate').onclick = guarded(async () => {
  const p = await locate();
  setFollow(true);
  centerOn(p, Math.max(map.getZoom(), 15));
});
if (navigator.permissions) navigator.permissions.query({ name: 'geolocation' }).then((p) => { if (p.state === 'granted') watch(); }, () => {});

/* ---------- Mesajlar ---------- */
let toastTimer;
function toast(text, action) {
  $('toast').replaceChildren(h('span', {}, text), ...(action ? [h('button', { type: 'button', onclick: () => { $('toast').hidden = true; action.run(); } }, action.label)] : []));
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, action ? 7000 : 5000);
}
function guarded(fn) {
  return async (...a) => {
    try { await fn(...a); } catch (e) {
      if (!(e instanceof UserError)) console.error(e);
      toast(e instanceof UserError ? e.message : 'Bir şey ters gitti. Tekrar dene.');
    }
  };
}

/* ---------- Yol servisi ---------- */
async function getJson(url, ms = 15000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try { return await (await fetch(url, { signal: ctl.signal })).json(); } finally { clearTimeout(t); }
}
const coords = (pts) => pts.map((p) => `${p.lng.toFixed(5)},${p.lat.toFixed(5)}`).join(';');

// Sıra hesabı ayrı iş parçacığında çalışır ki ekran donmasın
function solve(fn, ...args) {
  return new Promise((ok) => {
    const here = () => ok(Rota[fn](...args));
    let worker;
    try { worker = new Worker('hesap.js'); } catch (e) { return here(); }
    worker.onmessage = (e) => { worker.terminate(); ok(e.data); };
    worker.onerror = () => { worker.terminate(); here(); };
    worker.postMessage({ fn, args });
  });
}

const sum = (legs) => legs.reduce((a, l) => ({ m: a.m + l.m, s: a.s + l.s }), { m: 0, s: 0 });

// Uğrama sırası. Saat kısıtı olan durak varsa bekleme ve geç kalma da hesaba katılır.
function chooseOrder(dist, secs, end, stops, depart) {
  const cost = state.goal === 'km' ? dist : secs;
  if (!stops.some((s) => s.open || s.close)) return solve('solve', cost, end);
  const sec = (s, key, none) => (s && s[key] ? (Gun.atClock(depart, s[key]) - depart) / 1000 : none);
  const windows = cost.map((_, i) => {
    const s = i > 0 && i !== end && stops[i - 1];
    return s && (s.open || s.close) ? { open: sec(s, 'open', -Infinity), close: sec(s, 'close', Infinity) } : null;
  });
  // km'ye göre sıralarken bir saat beklemek yaklaşık 50 km yola eşit sayılır
  return solve('solveTimed', cost, secs, end, windows, { service: state.service * 60, wait: state.goal === 'km' ? 14 : 1 });
}
function reverseTotals(dist, secs, order, end) {
  if (order.length < 2) return null;
  const seq = [0, ...order.slice().reverse(), ...(end == null ? [] : [end])];
  return { m: Rota.pathCost(dist, seq), s: Rota.pathCost(secs, seq) };
}
async function fetchRoute(server, pts, ms) {
  const r = await getJson(`${server}/route/v1/driving/${coords(pts)}?overview=full&geometries=polyline`, ms);
  if (r.code !== 'Ok') throw new Error(`route ${r.code}`);
  return { legs: r.routes[0].legs.map((l) => ({ m: l.distance, s: l.duration })), line: r.routes[0].geometry };
}
// Yol servisi yoksa: kuş uçuşu mesafe, yol payı eklenmiş
const roughM = (a, b) => meters(a, b) * 1.35;
const roughRoute = (pts) => ({ line: null, legs: pts.slice(1).map((p, i) => ({ m: roughM(pts[i], p), s: roughM(pts[i], p) / 12 })) });

const failedAt = {}; // yanıt vermeyen sunucu bir dakika boyunca en sona alınır
const servers = () => ROUTERS.slice().sort((a, b) => (Date.now() - (failedAt[a] || 0) < 60000) - (Date.now() - (failedAt[b] || 0) < 60000));
async function firstServer(run) { // sunucuları sırayla dener, hiçbiri yanıt vermezse null
  for (const server of servers()) {
    try { return await run(server); } catch (e) {
      if (e instanceof UserError) throw e;
      failedAt[server] = Date.now();
      console.warn('Yol servisi yanıt vermedi:', server, e.message);
    }
  }
  return null;
}
// Ücretsiz sunucular saniyede bir istek istiyor. İkinci isteği öbür sunucuya yollayınca beklemek gerekmez.
async function secondRequest(server, pts) {
  const other = servers()[0] === server ? servers()[1] : servers()[0];
  if (Date.now() - (failedAt[other] || 0) > 60000) {
    try { return await fetchRoute(other, pts, 6000); } catch (e) { failedAt[other] = Date.now(); }
  }
  await sleep(1100);
  return fetchRoute(server, pts);
}
async function planOnline(server, pts, end, stops, depart) {
  const table = await getJson(`${server}/table/v1/driving/${coords(pts)}?annotations=duration,distance`);
  if (table.code !== 'Ok') throw new Error(`table ${table.code}`);
  table.distances.forEach((row, i) => row.forEach((v, j) => {
    if (v == null) throw new UserError(`"${pts[j || i].name}" için araç yolu bulunamadı. Konumunu yola yaklaştır.`);
  }));
  const order = await chooseOrder(table.distances, table.durations, end, stops, depart);
  const seq = [0, ...order, ...(end == null ? [] : [end])];
  return { order, rev: reverseTotals(table.distances, table.durations, order, end), ...await secondRequest(server, seq.map((i) => pts[i])) };
}
async function planOffline(pts, end, stops, depart) {
  const dist = pts.map((a) => pts.map((b) => roughM(a, b)));
  const secs = dist.map((row) => row.map((v) => v / 12));
  const order = await chooseOrder(dist, secs, end, stops, depart);
  const seq = [0, ...order, ...(end == null ? [] : [end])];
  return { order, rev: reverseTotals(dist, secs, order, end), ...roughRoute(seq.map((i) => pts[i])) };
}

const visited = () => state.stops.filter((s) => s.on && s.doneAt).sort((a, b) => b.doneAt - a.doneAt);

async function startPoint() {
  const delivered = visited();
  if (state.start === 'depo' && !delivered.length) return state.depo;
  try { return await locate(); } catch (e) {
    if (delivered.length) return delivered[0]; // dağıtım başlamış: son uğranan yerden devam
    throw e;
  }
}

let busy = false;
// Hesap sürerken ekranı kilitler, liste değiştiyse sonucu kullanmaz.
async function calculate(run) {
  if (busy) return;
  busy = true;
  const before = edits, cameFrom = tab;
  setTab('map');
  let route;
  try {
    route = await run();
    if (edits !== before) throw new UserError('Hesaplanırken liste değişti. Rotayı yeniden oluştur.');
    state.route = route;
    const rank = new Map(route.order.map((id, i) => [id, i]));
    state.stops.sort((a, b) => (rank.get(a.id) ?? 1e6) - (rank.get(b.id) ?? 1e6));
  } catch (e) {
    busy = false;
    setTab(cameFrom);
    throw e;
  }
  busy = false;
  setFollow(false);
  commit();
  if (!picking) fit(routePoints());
  const late = [...arrivals().values()].filter((x) => x.late).length;
  if (late) toast(`${late} durağa kapanış saatinden sonra varılıyor.`);
}
const drawRoute = guarded(async () => {
  const stops = todo();
  if (stops.length > MAX_STOPS) throw new UserError(`Bir rotada en fazla ${MAX_STOPS} durak olabilir. Bazılarının işaretini kaldır.`);
  await calculate(async () => {
    const from = await startPoint();
    const back = state.end === 'depo' ? state.depo : null;
    const pts = [from, ...stops, ...(back ? [back] : [])];
    const end = back ? pts.length - 1 : undefined;
    const depart = visited().length ? Date.now() : Gun.departure(Date.now(), state.leave);
    const plan = await firstServer((server) => planOnline(server, pts, end, stops, depart)) || await planOffline(pts, end, stops, depart);
    return {
      order: plan.order.map((i) => stops[i - 1].id), legs: plan.legs, line: plan.line, rev: plan.rev, depart,
      start: { lat: from.lat, lng: from.lng }, depo: !!back, arrived: false,
    };
  });
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
});
const reverseRoute = guarded(() => calculate(async () => {
  const r = state.route;
  const order = r.order.slice().reverse();
  const pts = [r.start, ...order.map(byId), ...(r.depo ? [state.depo] : [])];
  return { ...r, order, rev: sum(r.legs), ...(await firstServer((server) => fetchRoute(server, pts)) || roughRoute(pts)) };
}));
function askReverse() {
  const r = state.route;
  const diff = r.rev.m - sum(r.legs).m;
  const change = Math.abs(diff) < 500 ? 'Yol uzunluğu aynı kalır.' : `Yol ${fmtKm(Math.abs(diff))} ${diff > 0 ? 'uzar' : 'kısalır'}.`;
  ask('Rotayı tersten mi gideceksin?', `İlk durak ${byId(r.order[r.order.length - 1]).name} olur. ${change}`, 'Tersten git', reverseRoute);
}

function routePoints() {
  const r = state.route;
  return [r.start, ...r.order.map(byId), ...(r.depo ? [state.depo] : [])];
}

/* ---------- Dağıtım akışı ---------- */
// Rota varken sıradaki hedef. null = hepsi bitti
function nextTarget() {
  const r = state.route;
  const i = r.order.findIndex((id) => !byId(id).doneAt);
  if (i >= 0) return { leg: i, stop: byId(r.order[i]) };
  if (r.depo && !r.arrived) return { leg: r.order.length, stop: state.depo, depo: true };
  return null;
}
// Kalan duraklara (ve depoya) tahmini varış: durak id'si veya 'depo' -> {at, early, late}
function arrivals() {
  const r = state.route, t = r && nextTarget();
  if (!t) return new Map();
  const now = Date.now();
  const from = t.leg ? Math.max(...r.order.slice(0, t.leg).map((id) => byId(id).doneAt)) : r.depart || now;
  const ids = r.order.slice(t.leg);
  const list = Gun.schedule(from, now, r.legs.slice(t.leg), ids.map(byId), state.service);
  return new Map(list.map((x, i) => [ids[i] || 'depo', x]));
}
function resetVisit(s) { s.doneAt = 0; s.closed = false; s.paid = 0; s.legM = 0; }

function complete(s, { closed = false, paid = 0 }) {
  const route = state.route;
  const next = route && nextTarget();
  const inOrder = !!next && next.stop === s;
  const from = visited()[0] || (route && route.start);
  s.legM = inOrder ? route.legs[next.leg].m : from ? roughM(from, s) : 0;
  s.doneAt = Date.now();
  s.closed = closed;
  s.paid = closed ? 0 : paid;
  if (!inOrder) state.route = null; // sıra dışı uğrama: kalan rota değişir
  commit();
  const after = state.route && nextTarget();
  if (after && !follow) fit([s, after.stop]);
  toast(closed ? `${s.name} yarına kaldı.` : `${s.name} teslim edildi.`, {
    label: 'Geri al',
    run: () => {
      resetVisit(s);
      if (!state.route && route && route.order.every(byId)) state.route = route;
      commit();
    },
  });
}
function arriveDepo(target) {
  const route = state.route;
  route.arrived = true;
  state.backM = route.legs[target.leg].m;
  commit();
  toast('Depoya varıldı.', { label: 'Geri al', run: () => { route.arrived = false; state.backM = 0; commit(); } });
}
function openNavigation(p) {
  window.open(`https://www.google.com/maps/dir/?api=1&destination=${p.lat.toFixed(6)},${p.lng.toFixed(6)}&travelmode=driving&dir_action=navigate`, '_blank', 'noopener');
}
function newDay() {
  const old = JSON.stringify({ stops: state.stops, route: state.route, backM: state.backM });
  const started = state.stops.some((s) => s.doneAt);
  for (const s of state.stops) {
    // Kapalı bulunan veya yetişilemeyen durak ertesi güne kalır
    s.late = !!(s.closed || (started && s.on && !s.doneAt) || (s.late && !s.doneAt));
    if (s.late) s.on = true;
    resetVisit(s);
  }
  state.route = null;
  state.backM = 0;
  setTab('stops');
  commit();
  toast('Yeni gün başladı.', { label: 'Geri al', run: () => { Object.assign(state, JSON.parse(old)); commit(); } });
}

/* ---------- Gün özeti ---------- */
function daySummary() {
  const been = visited();
  const ok = been.filter((s) => !s.closed), shut = been.filter((s) => s.closed), left = todo();
  const driven = been.reduce((t, s) => t + (s.legM || 0), state.backM || 0);
  const cash = ok.reduce((t, s) => t + (s.paid || 0), 0);
  const fuel = Gun.fuelCost(driven, Gun.parseNumber(state.fuelL), Gun.parseNumber(state.fuelP));
  return {
    ok, shut, left, driven, cash,
    rows: [
      ['Teslim edilen', `${ok.length} durak`],
      shut.length && ['Kapalı', `${shut.length} durak`],
      left.length && ['Kalan', `${left.length} durak`],
      ['Toplanan para', Gun.money(cash)],
      driven > 0 && ['Yol', `yaklaşık ${fmtKm(driven)}`],
      fuel && ['Yakıt', `yaklaşık ${Gun.money(Math.round(fuel))}`],
    ].filter(Boolean),
    given: Gun.orderTotals(ok.map((s) => s.order)),
    toGive: Gun.orderTotals([...left, ...shut].map((s) => s.order)),
  };
}
function summaryText(d) {
  const line = (s) => `- ${s.name}${s.order ? `: ${s.order.replace(/\n/g, ', ')}` : ''}${s.paid ? ` (${Gun.money(s.paid)})` : ''}`;
  const block = (title, list) => (list.length ? ['', title, ...list] : []);
  return [
    `Dağıtım özeti, ${new Date().toLocaleDateString('tr-TR')}`,
    ...d.rows.map(([k, v]) => `${k}: ${v}`),
    ...block('Teslim edilenler', d.ok.slice().reverse().map(line)),
    ...block('Kapalı olanlar', d.shut.map((s) => `- ${s.name}`)),
    ...block('Kalanlar', d.left.map((s) => `- ${s.name}`)),
    ...block('Teslim edilen ürünler', d.given.map((x) => `- ${x}`)),
  ].join('\n');
}
async function share(data, copied) {
  if (navigator.share) {
    try { await navigator.share(data); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  try { await navigator.clipboard.writeText(data.url || data.text); } catch (e) { throw new UserError('Kopyalanamadı.'); }
  toast(copied);
}

let wake = null;
async function keepAwake() {
  const want = !!(state.route && nextTarget()) && document.visibilityState === 'visible';
  if (!('wakeLock' in navigator)) return;
  if (want && !wake) {
    try { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => { wake = null; }); } catch (e) { /* pil tasarrufu izin vermiyor */ }
  } else if (!want && wake) wake.release();
}
document.addEventListener('visibilitychange', keepAwake);

/* ---------- Görünüm ---------- */
const TABS = [['stops', 'Duraklar', 'list'], ['map', 'Harita', 'map'], ['summary', 'Günün özeti', 'sum'], ['settings', 'Ayarlar', 'gear']];
let tab = 'stops';
$('tabs').append(...TABS.map(([id, label, ic]) => { const b = button(label, () => setTab(id), '', ic); b.dataset.to = id; return b; }));
function setTab(name) {
  tab = name;
  document.body.dataset.tab = name;
  for (const b of $('tabs').children) { if (b.dataset.to === name) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); }
  render();
}

// Rotanın çıktığı yer
function origin() {
  const p = state.route.start;
  if (state.depo && meters(p, state.depo) < 1) return 'Depo';
  const last = state.stops.find((s) => s.doneAt && meters(p, s) < 1);
  return last ? last.name : 'Çıkış yerin';
}
const phoneLink = (s) => `tel:${s.phone.replace(/[^\d+]/g, '')}`;
const callButton = (s) => h('a', { className: 'button slim', href: phoneLink(s), 'aria-label': `${s.name}: telefonla ara` }, icon('phone', 18), 'Ara');
const createLabel = (n) => `${n} durak için en kısa rotayı oluştur`;

function renderCard() {
  const r = state.route, n = todo().length;
  if (busy) return [h('div', { className: 'head' }, h('span', { className: 'spin' }), h('div', {}, h('h2', {}, 'En kısa sıra bulunuyor'), h('p', { className: 'sub' }, 'Birkaç saniye sürer.')))];
  if (!r) {
    if (n) return [button(createLabel(n), drawRoute, 'main wide')];
    return [h('p', { className: 'sub' }, state.stops.length ? 'Rota için önce bugün gideceğin durakları işaretle.' : 'Henüz durak eklemedin.'),
      state.stops.length ? button('Durakları işaretle', () => setTab('stops'), 'main wide') : button('Yeni durak ekle', openAdd, 'main wide')];
  }
  const t = nextTarget();
  if (!t) return [h('h2', {}, 'Bugünkü dağıtım bitti'), button('Günün özetini gör', () => setTab('summary'), 'main wide')];
  const leg = r.legs[t.leg], s = t.stop;
  const eta = arrivals().get(t.depo ? 'depo' : s.id);
  return [
    h('div', { className: 'head' },
      h('div', {},
        h('h3', {}, t.depo ? 'Bütün duraklar bitti, dönüş' : `Sıradaki durak (${t.leg + 1}/${r.order.length})`),
        h('h2', {}, s.name),
        h('p', { className: 'sub' }, `${fmtKm(leg.m)}, ${fmtMin(leg.s)}, varış ${Gun.clock(eta.at)}`)),
      s.phone && callButton(s)),
    s.order && h('p', { className: 'order' }, `Sipariş: ${s.order}`),
    eta.late && h('p', { className: 'danger' }, `Dükkân ${s.close} saatinde kapanıyor, geç kalıyorsun.`),
    eta.early && h('p', { className: 'sub' }, `Dükkân ${s.open} saatinde açılıyor.`),
    h('div', { className: 'row' },
      button('Navigasyonu aç', () => openNavigation(s), 'main', 'nav'),
      t.depo ? button('Depoya vardım', () => arriveDepo(t), '', 'check') : button('Teslimatı kaydet', () => visitDialog(s), '', 'check')),
    !r.line && h('p', { className: 'sub' }, 'İnternet yoktu, sıra kuş uçuşu mesafeye göre. Çekince Duraklar sekmesinden yeniden hesapla.'),
  ];
}

/* Duraklar sayfası */
const guide = () => h('ol', { className: 'guide' }, [
  ['Duraklarını ekle', 'Dükkânları bir kere eklersin, sonra hep listede kalır.'],
  ['Rotayı oluştur', 'Bugün gideceklerini işaretle, en kısa sırayı uygulama bulsun.'],
  ['Yola çık', '"Navigasyonu aç" yolu tarif eder. Dükkânda işin bitince "Teslimatı kaydet"e bas, sıradaki durak gelir.'],
].map(([title, text], i) => h('li', {}, h('b', {}, String(i + 1)), h('div', {}, h('strong', {}, title), h('span', { className: 'sub' }, text)))));

const hoursText = (s) => [s.open && `Açılış ${s.open}`, s.close && `Kapanış ${s.close}`].filter(Boolean).join(', ');
const small = (text, cls = '') => text && h('small', { className: cls }, text);

function pickRow(s) { // rota yokken: bugün gidilecek mi?
  return h('li', {},
    h('label', {},
      h('input', { type: 'checkbox', checked: s.on, onchange: (e) => { s.on = e.target.checked; if (!s.on) s.late = false; commit(); } }),
      h('span', { className: 'name' }, s.name,
        s.doneAt ? small(s.closed ? 'Bugün kapalıydı' : 'Bugün teslim edildi') : [small(s.late && 'Dünden kaldı'), small(s.order), small(hoursText(s))])),
    button('Düzenle', () => editStop(s), 'link'));
}
function routeRow(s, i, next, eta) { // rota varken: uğrama sırası
  const text = s.doneAt ? (s.closed ? 'Kapalıydı' : `Teslim edildi${s.paid ? `, ${Gun.money(s.paid)}` : ''}`)
    : [`${fmtKm(state.route.legs[i].m)} yol`, eta && eta.late && `kapanış ${s.close}, geç kalıyorsun`, eta && eta.early && `açılış ${s.open}`].filter(Boolean).join(', ');
  return h('li', { className: s.doneAt ? 'is-done' : next ? 'is-next' : '' },
    h('button', { type: 'button', className: 'open', onclick: () => editStop(s) },
      h('span', { className: 'num' }, s.doneAt ? (s.closed ? '–' : '✓') : String(i + 1)),
      h('span', { className: 'name' }, s.name, small(text, eta && eta.late ? 'danger' : '')),
      h('time', {}, Gun.clock(s.doneAt || eta.at)), h('span', { className: 'chev' }, icon('chev', 16))));
}
function edgeRow(name, text, time) {
  return h('li', { className: 'edge' }, h('span', { className: 'num' }, icon(name === 'Depo' ? 'house' : 'pin', 15)),
    h('span', { className: 'name' }, name, small(text)), time && h('time', {}, Gun.clock(time)), h('span', { style: 'width:16px' }));
}
const page = (title, side, body, bar) => [h('header', {}, h('h1', {}, title), side), h('div', { className: 'scroll' }, body), bar && h('div', { className: 'bar' }, bar)];

function stopsPage() {
  const r = state.route, n = todo().length;
  if (!state.stops.length) return page('Duraklar', null, [guide(), button('İlk durağını ekle', openAdd, 'main wide', 'plus')]);
  const add = button('Yeni durak ekle', openAdd, 'wide', 'plus');
  if (!r) {
    const allOn = state.stops.every((s) => s.on);
    return page('Duraklar', button('Kayıtlı listeler', plansDialog, 'link'), [
      add,
      h('div', { className: 'hint' }, h('p', { className: 'sub' }, 'Bugün gideceğin durakları işaretle'),
        button(allOn ? 'Hiçbirini seçme' : 'Hepsini seç', () => { state.stops.forEach((s) => { s.on = !allOn; }); commit(); }, 'link')),
      h('ul', { className: 'stops' }, state.stops.map(pickRow)),
    ], n ? [
      h('p', { className: 'sub' }, `${state.start === 'depo' ? 'Depodan' : 'Bulunduğun yerden'} çıkıp ${state.end === 'depo' ? 'depoya döneceksin' : 'son durakta bitireceksin'}.`,
        button('Değiştir', () => setTab('settings'), 'link')),
      button(createLabel(n), drawRoute, 'main wide'),
    ] : state.stops.some((s) => s.doneAt) && [button('Günün özetini gör', () => setTab('summary'), 'main wide')]);
  }
  const next = nextTarget(), etas = arrivals();
  const inRoute = r.order.map(byId);
  const others = state.stops.filter((s) => !inRoute.includes(s));
  const rest = sum(r.legs.slice(next ? next.leg : r.legs.length));
  const fuel = next && Gun.fuelCost(rest.m, Gun.parseNumber(state.fuelL), Gun.parseNumber(state.fuelP));
  return page('Bugünkü sıra', button('Rotayı iptal et', cancelRoute, 'link'), [
    h('p', { className: 'sub' }, next ? `Kalan ${n} durak, ${fmtKm(rest.m)}, ${fmtMin(rest.s)} yol${fuel ? `, yaklaşık ${Gun.money(Math.round(fuel))} yakıt` : ''}` : 'Bütün duraklar bitti.'),
    h('ol', { className: 'stops' },
      edgeRow(origin(), origin() !== 'Çıkış yerin' && 'Çıkış', r.depart),
      inRoute.map((s, i) => routeRow(s, i, next && next.stop === s, etas.get(s.id))),
      r.depo && edgeRow('Depo', `Dönüş, ${fmtKm(r.legs[r.legs.length - 1].m)}`, etas.has('depo') && etas.get('depo').at)),
    h('div', { className: 'stack' },
      add,
      n > 0 && button('Sırayı yeniden hesapla', drawRoute),
      r.rev && next && next.leg === 0 && button('Rotayı tersten git', askReverse)),
    others.length > 0 && [h('h3', { className: 'group' }, 'Bugün gidilmeyecek duraklar'),
      h('ul', { className: 'stops' }, others.map((s) => h('li', {}, h('span', { className: 'name' }, s.name),
        button('Rotaya ekle', () => { s.on = true; state.route = null; commit(); toast(`${s.name} seçildi. Rotayı yeniden oluştur.`); }, 'link'))))],
  ].flat());
}
function cancelRoute() {
  const old = state.route;
  state.route = null;
  commit();
  toast('Rota iptal edildi, durak seçimine döndün.', { label: 'Geri al', run: () => { if (!state.route && old.order.every(byId)) { state.route = old; commit(); } } });
}

function summaryPage() {
  const d = daySummary();
  const products = (title, list) => list.length > 0 && h('div', { className: 'group' }, h('h3', {}, title), h('p', {}, list.join(', ')));
  return page('Günün özeti', null, [
    h('dl', {}, d.rows.map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]).flat()),
    products('Teslim edilen ürünler', d.given), products('Araçta olması gereken ürünler', d.toGive),
    h('div', { className: 'stack' },
      button('Özeti mesajla gönder', guarded(() => share({ text: summaryText(d) }, 'Özet kopyalandı. Mesaja yapıştırabilirsin.')), 'main'),
      button('Günü kapat, yeni güne başla', () => ask('Yeni güne başlansın mı?', 'Bugünün teslimatları ve tahsilatı silinir. Durakların kalır, gidemediklerin yeni güne geçer.', 'Yeni güne başla', newDay))),
  ]);
}

/* Ayarlar sayfası */
function segment(key, title, options) {
  return h('fieldset', { className: 'set' }, h('legend', {}, title),
    h('div', { className: 'seg' }, options.map(([val, label]) => h('label', {},
      h('input', {
        type: 'radio', name: key, value: val, checked: state[key] === val,
        onchange: () => {
          const apply = () => { state[key] = val; dropRoute(); };
          if (val === 'depo' && !state.depo) { render(); pickDepo(apply); } else { apply(); commit(); }
        },
      }), h('span', {}, label)))));
}
function dropRoute() { // ayar değişince eldeki rota geçersizdir
  if (state.route && nextTarget()) toast('Ayar değişti. Rotayı yeniden oluştur.');
  state.route = null;
}
function numberField(key, label, half) {
  return h('label', { className: half ? 'half' : '' }, label, h('input', {
    type: 'text', inputMode: 'decimal', autocomplete: 'off', value: String(state[key]),
    onchange: guarded((e) => {
      const n = Gun.parseNumber(e.target.value);
      if (n == null) { e.target.value = String(state[key]); throw new UserError(`${label}: sadece sayı yaz.`); }
      state[key] = key === 'service' ? n : e.target.value.trim();
      save();
      renderNow();
    }),
  }));
}
function settingsPage() {
  return page('Ayarlar', button('Nasıl kullanılır?', () => showDialog(dialogHead('Nasıl kullanılır?'), guide()), 'link'), [
    h('div', { className: 'set line' },
      h('div', {}, h('h3', {}, 'Depo'), h('p', { className: 'sub' }, !state.depo ? 'Henüz belirlenmedi' : state.depo.name === 'Depo' ? 'Haritada işaretli' : state.depo.name)),
      button(state.depo ? 'Yerini değiştir' : 'Haritada göster', () => pickDepo())),
    segment('start', 'Nereden çıkıyorsun?', [['gps', 'Bulunduğum yerden'], ['depo', 'Depodan']]),
    segment('end', 'Son duraktan sonra', [['son', 'Orada bitiyor'], ['depo', 'Depoya dönüyorum']]),
    segment('goal', 'Rota neye göre seçilsin?', [['km', 'En kısa yol'], ['dk', 'En az süre']]),
    h('div', { className: 'set' }, h('h3', {}, 'Varış saatleri'), h('p', { className: 'sub' }, 'Çıkış saati boşsa hemen çıkıyorsun sayılır.'),
      h('div', { className: 'fields' },
        h('label', { className: 'half' }, 'Çıkış saati', h('input', { type: 'time', value: state.leave, onchange: (e) => { state.leave = e.target.value; if (state.route && nextTarget() && nextTarget().leg === 0) dropRoute(); save(); renderNow(); } })),
        numberField('service', 'Bir durakta kaç dakika?', true))),
    h('div', { className: 'set' }, h('h3', {}, 'Yakıt masrafı'), h('p', { className: 'sub' }, 'İkisini de yazarsan rotanın yakıt tutarı hesaplanır.'),
      h('div', { className: 'fields' }, numberField('fuelL', '100 km\'de kaç litre?', true), numberField('fuelP', 'Litre fiyatı (₺)', true))),
    h('div', { className: 'set' }, h('h3', {}, 'Başka telefona aktar'), h('p', { className: 'sub' }, 'Bir link gider. Açan kişinin listesine durakların, siparişler ve telefonlar eklenir.'),
      button('Durakları gönder', guarded(shareList), 'wide')),
  ]);
}

const PAGES = { stops: stopsPage, summary: summaryPage, settings: settingsPage };
function renderNow() { // harita ve üstündeki kart
  $('card').replaceChildren(...renderCard().filter(Boolean));
  renderMap();
}
function render() {
  renderNow();
  const name = tab === 'map' && wide.matches ? 'stops' : tab;
  if (PAGES[name]) {
    const el = $(`page-${name}`), old = el.querySelector('.scroll'), top = old ? old.scrollTop : 0;
    el.replaceChildren(...PAGES[name]().filter(Boolean));
    el.querySelector('.scroll').scrollTop = top;
  }
  keepAwake();
}
wide.addEventListener('change', render);
// Varış saatleri ilerleyen saate göre tazelenir
setInterval(() => { if (state.route && !busy && !dlg.open && document.visibilityState === 'visible' && (tab === 'map' || tab === 'stops')) render(); }, 60000);

let drawn = '', lineText = null, linePoints = null;
function renderMap() {
  const r = state.route;
  const next = r && nextTarget();
  const key = JSON.stringify([state.stops.map((s) => [s.id, s.name, s.lat, s.lng, s.on, !!s.doneAt]), state.depo, r && [r.order, r.start, r.depo, r.arrived, r.line && r.line.length, r.legs.length]]);
  if (key === drawn) return;
  drawn = key;
  lineLayer.clearLayers();
  stopLayer.clearLayers();
  if (r) {
    const doneLegs = next ? next.leg : r.legs.length;
    if (r.line && r.line !== lineText) { lineText = r.line; linePoints = decodeLine(r.line); }
    const [past, ahead] = r.line ? splitLine(linePoints, r.legs, doneLegs)
      : [routePoints().slice(0, doneLegs + 1), routePoints().slice(doneLegs)];
    const opt = { interactive: false, lineJoin: 'round', smoothFactor: 2, dashArray: r.line ? null : '8 10' };
    if (past.length > 1) L.polyline(past, { ...opt, color: '#8f9aa4', weight: 4 }).addTo(lineLayer);
    if (ahead.length > 1) L.polyline(ahead, { ...opt, color: '#1b62d1', weight: 5, opacity: 0.85 }).addTo(lineLayer);
  }
  for (const s of state.stops) {
    const isNext = !!next && next.stop === s;
    const kind = s.doneAt ? 'done' : isNext ? 'next' : s.on ? 'todo' : 'off';
    const pos = r ? r.order.indexOf(s.id) + 1 : 0;
    L.marker([s.lat, s.lng], {
      icon: dotIcon(kind, s.doneAt || !s.on ? '' : pos || ''), title: s.name, alt: s.name,
      zIndexOffset: isNext ? 1000 : kind === 'todo' ? 0 : -1000,
    }).on('click', () => { if (!picking) editStop(s); }).addTo(stopLayer);
  }
  if (state.depo) L.marker([state.depo.lat, state.depo.lng], { icon: dotIcon('depo', svg('house', 14)), title: 'Depo', alt: 'Depo', interactive: false, zIndexOffset: 500 }).addTo(stopLayer);
}

/* ---------- Pencereler ---------- */
const dlg = $('dlg');
function showDialog(...kids) { dlg.replaceChildren(...kids.flat().filter(Boolean)); if (!dlg.open) dlg.showModal(); }
dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });

const dialogHead = (title) => h('div', { className: 'dlghead' }, h('h2', { tabIndex: -1, autofocus: true }, title),
  button('Kapat', () => dlg.close(), 'link'));

function ask(title, text, yes, run) {
  showDialog(dialogHead(title), h('p', { className: 'sub' }, text), h('div', { className: 'row' },
    h('button', { type: 'button', onclick: () => dlg.close() }, 'Vazgeç'),
    h('button', { type: 'button', className: 'main', onclick: () => { dlg.close(); run(); } }, yes)));
}
// fields: [ad, etiket, input özellikleri]. save(değerler) hata için UserError atabilir.
function formDialog(title, fields, save, ...extra) {
  const inputs = {};
  const err = h('p', { className: 'danger', role: 'alert' });
  showDialog(dialogHead(title), h('form', {
    onsubmit: (e) => {
      e.preventDefault();
      try { save(Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.value.trim()]))); } catch (x) {
        if (!(x instanceof UserError)) throw x;
        err.textContent = x.message;
      }
    },
  },
  h('div', { className: 'fields' }, fields.map(([key, label, props]) => {
    inputs[key] = h(props.rows ? 'textarea' : 'input', props.rows ? props : { type: 'text', autocomplete: 'off', ...props });
    return h('label', { className: props.half ? 'half' : '' }, label, inputs[key]);
  })), err, h('div', { className: 'row' }, ...extra)));
}
const saveButton = (label) => h('button', { type: 'submit', className: 'main' }, label);
function infoDialog(s) {
  formDialog('Durağın bilgileri', [
    ['name', 'Dükkânın adı', { value: s.name, maxLength: 80 }],
    ['phone', 'Telefon', { type: 'tel', value: s.phone || '', maxLength: 25 }],
    ['order', 'Sipariş', { rows: 2, value: s.order || '', maxLength: 300, placeholder: '3 kutu vanilya, 2 kutu çikolata' }],
    ['open', 'Açılış saati', { type: 'time', value: s.open || '', half: true }],
    ['close', 'Kapanış saati', { type: 'time', value: s.close || '', half: true }],
  ], (v) => {
    if (v.open && v.close && v.close <= v.open) throw new UserError('Kapanış açılıştan sonra olmalı.');
    if (!s.doneAt && (v.open !== (s.open || '') || v.close !== (s.close || ''))) state.route = null; // sıra değişebilir
    Object.assign(s, v, { name: v.name || s.name });
    dlg.close();
    commit();
  }, saveButton('Kaydet'));
}
function visitDialog(s) { // durağa varınca, ya da sonradan tahsilat düzeltmek için
  const fix = !!s.doneAt;
  formDialog(s.name, [
    ['paid', 'Aldığın para (₺), almadıysan boş bırak', { inputMode: 'decimal', value: s.paid ? String(s.paid).replace('.', ',') : '' }],
  ], (v) => {
    const paid = Gun.parseNumber(v.paid);
    if (paid == null) throw new UserError('Para için sadece sayı yaz.');
    dlg.close();
    if (fix) { s.paid = paid; commit(); } else complete(s, { paid });
  }, !fix && h('button', { type: 'button', onclick: () => { dlg.close(); complete(s, { closed: true }); } }, 'Dükkân kapalıydı'),
  saveButton(fix ? 'Kaydet' : 'Teslim edildi'));
  if (s.order) dlg.querySelector('form').before(h('p', { className: 'order' }, `Sipariş: ${s.order}`));
}

/* ---------- Kayıtlı listeler ---------- */
function applyPlan(p) {
  for (const s of state.stops) if (!s.doneAt) s.on = p.ids.includes(s.id) || !!s.late;
  state.route = null;
  dlg.close();
  commit();
  fit(todo());
  toast(`${p.name} seçildi.`);
}
function plansDialog() {
  const picked = state.stops.filter((s) => s.on);
  formDialog('Kayıtlı listeler', picked.length ? [['name', `Şu an seçili ${picked.length} durağı liste olarak kaydet`, { maxLength: 40, placeholder: 'Örnek: Pazartesi Rize' }]] : [], (v) => {
    if (!v.name) throw new UserError('Listeye bir ad yaz.');
    const key = v.name.toLocaleLowerCase('tr');
    const old = state.plans.find((p) => p.name.toLocaleLowerCase('tr') === key);
    const ids = picked.map((s) => s.id);
    if (old) old.ids = ids; else state.plans.push({ id: Date.now().toString(36), name: v.name, ids });
    commit();
    plansDialog();
  }, picked.length > 0 && saveButton('Listeyi kaydet'));
  dlg.querySelector('form').before(state.plans.length
    ? h('ul', { className: 'stops plans' }, state.plans.map((p) => h('li', {},
      h('span', { className: 'name' }, p.name, h('small', {}, `${p.ids.filter(byId).length} durak`)),
      button('Bu listeyi seç', () => applyPlan(p), 'link'),
      button('Sil', () => ask(`${p.name} silinsin mi?`, 'Sadece liste silinir, durakların kalır.', 'Listeyi sil', () => { state.plans = state.plans.filter((x) => x !== p); commit(); }), 'link danger'))))
    : h('p', { className: 'sub' }, 'Her pazartesi aynı dükkânlara gidiyorsan, bir kere kaydet, sonra tek dokunuşla seç.'));
}
function editStop(s) {
  const act = (label, run, ic, cls = '') => button(label, () => { dlg.close(); run(); }, cls, ic);
  const set = (run) => () => { run(); state.route = null; commit(); };
  showDialog(
    dialogHead(s.name),
    s.order && h('p', { className: 'order' }, `Sipariş: ${s.order}`),
    hoursText(s) && h('p', { className: 'sub' }, hoursText(s)),
    h('div', { className: 'row' }, act('Navigasyonu aç', () => openNavigation(s), 'nav', 'main'), s.phone && callButton(s)),
    h('div', { className: 'acts' }, [
      state.route && s.on && !s.doneAt && act('Teslimatı kaydet', () => visitDialog(s), 'check'),
      act('Ad, telefon, sipariş ve saatleri düzenle', () => infoDialog(s), 'edit'),
      s.doneAt && !s.closed && act('Aldığın parayı düzelt', () => visitDialog(s), 'edit'),
      s.doneAt ? act(s.closed ? 'Kapalıydı kaydını sil, yeniden uğra' : 'Teslimat kaydını sil', set(() => resetVisit(s)), 'minus')
        : s.on ? act('Bugünkü listeden çıkar', set(() => { s.on = false; s.late = false; }), 'minus')
          : act('Bugünkü listeye ekle', set(() => { s.on = true; }), 'plus'),
      act('Haritada göster', () => { setTab('map'); setFollow(false); centerOn(s, 16); }, 'map'),
      act('Haritadaki yerini değiştir', () => startPick({
        title: s.name, button: 'Yeni yeri kaydet', at: s,
        save: (p) => { s.lat = p.lat; s.lng = p.lng; state.route = null; },
      }), 'pin'),
      act('Durağı sil', () => ask(`${s.name} silinsin mi?`, 'Durak listenden kalıcı olarak kalkar.', 'Durağı sil', () => {
        state.stops = state.stops.filter((x) => x !== s);
        state.plans.forEach((p) => { p.ids = p.ids.filter((id) => id !== s.id); });
        state.route = null;
        commit();
      }), 'trash', 'danger'),
    ]));
}

/* ---------- Konum seçme ---------- */
let picking = null, nameTimer, nameTouched = false;

function startPick(opts) {
  picking = opts;
  setFollow(false);
  $('q').blur();
  if (tab === 'add') setTab('stops');
  $('pick-title').textContent = opts.title;
  $('pick-save').textContent = opts.button;
  $('pick-name').hidden = !opts.named;
  $('pick-name').value = opts.name || '';
  nameTouched = !!opts.name;
  $('pick').hidden = false;
  $('pin').hidden = false;
  document.body.classList.add('picking');
  $('toast').hidden = true;
  if (opts.at) map.setView([opts.at.lat, opts.at.lng], Math.max(map.getZoom(), opts.zoom || 17), { animate: false });
  suggestName();
}
function endPick() {
  picking = null;
  clearTimeout(nameTimer);
  $('pick').hidden = true;
  $('pin').hidden = true;
  document.body.classList.remove('picking');
}
$('pick-cancel').onclick = endPick;
$('pick-name').oninput = () => { nameTouched = $('pick-name').value !== ''; };
$('pick').onsubmit = (e) => {
  e.preventDefault();
  const c = map.getCenter();
  const { save: apply } = picking;
  const name = $('pick-name').value.trim();
  endPick();
  apply({ lat: +c.lat.toFixed(6), lng: +c.lng.toFixed(6) }, name);
  commit();
};
function suggestName() {
  clearTimeout(nameTimer);
  if (!picking || !picking.named || nameTouched || map.getZoom() < 14) return;
  nameTimer = setTimeout(async () => {
    const mine = picking, c = map.getCenter();
    try {
      const d = await getJson(`https://photon.komoot.io/reverse?lat=${c.lat.toFixed(5)}&lon=${c.lng.toFixed(5)}`, 6000);
      const p = d.features[0] && d.features[0].properties;
      if (p && picking === mine && !nameTouched) $('pick-name').value = p.name || p.street || p.district || '';
    } catch (e) { /* ad önerisi isteğe bağlı */ }
  }, 700);
}
map.on('moveend', suggestName);

function addStop(at, name, zoom) {
  startPick({
    title: 'Dükkân tam nerede?', button: 'Durağı ekle', named: true, at, name, zoom,
    save: (p, typed) => {
      const label = typed || `Durak ${state.stops.length + 1}`;
      const stop = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: label, lat: p.lat, lng: p.lng, on: true, doneAt: 0 };
      state.stops.push(stop);
      state.route = null;
      setTab('stops');
      toast(`${label} eklendi.`, { label: 'Sipariş, telefon gir', run: () => infoDialog(stop) });
    },
  });
}
function pickDepo(after) {
  startPick({
    title: 'Depo nerede?', button: 'Depoyu kaydet', named: true, at: state.depo, name: state.depo ? state.depo.name : 'Depo',
    save: (p, name) => { state.depo = { name: name || 'Depo', lat: p.lat, lng: p.lng }; state.route = null; if (after) after(); },
  });
}
const addHere = guarded(async () => { toast('Konumun alınıyor.'); addStop(await locate(), '', 18); });

/* ---------- Arama ---------- */
let searchNo = 0, searchTimer;

function parseCoords(text) {
  const num = '(-?\\d{1,3}\\.\\d+)';
  const m = text.match(new RegExp(`!3d${num}!4d${num}`)) || text.match(new RegExp(`[?&](?:q|query|ll|destination)=${num}(?:,|%2C)\\+?${num}`, 'i')) ||
    text.match(new RegExp(`@${num},${num}`)) || text.match(new RegExp(`^\\s*\\(?${num}\\s*[,; ]\\s*${num}\\)?\\s*$`));
  if (!m) return null;
  const lat = +m[1], lng = +m[2];
  return validPoint(lat, lng) ? { lat, lng } : null;
}
const joinPlace = (parts) => [...new Set(parts.filter(Boolean))].join(', ');

async function searchPhoton(q) {
  const box = [REGION.west, REGION.south, REGION.east, REGION.north].join();
  const c = map.getCenter();
  const d = await getJson(`https://photon.komoot.io/api/?limit=8&bbox=${box}&lat=${c.lat.toFixed(2)}&lon=${c.lng.toFixed(2)}&q=${encodeURIComponent(q)}`, 8000);
  return d.features.filter((f) => f.properties.countrycode === 'TR').map(({ properties: p, geometry: g }) => ({
    name: p.name || joinPlace([p.street, p.housenumber]), lat: g.coordinates[1], lng: g.coordinates[0],
    sub: joinPlace([p.name && p.street, p.district, p.city, p.state]), area: ['city', 'district', 'locality', 'county', 'state'].includes(p.type),
  }));
}
async function searchNominatim(q) {
  const box = [REGION.west, REGION.north, REGION.east, REGION.south].join();
  const d = await getJson(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&countrycodes=tr&addressdetails=1&accept-language=tr&viewbox=${box}&q=${encodeURIComponent(q)}`, 8000);
  return d.map((x) => {
    const a = x.address || {};
    return {
      name: x.name || x.display_name.split(',')[0], lat: +x.lat, lng: +x.lon,
      sub: joinPlace([a.road !== x.name && a.road, a.suburb || a.neighbourhood || a.village, a.town || a.city || a.county, a.province || a.state]),
      area: x.category === 'boundary' || x.category === 'place',
    };
  });
}
function openAdd() {
  $('q').value = '';
  $('results').replaceChildren();
  setTab('add');
  $('q').focus();
}
$('add-back').onclick = () => { searchNo++; clearTimeout(searchTimer); $('q').blur(); setTab('stops'); };
$('ways').className = $('results').className = 'choices';
$('ways').append(
  h('li', {}, h('button', { type: 'button', onclick: addHere }, icon('target', 22), h('span', {}, 'Şu an bulunduğum yeri ekle', h('small', {}, 'Dükkânın önündeysen en kolayı')))),
  h('li', {}, h('button', { type: 'button', onclick: () => addStop() }, icon('map', 22), h('span', {}, 'Haritadan yer seç', h('small', {}, 'Aramada çıkmayan dükkânlar için')))),
);
function showResults(kids) { $('results').replaceChildren(...kids); }
const message = (text) => h('li', { className: 'msg' }, text);

async function search(full) {
  const q = $('q').value.trim();
  const no = ++searchNo;
  if (q.length < 3) return showResults([]);
  if (/(maps\.app\.goo\.gl|goo\.gl\/maps)/i.test(q)) {
    return showResults([message('Kısa harita linki açılamıyor. Linki Google Haritalar\'da aç, konuma basılı tut, çıkan koordinatı kopyalayıp buraya yapıştır.')]);
  }
  const point = parseCoords(q);
  if (point) return showResults([resultRow({ name: 'Bu koordinatı kullan', sub: `${point.lat}, ${point.lng}`, ...point, unnamed: true })]);
  if (full) showResults([message('Aranıyor')]);
  // Nominatim yazarken aramaya izin vermiyor, yalnız kullanıcı isteyince sorulur.
  const answers = await Promise.allSettled([searchPhoton(q), ...(full ? [searchNominatim(q)] : [])]);
  if (no !== searchNo) return;
  const found = [];
  for (const a of answers.reverse()) for (const x of a.status === 'fulfilled' ? a.value : []) {
    if (x.name && !found.some((y) => (y.name === x.name && y.sub === x.sub) || (y.name === x.name && meters(x, y) < 60))) found.push(x);
  }
  const wider = !full && found.length < 3 && h('li', {}, h('button', { type: 'button', onclick: guarded(() => search(true)) }, icon('plus', 22), 'Aradığım yok, daha geniş ara'));
  if (found.length) return showResults([...found.slice(0, 8).map(resultRow), wider].filter(Boolean));
  if (answers.every((a) => a.status === 'rejected')) return showResults([message('Arama servisine ulaşılamadı. İnternetini kontrol et ya da haritadan seç.')]);
  showResults([message(full ? 'Bulunamadı. İlçe adını da yaz ya da aşağıdan haritadan seç.' : 'Bu adla bir yer çıkmadı.'), wider].filter(Boolean));
}
function resultRow(x) {
  return h('li', {}, h('button', {
    type: 'button',
    onclick: () => { addStop(x, x.unnamed || x.area ? '' : x.name, x.area ? 14 : 17); },
  }, icon('pin', 22), h('span', {}, x.name, h('small', {}, x.sub))));
}
$('q').oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(guarded(() => search(false)), 400); };
$('search').onsubmit = (e) => { e.preventDefault(); clearTimeout(searchTimer); $('q').blur(); guarded(() => search(true))(); };

/* ---------- Listeyi başka telefona gönderme ---------- */
// Liste linkin # sonrasındadır; bu kısım hiçbir sunucuya gitmez.
const toB64 = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64 = (s) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)));

async function shareList() {
  const pack = (p) => [p.name, +p.lat.toFixed(5), +p.lng.toFixed(5)];
  const data = { s: state.stops.map((s) => [...pack(s), s.on ? 1 : 0, s.phone || '', s.order || '', s.open || '', s.close || '']), d: state.depo && pack(state.depo) };
  const url = `${location.href.split('#')[0]}#liste=${toB64(JSON.stringify(data))}`;
  await share({ title: 'Dağıtım listesi', url }, 'Liste linki kopyalandı. Mesajla gönderebilirsin.');
}
function receiveList() {
  const m = location.hash.match(/^#liste=([\w-]+)$/);
  if (!m) return;
  history.replaceState(null, '', location.pathname + location.search);
  let stops, depo;
  try {
    const d = JSON.parse(fromB64(m[1]));
    const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
    const time = (v) => (Gun.isClock(v) ? v : '');
    const unpack = ([name, lat, lng, on, phone, order, open, close]) => {
      if (typeof name !== 'string' || !validPoint(lat, lng)) throw new Error('geçersiz durak');
      return { name: name.slice(0, 80), lat, lng, on: on !== 0, phone: text(phone, 25), order: text(order, 300), open: time(open), close: time(close), full: phone !== undefined };
    };
    stops = d.s.slice(0, 500).map(unpack);
    depo = d.d ? unpack(d.d) : null;
  } catch (e) { return toast('Gelen liste linki bozuk. Tekrar göndermelerini iste.'); }
  const twin = (s) => state.stops.find((x) => x.name === s.name && meters(x, s) < 30);
  const fresh = stops.filter((s) => !twin(s));
  // Zaten olan duraklarda sipariş, saat ve bugünkü seçim gelen listeden alınır
  const changes = stops.filter((s) => s.full && twin(s)).map((s) => {
    const x = twin(s);
    return [x, { phone: s.phone || x.phone || '', order: s.order, open: s.open, close: s.close, on: x.doneAt ? x.on : s.on }];
  }).filter(([x, v]) => Object.keys(v).some((k) => (x[k] || '') !== (v[k] || '')));
  const takeDepo = depo && !state.depo;
  if (!fresh.length && !changes.length && !takeDepo) return toast('Gelen listedeki her şey zaten sende var.');
  const parts = [fresh.length && `${fresh.length} yeni durak eklenecek.`, changes.length && `${changes.length} durağın bilgisi güncellenecek.`, takeDepo && 'Depo eklenecek.'];
  ask('Gelen liste alınsın mı?', parts.filter(Boolean).join(' '), 'Listeyi al', () => {
    fresh.forEach(({ full, ...s }, i) => state.stops.push({ ...s, id: `${Date.now().toString(36)}-${i}`, doneAt: 0 }));
    changes.forEach(([x, v]) => Object.assign(x, v));
    if (takeDepo) state.depo = { name: depo.name, lat: depo.lat, lng: depo.lng };
    state.route = null;
    commit();
    fit(state.stops);
  });
}
window.addEventListener('hashchange', receiveList);

/* ---------- Açılış ---------- */
setTab(state.route ? 'map' : 'stops');
requestAnimationFrame(() => {
  if (state.route) fit(routePoints());
  else fit(state.stops.length ? state.stops : [{ lat: 40.85, lng: 38.3 }, { lat: 41.1, lng: 40.6 }]);
  receiveList();
});
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch((e) => console.warn('Çevrimdışı kullanım açılamadı:', e.message));
}
