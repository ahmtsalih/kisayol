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

/* ---------- Kayıtlı durum ---------- */
// stops: {id, name, lat, lng, on, phone, order, open, close, late, doneAt, closed, paid, legM}
//   on = bugün uğranacak, late = önceki günden kaldı, doneAt = uğrama zamanı (0 = uğranmadı),
//   closed = kapalıydı, paid = alınan para, legM = o durağa gelirken yapılan yol
// route: {order:[id], legs:[{m,s}], line, start, depo, arrived, depart, rev:{m,s}}  rev = ters yönün toplamı
// plans: {id, name, ids:[durak id]}  hazır günler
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
const map = L.map('map', { zoomControl: false, attributionControl: false, zoomSnap: 0.5 })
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

const HOUSE = '<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" aria-hidden="true"><path d="M4 21V10l8-7 8 7v11h-6v-6h-4v6Z"/></svg>';
const dotIcon = (kind, label) => L.divIcon({ className: `dot ${kind}`, html: `<span>${label}</span>`, iconSize: [36, 36] });
$('pin').innerHTML = '<svg viewBox="0 0 36 48" width="36" height="48"><path d="M18 47C18 47 34 29 34 17A16 16 0 0 0 2 17C2 29 18 47 18 47Z" fill="#17735e" stroke="#fff" stroke-width="2"/><circle cx="18" cy="17" r="5.5" fill="#fff"/></svg>';

const wide = matchMedia('(min-width: 640px)');
const panelHeight = () => (wide.matches ? 0 : $('sheet').offsetHeight);
new ResizeObserver(() => document.documentElement.style.setProperty('--sheet-h', `${panelHeight()}px`)).observe($('sheet'));
new ResizeObserver(() => map.invalidateSize()).observe($('map'));

function centerOn(p, zoom = map.getZoom()) {
  // Nokta, panelin kapatmadığı alanın ortasına gelsin
  const px = map.project([p.lat, p.lng], zoom).add(wide.matches ? [-178, 0] : [0, panelHeight() / 2 - 35]);
  map.setView(map.unproject(px, zoom), zoom);
}
function fit(points) {
  if (!points.length) return;
  if (points.length === 1) return centerOn(points[0], 15);
  map.fitBounds(L.latLngBounds(points.map((p) => [p.lat, p.lng])), {
    paddingTopLeft: wide.matches ? [390, 40] : [32, 90], paddingBottomRight: [32, panelHeight() + 40], maxZoom: 16,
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
  if (!meMark) meMark = L.circleMarker([me.lat, me.lng], { radius: 9, color: '#fff', weight: 3, fillColor: '#1d6fd1', fillOpacity: 1, interactive: false }).addTo(map);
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
      ? 'Konum izni kapalı. Tarayıcı ayarlarından izin ver ya da çıkış yeri olarak depoyu seç.'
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

const sum = (legs) => legs.reduce((a, l) => ({ m: a.m + l.m, s: a.s + l.s }), { m: 0, s: 0 });

// Uğrama sırası. Saat kısıtı olan durak varsa bekleme ve geç kalma da hesaba katılır.
function chooseOrder(dist, secs, end, stops, depart) {
  const cost = state.goal === 'km' ? dist : secs;
  if (!stops.some((s) => s.open || s.close)) return Rota.solve(cost, end);
  const sec = (s, key, none) => (s && s[key] ? (Gun.atClock(depart, s[key]) - depart) / 1000 : none);
  const windows = cost.map((_, i) => {
    const s = i > 0 && i !== end && stops[i - 1];
    return s && (s.open || s.close) ? { open: sec(s, 'open', -Infinity), close: sec(s, 'close', Infinity) } : null;
  });
  // km'ye göre sıralarken bir saat beklemek yaklaşık 50 km yola eşit sayılır
  return Rota.solveTimed(cost, secs, end, windows, { service: state.service * 60, wait: state.goal === 'km' ? 14 : 1 });
}
function reverseTotals(dist, secs, order, end) {
  if (order.length < 2) return null;
  const seq = [0, ...order.slice().reverse(), ...(end == null ? [] : [end])];
  return { m: Rota.pathCost(dist, seq), s: Rota.pathCost(secs, seq) };
}
async function fetchRoute(server, pts) {
  const r = await getJson(`${server}/route/v1/driving/${coords(pts)}?overview=full&geometries=polyline`);
  if (r.code !== 'Ok') throw new Error(`route ${r.code}`);
  return { legs: r.routes[0].legs.map((l) => ({ m: l.distance, s: l.duration })), line: r.routes[0].geometry };
}
// Yol servisi yoksa: kuş uçuşu mesafe, yol payı eklenmiş
const roughM = (a, b) => meters(a, b) * 1.35;
const roughRoute = (pts) => ({ line: null, legs: pts.slice(1).map((p, i) => ({ m: roughM(pts[i], p), s: roughM(pts[i], p) / 12 })) });

async function firstServer(run) { // sunucuları sırayla dener, hiçbiri yanıt vermezse null
  for (const server of ROUTERS) {
    try { return await run(server); } catch (e) {
      if (e instanceof UserError) throw e;
      console.warn('Yol servisi yanıt vermedi:', server, e.message);
    }
  }
  return null;
}
async function planOnline(server, pts, end, stops, depart) {
  const table = await getJson(`${server}/table/v1/driving/${coords(pts)}?annotations=duration,distance`);
  if (table.code !== 'Ok') throw new Error(`table ${table.code}`);
  table.distances.forEach((row, i) => row.forEach((v, j) => {
    if (v == null) throw new UserError(`"${pts[j || i].name}" için araç yolu bulunamadı. Konumunu yola yaklaştır.`);
  }));
  const order = chooseOrder(table.distances, table.durations, end, stops, depart);
  await sleep(1100); // ücretsiz servis saniyede en fazla bir istek istiyor
  const seq = [0, ...order, ...(end == null ? [] : [end])];
  return { order, rev: reverseTotals(table.distances, table.durations, order, end), ...await fetchRoute(server, seq.map((i) => pts[i])) };
}
function planOffline(pts, end, stops, depart) {
  const dist = pts.map((a) => pts.map((b) => roughM(a, b)));
  const secs = dist.map((row) => row.map((v) => v / 12));
  const order = chooseOrder(dist, secs, end, stops, depart);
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
  const before = edits;
  render();
  let route;
  try {
    route = await run();
    if (edits !== before) throw new UserError('Hesaplanırken liste değişti. Rotayı yeniden çiz.');
    state.route = route;
    const rank = new Map(route.order.map((id, i) => [id, i]));
    state.stops.sort((a, b) => (rank.get(a.id) ?? 1e6) - (rank.get(b.id) ?? 1e6));
  } finally { busy = false; render(); }
  setFollow(false);
  toggleSheet(false);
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
    const plan = await firstServer((server) => planOnline(server, pts, end, stops, depart)) || planOffline(pts, end, stops, depart);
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
  ask('Ters yönden gidilsin mi?', `İlk durak ${byId(r.order[r.order.length - 1]).name} olur. ${change}`, 'Ters çevir', reverseRoute);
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
  toggleSheet(true);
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
function showSummary() {
  const d = daySummary();
  const products = (title, list) => list.length > 0 && [h('h3', {}, title), h('p', {}, list.join(', '))];
  showDialog(
    dialogHead('Gün özeti'),
    h('dl', {}, d.rows.map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]).flat()),
    ...[products('Teslim edilen ürünler', d.given), products('Araçta olması gereken', d.toGive)].filter(Boolean).flat(),
    h('div', { className: 'row' }, h('button', { type: 'button', className: 'main', onclick: () => { dlg.close(); guarded(() => share({ text: summaryText(d) }, 'Özet kopyalandı. Mesaja yapıştırabilirsin.'))(); } }, 'Gönder')));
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
function toggleSheet(open) {
  $('sheet').classList.toggle('closed', !open);
  $('handle').setAttribute('aria-expanded', open);
}
{
  let y0 = null, moved = false;
  const hd = $('handle');
  hd.addEventListener('pointerdown', (e) => { y0 = e.clientY; moved = false; hd.setPointerCapture(e.pointerId); });
  hd.addEventListener('pointermove', (e) => {
    if (y0 == null || Math.abs(e.clientY - y0) < 24) return;
    moved = true;
    toggleSheet(e.clientY < y0);
    y0 = e.clientY;
  });
  hd.addEventListener('pointerup', () => { y0 = null; });
  hd.addEventListener('click', () => { if (!moved) toggleSheet($('sheet').classList.contains('closed')); moved = false; });
}

// Rotanın çıktığı yer: listedeki adı ve "…dan" hali
function origin() {
  const p = state.route.start;
  if (state.depo && meters(p, state.depo) < 1) return { name: 'Depo', from: 'Depodan' };
  const last = state.stops.find((s) => s.doneAt && meters(p, s) < 1);
  return last ? { name: last.name, from: 'Son duraktan' } : { name: 'Çıkış yerin', from: 'Çıkış yerinden' };
}
function edgeRow(name, text) {
  return h('li', { className: 'edge' }, h('div', { className: 'num' }), h('div', { className: 'go' }, h('span', {}, name), h('span', {}, [text].flat())));
}

const phoneLink = (s) => `tel:${s.phone.replace(/[^\d+]/g, '')}`;
const PHONE = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M5 4h4l1.6 4.4-2.2 1.6a12 12 0 0 0 5.6 5.6l1.6-2.2L20 15v4a1.6 1.6 0 0 1-1.8 1.6A16 16 0 0 1 3.4 5.8A1.6 1.6 0 0 1 5 4Z"/></svg>';
function dayDone(title) {
  const d = daySummary();
  return [
    h('h2', {}, title),
    h('p', { className: 'sub' }, [`${d.ok.length} teslim`, d.shut.length && `${d.shut.length} kapalı`, d.cash > 0 && Gun.money(d.cash), d.driven > 0 && fmtKm(d.driven)].filter(Boolean).join(', ')),
    h('div', { className: 'row' },
      h('button', { type: 'button', className: 'second', onclick: showSummary }, 'Gün özeti'),
      h('button', { type: 'button', className: 'main', onclick: newDay }, 'Yeni gün başlat')),
  ];
}
function hoursNote(s, eta) {
  if (!eta) return null;
  if (eta.late) return h('p', { className: 'note danger' }, `Kapanış ${s.close}, geç kalınıyor`);
  return eta.early && h('p', { className: 'note' }, `Açılış ${s.open}`);
}

function renderHead() {
  const r = state.route;
  const n = todo().length;
  if (busy) {
    return [h('h2', {}, 'Rota hesaplanıyor'), h('p', { className: 'sub' }, `${n} durak için en iyi sıra bulunuyor.`)];
  }
  if (r) {
    const t = nextTarget();
    if (!t) return dayDone('Bugünkü dağıtım bitti');
    const leg = r.legs[t.leg];
    const eta = arrivals().get(t.depo ? 'depo' : t.stop.id);
    return [
      h('div', { className: 'title' }, h('h2', {}, t.stop.name),
        t.stop.phone && h('a', { className: 'call', href: phoneLink(t.stop), 'aria-label': `${t.stop.name}: ara`, innerHTML: PHONE })),
      h('p', { className: 'sub' }, `${t.leg ? '' : `${origin().from} `}${fmtKm(leg.m)}, ${fmtMin(leg.s)}, varış ${Gun.clock(eta.at)}`),
      t.stop.order && h('p', { className: 'order' }, t.stop.order),
      hoursNote(t.stop, eta),
      h('div', { className: 'row' },
        h('button', { type: 'button', className: 'second', onclick: () => (t.depo ? arriveDepo(t) : visitDialog(t.stop)) }, 'Vardım'),
        h('button', { type: 'button', className: 'main', onclick: () => openNavigation(t.stop) }, 'Yol tarifi')),
      !r.line && h('p', { className: 'warn' }, 'Yol servisine ulaşılamadı, sıra kuş uçuşu mesafeye göre. İnternet gelince yeniden çiz.'),
    ];
  }
  if (!state.stops.length) {
    return [h('h2', {}, 'İlk durağını ekle'), h('p', { className: 'sub' }, 'Dükkânı yukarıdan ara ya da haritadan seç.')];
  }
  if (!n) {
    if (state.stops.some((s) => s.doneAt)) return dayDone('Uğranacak durak kalmadı');
    return [h('h2', {}, 'Bugün uğrayacağın durakları işaretle')];
  }
  return [h('h2', {}, `Bugün ${n} durak`), h('button', { type: 'button', className: 'main', onclick: drawRoute }, 'Rotayı çiz')];
}

function segment(key, legend, options) {
  return h('fieldset', { className: 'set' }, h('legend', {}, legend),
    h('div', { className: 'seg' }, options.map(([val, label]) => h('label', {},
      h('input', {
        type: 'radio', name: key, value: val, checked: state[key] === val,
        onchange: () => {
          const apply = () => { state[key] = val; state.route = null; };
          if (val === 'depo' && !state.depo) { dlg.close(); pickDepo(apply); } else { apply(); commit(); }
        },
      }), h('span', {}, label)))));
}

function stopRow(s, num, next, eta) {
  const kind = s.doneAt ? 'is-done' : next ? 'is-next' : s.on ? '' : 'is-off';
  const side = s.doneAt ? [s.closed ? 'Kapalıydı' : s.paid ? Gun.money(s.paid) : 'Teslim', h('time', {}, Gun.clock(s.doneAt))]
    : num ? [fmtKm(state.route.legs[num - 1].m), eta && h('time', { className: eta.late ? 'danger' : '' }, Gun.clock(eta.at))]
      : s.late ? ['Dünden kaldı'] : [];
  const small = !s.doneAt && (eta && eta.late ? `Kapanış ${s.close}` : eta && eta.early ? `Açılış ${s.open}` : !num && s.on && s.order);
  return h('li', { className: kind },
    num || s.doneAt
      ? h('div', { className: 'num' }, s.doneAt ? (s.closed ? '–' : '✓') : String(num))
      : h('label', {}, h('input', {
        type: 'checkbox', checked: s.on, 'aria-label': `${s.name}: bugün uğranacak`,
        onchange: (e) => { s.on = e.target.checked; if (!s.on) s.late = false; state.route = null; commit(); },
      })),
    h('button', { type: 'button', className: 'go', onclick: () => editStop(s) }, h('span', {}, s.name, small && h('small', {}, small)), h('span', {}, side)));
}

function renderBody() {
  if (!state.stops.length) return [];
  const r = state.route;
  if (!r) {
    const allOn = state.stops.every((s) => s.on);
    return [
      h('div', { className: 'listhead' }, h('span', {}, 'Duraklar'),
        h('button', { type: 'button', onclick: plansDialog }, 'Hazır günler'),
        h('button', { type: 'button', onclick: () => { state.stops.forEach((s) => { s.on = !allOn; }); commit(); } }, allOn ? 'Hepsini kaldır' : 'Hepsini seç')),
      h('ul', { className: 'stops' }, state.stops.map((s) => stopRow(s))),
      h('button', { type: 'button', className: 'pref', onclick: settings },
        h('span', {}, `${state.start === 'depo' ? 'Depodan çık' : 'Bulunduğun yerden çık'}, ${state.end === 'depo' ? 'depoya dön' : 'son durakta bitir'}`),
        h('span', {}, 'Ayarlar')),
    ];
  }
  const next = nextTarget();
  const inRoute = r.order.map(byId);
  const others = state.stops.filter((s) => !inRoute.includes(s));
  const rest = sum(r.legs.slice(next ? next.leg : r.legs.length));
  const fuel = next && Gun.fuelCost(rest.m, Gun.parseNumber(state.fuelL), Gun.parseNumber(state.fuelP));
  const etas = arrivals();
  const last = r.legs[r.legs.length - 1];
  return [
    next && h('div', { className: 'listhead' }, h('span', {}, `Kalan ${todo().length} durak`), h('span', {}, `${fmtKm(rest.m)}, ${fmtMin(rest.s)}`)),
    fuel && h('div', { className: 'listhead tight' }, h('span', {}, 'Tahmini yakıt'), h('span', {}, Gun.money(Math.round(fuel)))),
    h('ol', { className: 'stops' },
      edgeRow(origin().name, r.depart ? `Çıkış ${Gun.clock(r.depart)}` : 'Çıkış'),
      inRoute.map((s, i) => stopRow(s, i + 1, next && next.stop === s, etas.get(s.id))),
      r.depo && edgeRow('Depo', [fmtKm(last.m), etas.has('depo') && h('time', {}, Gun.clock(etas.get('depo').at))])),
    others.length > 0 && h('div', { className: 'listhead' }, h('span', {}, 'Bugün uğranmayacak')),
    h('ul', { className: 'stops' }, others.map((s) => stopRow(s))),
    h('div', { className: 'links' },
      next && h('button', { type: 'button', onclick: () => { document.body.classList.add('adding'); showTop(); showWays(); $('q').focus(); } }, 'Durak ekle'),
      h('button', { type: 'button', disabled: busy || !todo().length, onclick: drawRoute }, 'Yeniden çiz'),
      r.rev && next && next.leg === 0 && h('button', { type: 'button', disabled: busy, onclick: askReverse }, 'Ters yön'),
      h('button', { type: 'button', onclick: settings }, 'Ayarlar')),
  ];
}
// Yoldayken arama kutusu gizlidir, yalnız "Durak ekle" denince açılır.
function showTop() {
  const driving = !!(state.route && nextTarget());
  document.body.classList.toggle('driving', driving);
  $('top').hidden = driving && !document.body.classList.contains('adding');
}

function renderMap() {
  const r = state.route;
  const next = r && nextTarget();
  lineLayer.clearLayers();
  stopLayer.clearLayers();
  if (r) {
    const doneLegs = next ? next.leg : r.legs.length;
    const [past, ahead] = r.line ? splitLine(decodeLine(r.line), r.legs, doneLegs)
      : [routePoints().slice(0, doneLegs + 1), routePoints().slice(doneLegs)];
    const dash = r.line ? null : '8 10';
    const opt = { interactive: false, lineJoin: 'round' };
    if (past.length > 1) L.polyline(past, { ...opt, color: '#9aa5aa', weight: 4, opacity: 0.7, dashArray: dash }).addTo(lineLayer);
    if (ahead.length > 1) {
      L.polyline(ahead, { ...opt, color: '#fff', weight: 8 }).addTo(lineLayer);
      L.polyline(ahead, { ...opt, color: '#17735e', weight: 4.5, dashArray: dash }).addTo(lineLayer);
    }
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
  if (state.depo) L.marker([state.depo.lat, state.depo.lng], { icon: dotIcon('depo', HOUSE), title: 'Depo', alt: 'Depo', interactive: false, zIndexOffset: 500 }).addTo(stopLayer);
}

function renderPanel() {
  const scroll = $('body').scrollTop;
  $('head').replaceChildren(...renderHead().filter(Boolean));
  $('body').replaceChildren(...renderBody().filter(Boolean));
  $('body').scrollTop = scroll;
  $('sheet').classList.toggle('empty', !state.stops.length);
}
function render() {
  renderPanel();
  showTop();
  renderMap();
  keepAwake();
}
// Varış saatleri ilerleyen saate göre tazelenir
setInterval(() => { if (state.route && !busy && !dlg.open && document.visibilityState === 'visible' && !$('sheet').contains(document.activeElement)) renderPanel(); }, 60000);

/* ---------- Pencereler ---------- */
const dlg = $('dlg');
function showDialog(...kids) { dlg.replaceChildren(...kids.flat().filter(Boolean)); if (!dlg.open) dlg.showModal(); }
dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });

const dialogHead = (title) => h('div', { className: 'dlghead' }, h('h2', { tabIndex: -1, autofocus: true }, title),
  h('button', { type: 'button', 'aria-label': 'Kapat', onclick: () => dlg.close(), innerHTML: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m6 6 12 12M18 6 6 18"/></svg>' }));

function ask(title, text, yes, run) {
  showDialog(dialogHead(title), h('p', { className: 'sub' }, text), h('div', { className: 'row' },
    h('button', { type: 'button', onclick: () => dlg.close() }, 'Vazgeç'),
    h('button', { type: 'button', className: 'main', onclick: () => { dlg.close(); run(); } }, yes)));
}
function settings() {
  showDialog(
    dialogHead('Ayarlar'),
    h('div', { className: 'depo' },
      h('div', {}, 'Depo', h('div', { className: 'sub' }, !state.depo ? 'Henüz belirlenmedi' : state.depo.name === 'Depo' ? 'Haritada işaretli' : state.depo.name)),
      h('button', { type: 'button', onclick: () => { dlg.close(); pickDepo(); } }, state.depo ? 'Değiştir' : 'Belirle')),
    segment('start', 'Çıkış', [['gps', 'Bulunduğum yer'], ['depo', 'Depo']]),
    segment('end', 'Son duraktan sonra', [['son', 'Orada bitsin'], ['depo', 'Depoya dön']]),
    segment('goal', 'Sıralama', [['km', 'En kısa yol'], ['dk', 'En az süre']]),
    h('div', { className: 'acts' },
      h('button', { type: 'button', onclick: timeAndFuel }, 'Süre ve yakıt'),
      h('button', { type: 'button', onclick: showSummary }, 'Gün özeti'),
      h('button', { type: 'button', onclick: () => { dlg.close(); guarded(shareList)(); } }, 'Listeyi gönder'),
      h('button', { type: 'button', onclick: () => ask('Yeni gün başlasın mı?', 'Teslimler, tahsilat ve rota silinir. Durakların kalır, uğranamayanlar yeni güne geçer.', 'Başlat', newDay) }, 'Yeni gün başlat')));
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
function readNumber(text, label) {
  const n = Gun.parseNumber(text);
  if (n == null) throw new UserError(`${label} sayı olmalı.`);
  return n;
}

function timeAndFuel() {
  formDialog('Süre ve yakıt', [
    ['leave', 'Çıkış saati (boşsa hemen)', { type: 'time', value: state.leave }],
    ['service', 'Her durakta geçen süre (dakika)', { inputMode: 'numeric', value: String(state.service) }],
    ['fuelL', '100 km\'de litre', { inputMode: 'decimal', value: state.fuelL, half: true }],
    ['fuelP', 'Litre fiyatı (₺)', { inputMode: 'decimal', value: state.fuelP, half: true }],
  ], (v) => {
    const service = readNumber(v.service, 'Süre');
    readNumber(v.fuelL, 'Yakıt');
    readNumber(v.fuelP, 'Fiyat');
    const next = state.route && nextTarget();
    // Çıkılmadıysa sıra yeni saatlere göre yeniden bulunmalı
    if (next && next.leg === 0 && (v.leave !== state.leave || service !== state.service)) state.route = null;
    Object.assign(state, { leave: v.leave, service, fuelL: v.fuelL, fuelP: v.fuelP });
    dlg.close();
    commit();
  }, saveButton('Kaydet'));
}
function infoDialog(s) {
  formDialog('Durak bilgileri', [
    ['name', 'Ad', { value: s.name, maxLength: 80 }],
    ['phone', 'Telefon', { type: 'tel', value: s.phone || '', maxLength: 25 }],
    ['order', 'Sipariş', { rows: 2, value: s.order || '', maxLength: 300, placeholder: '3 kutu vanilya, 2 kutu çikolata' }],
    ['open', 'Açılış', { type: 'time', value: s.open || '', half: true }],
    ['close', 'Kapanış', { type: 'time', value: s.close || '', half: true }],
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
    ['paid', 'Alınan para (₺)', { inputMode: 'decimal', value: s.paid ? String(s.paid).replace('.', ',') : '', placeholder: '0' }],
  ], (v) => {
    const paid = readNumber(v.paid, 'Para');
    dlg.close();
    if (fix) { s.paid = paid; commit(); } else complete(s, { paid });
  }, !fix && h('button', { type: 'button', onclick: () => { dlg.close(); complete(s, { closed: true }); } }, 'Kapalıydı'),
  saveButton(fix ? 'Kaydet' : 'Teslim ettim'));
  if (s.order) dlg.querySelector('form').before(h('p', { className: 'order' }, s.order));
}

/* ---------- Hazır günler ---------- */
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
  formDialog('Hazır günler', picked.length ? [['name', `Seçili ${picked.length} durağı kaydet`, { maxLength: 40, placeholder: 'Pazartesi Rize' }]] : [], (v) => {
    if (!v.name) throw new UserError('Bir ad yaz.');
    const key = v.name.toLocaleLowerCase('tr');
    const old = state.plans.find((p) => p.name.toLocaleLowerCase('tr') === key);
    const ids = picked.map((s) => s.id);
    if (old) old.ids = ids; else state.plans.push({ id: Date.now().toString(36), name: v.name, ids });
    commit();
    plansDialog();
  }, picked.length > 0 && saveButton('Kaydet'));
  dlg.querySelector('form').before(state.plans.length
    ? h('ul', { className: 'plans' }, state.plans.map((p) => h('li', {},
      h('button', { type: 'button', onclick: () => applyPlan(p) }, p.name, h('small', {}, `${p.ids.filter(byId).length} durak`)),
      h('button', { type: 'button', className: 'drop', onclick: () => ask(`${p.name} silinsin mi?`, 'Durakların silinmez.', 'Sil', () => { state.plans = state.plans.filter((x) => x !== p); commit(); }) }, 'Sil'))))
    : h('p', { className: 'sub' }, 'Sık gittiğin günleri kaydet, sonra tek dokunuşla seç.'));
}
function editStop(s) {
  const btn = (label, run, cls = '') => h('button', { type: 'button', className: cls, onclick: () => { dlg.close(); run(); } }, label);
  const hours = [s.open && `Açılış ${s.open}`, s.close && `Kapanış ${s.close}`].filter(Boolean).join(', ');
  showDialog(...[
    dialogHead(s.name),
    s.order && h('p', { className: 'order' }, s.order),
    hours && h('p', { className: 'sub' }, hours),
    h('div', { className: 'row' },
      s.phone && h('a', { className: 'button', href: phoneLink(s) }, 'Ara'),
      state.route && s.on && !s.doneAt && btn('Vardım', () => visitDialog(s), 'second'),
      btn('Yol tarifi', () => openNavigation(s), 'main')),
    h('div', { className: 'acts' },
      btn('Bilgileri düzenle', () => infoDialog(s)),
      s.doneAt && !s.closed && btn('Tahsilatı düzelt', () => visitDialog(s)),
      s.doneAt ? btn(s.closed ? 'Yeniden uğra' : 'Teslim edilmedi yap', () => { resetVisit(s); state.route = null; commit(); })
        : btn(s.on ? 'Bugün uğrama' : 'Bugün uğra', () => { s.on = !s.on; if (!s.on) s.late = false; state.route = null; commit(); }),
      btn('Haritada göster', () => { toggleSheet(false); setFollow(false); centerOn(s, 16); }),
      btn('Konumu düzelt', () => startPick({
        title: 'Konumu düzelt', button: 'Kaydet', at: s,
        save: (p) => { s.lat = p.lat; s.lng = p.lng; state.route = null; },
      })),
      btn('Durağı sil', () => ask(`${s.name} silinsin mi?`, 'Durak listenden kalıcı olarak kalkar.', 'Durağı sil', () => {
        state.stops = state.stops.filter((x) => x !== s);
        state.plans.forEach((p) => { p.ids = p.ids.filter((id) => id !== s.id); });
        state.route = null;
        commit();
      }), 'danger')),
  ].filter(Boolean));
}

/* ---------- Konum seçme ---------- */
let picking = null, nameTimer, nameTouched = false;

function startPick(opts) {
  picking = opts;
  setFollow(false);
  hideResults();
  $('q').blur();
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
    title: 'Yeni durak', button: 'Durağı ekle', named: true, at, name, zoom,
    save: (p, typed) => {
      const label = typed || `Durak ${state.stops.length + 1}`;
      const stop = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: label, lat: p.lat, lng: p.lng, on: true, doneAt: 0 };
      state.stops.push(stop);
      state.route = null;
      toggleSheet(true);
      toast(`${label} eklendi.`, { label: 'Bilgi ekle', run: () => infoDialog(stop) });
    },
  });
}
function pickDepo(after) {
  startPick({
    title: 'Depo nerede?', button: 'Depoyu kaydet', named: true, at: state.depo, name: state.depo ? state.depo.name : 'Depo',
    save: (p, name) => { state.depo = { name: name || 'Depo', lat: p.lat, lng: p.lng }; state.route = null; if (after) after(); },
  });
}
const addHere = guarded(async () => { hideResults(); toast('Konumun alınıyor.'); addStop(await locate(), '', 18); });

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
function hideResults() { searchNo++; clearTimeout(searchTimer); $('results').hidden = true; document.body.classList.remove('adding'); showTop(); }
function showWays() { // kutu boşken iki kısa yol
  showResults([['Bulunduğum yer', addHere], ['Haritadan seç', () => addStop()]]
    .map(([label, run]) => h('li', {}, h('button', { type: 'button', onclick: run }, label))));
}
function showResults(kids) { $('results').replaceChildren(...kids); $('results').hidden = false; }
const message = (text) => h('li', { className: 'msg' }, text);

async function search(full) {
  const q = $('q').value.trim();
  const no = ++searchNo;
  if (q.length < 3) return showWays();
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
  const wider = !full && found.length < 3 && h('li', {}, h('button', { type: 'button', onclick: guarded(() => search(true)) }, 'Daha geniş ara'));
  if (found.length) return showResults([...found.slice(0, 8).map(resultRow), wider].filter(Boolean));
  if (answers.every((a) => a.status === 'rejected')) return showResults([message('Arama servisine ulaşılamadı. İnternetini kontrol et ya da haritadan seç.')]);
  showResults([message(full ? 'Bulunamadı. İlçe adıyla dene ya da haritadan seç.' : 'Sonuç yok.'), wider].filter(Boolean));
}
function resultRow(x) {
  return h('li', {}, h('button', {
    type: 'button',
    onclick: () => { $('q').value = ''; addStop(x, x.unnamed || x.area ? '' : x.name, x.area ? 14 : 17); },
  }, x.name, h('small', {}, x.sub)));
}
$('q').oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(guarded(() => search(false)), 400); };
$('search').onsubmit = (e) => { e.preventDefault(); clearTimeout(searchTimer); $('q').blur(); guarded(() => search(true))(); };
$('q').onfocus = $('q').onclick = () => { if ($('results').hidden) guarded(() => search(false))(); };
document.addEventListener('pointerdown', (e) => { if (!$('results').hidden && !$('top').contains(e.target)) { $('q').blur(); hideResults(); } });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('results').hidden) { $('q').blur(); hideResults(); } });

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
toggleSheet(!state.route);
render();
requestAnimationFrame(() => {
  document.documentElement.style.setProperty('--sheet-h', `${panelHeight()}px`);
  if (state.route) fit(routePoints());
  else fit(state.stops.length ? state.stops : [{ lat: 40.85, lng: 38.3 }, { lat: 41.1, lng: 40.6 }]);
  receiveList();
});
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js');
