// LanGo v2 — map, geolocation state machine, navigation
// Audit fixes: initial framing fits the stores (v1 opened on Algiers street zoom
// with all stores off-screen); zoom controls visible & reachable; distances are
// never presented as real when location is a fallback.
import { TILE_LAYERS, FALLBACK_POS, CITIES, REROUTE_DIST_M } from './config.js';
import { S, emit, on, storeIsOpen } from './state.js';
import { $, esc, calcDist, fmtDist, toast } from './utils.js';
import { t, curLang } from './i18n.js';
import { storeVisible } from './stores.js';

let map = null, markers = {}, userMarker = null, accCircle = null;
let baseLayers = {}, currentLayer = 'streets';
let fittedOnce = false;
let nav = { watchId: null, line: null, done: null, dest: null, arrow: null, coords: [], idx: 0, last: 0, offSince: 0, rerouting: false, heading: null, destStoreId: null };

export const getMap = () => map;

export function initMap() {
  if (map) { setTimeout(() => map.invalidateSize(), 200); return; }
  map = L.map('map', {
    zoomControl: false, preferCanvas: true,
    minZoom: 5, maxZoom: 19, worldCopyJump: false,
    maxBounds: [[15, -12], [40, 35]], maxBoundsViscosity: 0.6
  }).setView([S.loc.lat, S.loc.lng], 12);
  for (const [k, cfg] of Object.entries(TILE_LAYERS)) {
    baseLayers[k] = L.tileLayer(cfg.url, { attribution: cfg.attribution, maxZoom: 19, noWrap: true });
  }
  baseLayers.streets.addTo(map);
  L.control.zoom({ position: 'bottomright' }).addTo(map);
  L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(map);
  setTimeout(() => map.invalidateSize(), 250);
  renderPins();
  fitStores(false);
  requestLocation({ silent: true });
}

export function setLayer(name) {
  if (!map || !baseLayers[name] || name === currentLayer) return;
  map.removeLayer(baseLayers[currentLayer]);
  baseLayers[name].addTo(map);
  currentLayer = name;
  document.querySelectorAll('.layer-opt').forEach(b => b.classList.toggle('active', b.dataset.layer === name));
}

export function fitStores(animate = true) {
  if (!map) return;
  const pts = Object.values(S.stores).filter(s => s.location?.lat).map(s => [s.location.lat, s.location.lng]);
  if (!pts.length) return;
  const b = L.latLngBounds(pts);
  map.fitBounds(b.pad(0.18), { animate, maxZoom: 15, paddingTopLeft: [10, 130], paddingBottomRight: [10, 90] });
  fittedOnce = true;
}

export function renderPins() {
  if (!map) return;
  Object.values(markers).forEach(m => map.removeLayer(m));
  markers = {};
  for (const [id, s] of Object.entries(S.stores)) {
    if (!s.location?.lat || !storeVisible(id)) continue;
    const open = storeIsOpen(s), sel = id === S.selectedStoreId;
    const cls = sel ? 'selected' : open ? 'open' : 'closed';
    const m = L.marker([s.location.lat, s.location.lng], {
      icon: L.divIcon({
        className: '',
        html: `<div class="map-pin"><div class="pin-bubble ${cls}">🏪</div><div class="pin-tip ${cls}"></div><div class="pin-label ${cls}">${esc(s.name)}</div></div>`,
        iconSize: [130, 72], iconAnchor: [65, 72]
      })
    }).addTo(map);
    m.on('click', () => emit('store:open', id));
    markers[id] = m;
  }
  if (!fittedOnce) fitStores(false);
}

export function flyToStore(id, zoom = 16) {
  const s = S.stores[id];
  if (!s?.location?.lat || !map) return;
  map.flyTo([s.location.lat, s.location.lng], zoom, { animate: true, duration: 0.9 });
}

/* ── Geolocation ── */
export function requestLocation({ silent = false } = {}) {
  if (!navigator.geolocation) {
    S.loc.state = 'unavailable'; updateLocUI();
    if (!silent) toast(t.gpsOff);
    return;
  }
  if (!silent) toast(t.locating);
  navigator.geolocation.getCurrentPosition(
    pos => {
      S.loc = { state: 'granted', lat: pos.coords.latitude, lng: pos.coords.longitude, label: '', accuracy: pos.coords.accuracy };
      placeUserMarker();
      if (map) map.flyTo([S.loc.lat, S.loc.lng], Math.max(map.getZoom(), 14), { animate: true, duration: 1 });
      if (!silent) toast(t.located);
      updateLocUI(); emit('loc:changed');
    },
    err => {
      S.loc.state = err.code === 1 ? 'denied' : 'unavailable';
      updateLocUI(); emit('loc:changed');
      if (!silent) toast(err.code === 1 ? t.gpsDenied : err.code === 3 ? t.gpsTimeout : t.gpsFail);
    },
    { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 }
  );
}
export function setManualCity(city) {
  S.loc = { state: 'manual', lat: city.lat, lng: city.lng, label: city.name, accuracy: null };
  placeUserMarker(true);
  if (map) map.flyTo([city.lat, city.lng], 12, { animate: true, duration: 1 });
  updateLocUI(); emit('loc:changed');
}
function placeUserMarker(approx = false) {
  if (!map) return;
  if (userMarker) map.removeLayer(userMarker);
  if (accCircle) map.removeLayer(accCircle);
  if (S.loc.accuracy && S.loc.accuracy < 600) {
    accCircle = L.circle([S.loc.lat, S.loc.lng], { radius: S.loc.accuracy, color: '#2B7CD3', fillColor: '#2B7CD3', fillOpacity: 0.08, weight: 1, interactive: false }).addTo(map);
  }
  userMarker = L.marker([S.loc.lat, S.loc.lng], {
    icon: L.divIcon({ className: '', html: '<div class="user-dot"></div>', iconSize: [20, 20], iconAnchor: [10, 10] })
  }).addTo(map).bindPopup(approx ? `${S.loc.label} — ${t.locApprox}` : t.yourLoc);
}
export function updateLocUI() {
  const banner = $('loc-banner');
  const denied = S.loc.state === 'denied' || S.loc.state === 'unavailable';
  banner.hidden = !denied;
  if (denied) $('loc-banner-text').textContent = `📍 ${t.locOff}`;
}
export const distTo = s => (s?.location?.lat) ? calcDist(S.loc.lat, S.loc.lng, s.location.lat, s.location.lng) : null;
export const locIsReal = () => S.loc.state === 'granted';

/* ── Navigation (OSRM) — directional, forward-only, auto-reroute >30m (spec) ── */
async function fetchRoute(toLat, toLng) {
  const url = `https://router.project-osrm.org/route/v1/driving/${S.loc.lng},${S.loc.lat};${toLng},${toLat}?overview=full&geometries=geojson`;
  const res = await fetch(url);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const data = await res.json();
  return data.routes?.[0] || null;
}
function drawRoute(route, store) {
  nav.coords = route.geometry.coordinates; nav.idx = 0; nav.offSince = 0; nav.rerouting = false;
  clearRoute();
  const latlngs = nav.coords.map(c => [c[1], c[0]]);
  nav.line = L.polyline(latlngs, { color: '#EB5B38', weight: 6, opacity: .92, lineCap: 'round', lineJoin: 'round' }).addTo(map);
  nav.done = L.polyline([], { color: '#8B9299', weight: 6, opacity: .55, lineCap: 'round', lineJoin: 'round' }).addTo(map);
  nav.dest = L.marker([store.location.lat, store.location.lng], {
    icon: L.divIcon({ className: '', html: '<div style="width:32px;height:32px;border-radius:50%;background:#EB5B38;border:4px solid #fff;box-shadow:0 3px 12px rgba(235,91,56,.5);display:flex;align-items:center;justify-content:center;font-size:14px">🏪</div>', iconSize: [32, 32], iconAnchor: [16, 16] })
  }).addTo(map);
  $('nav-dist').textContent = fmtDist(route.distance / 1000, curLang);
  $('nav-time').textContent = `~${Math.ceil(route.duration / 60)} ${t.minUnit}`;
  $('nav-store').textContent = `📍 ${store.name}`;
  $('nav-hud').hidden = false;
}
export async function startNavigation(storeId) {
  const store = S.stores[storeId];
  if (!store?.location?.lat) { toast(t.loadErr); return; }
  if (!locIsReal() && S.loc.state !== 'manual') { toast(t.navNeedLoc); requestLocation(); return; }
  toast(t.navCalc, 4000);
  nav.destStoreId = storeId;
  try {
    const route = await fetchRoute(store.location.lat, store.location.lng);
    if (!route) { toast(t.navNoRoute); return; }
    drawRoute(route, store);
    map.fitBounds(nav.line.getBounds(), { padding: [70, 60], animate: true });
    startWatch();
    emit('nav:started');
  } catch (e) {
    console.error('[NAV]', e);
    toast(t.navErr);
  }
}
async function reroute() {
  const store = S.stores[nav.destStoreId];
  if (!store || nav.rerouting) return;
  nav.rerouting = true;
  toast(t.navRerouting, 2500);
  try {
    const route = await fetchRoute(store.location.lat, store.location.lng);
    if (route) drawRoute(route, store);
  } catch { /* keep old route */ }
  nav.rerouting = false;
}
const bearing = (a, b) => {
  const φ1 = a.lat * Math.PI / 180, φ2 = b.lat * Math.PI / 180, Δλ = (b.lng - a.lng) * Math.PI / 180;
  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
};
function startWatch() {
  if (nav.watchId !== null) navigator.geolocation.clearWatch(nav.watchId);
  if (!navigator.geolocation) return;
  nav.watchId = navigator.geolocation.watchPosition(
    pos => {
      const now = Date.now();
      if (now - nav.last < 1500) return;
      const prev = { lat: S.loc.lat, lng: S.loc.lng };
      nav.last = now;
      S.loc.lat = pos.coords.latitude; S.loc.lng = pos.coords.longitude; S.loc.state = 'granted';
      // heading: GPS heading when moving, else bearing from last fix
      if (pos.coords.heading != null && !isNaN(pos.coords.heading)) nav.heading = pos.coords.heading;
      else if (calcDist(prev.lat, prev.lng, S.loc.lat, S.loc.lng) * 1000 > 3) nav.heading = bearing(prev, S.loc);
      if (userMarker) userMarker.setLatLng([S.loc.lat, S.loc.lng]); else placeUserMarker();
      updateHeadingArrow();
      updateProgress();
    },
    err => { if (err.code === 1) toast(t.navPaused); },
    { enableHighAccuracy: true, maximumAge: 2000, timeout: 15000 }
  );
}
function updateHeadingArrow() {
  if (!map || nav.heading == null) return;
  const icon = L.divIcon({ className: '', html: `<div style="width:30px;height:30px;display:flex;align-items:center;justify-content:center;transform:rotate(${nav.heading}deg)"><svg viewBox="0 0 24 24" width="26" height="26" fill="#2B7CD3" stroke="#fff" stroke-width="1.5"><path d="M12 2 L19 21 L12 16 L5 21 Z"/></svg></div>`, iconSize: [30, 30], iconAnchor: [15, 15] });
  if (nav.arrow) nav.arrow.setLatLng([S.loc.lat, S.loc.lng]).setIcon(icon);
  else nav.arrow = L.marker([S.loc.lat, S.loc.lng], { icon, interactive: false }).addTo(map);
}
function updateProgress() {
  if (!nav.coords.length || !nav.line) return;
  const u = L.latLng(S.loc.lat, S.loc.lng);
  const start = Math.max(0, nav.idx - 5), end = Math.min(nav.coords.length - 1, nav.idx + 60);
  let minD = Infinity, best = nav.idx;
  for (let i = start; i <= end; i++) {
    const d = u.distanceTo(L.latLng(nav.coords[i][1], nav.coords[i][0]));
    if (d < minD) { minD = d; best = i; }
  }
  nav.idx = Math.max(nav.idx, best); // forward-only: progress never goes back (spec)
  if (minD > REROUTE_DIST_M) {
    if (!nav.offSince) { nav.offSince = Date.now(); toast(t.navOffRoute, 2500); }
    else if (Date.now() - nav.offSince > 4000) { nav.offSince = 0; reroute(); }
  } else nav.offSince = 0;
  nav.done?.setLatLngs(nav.coords.slice(0, nav.idx + 1).map(c => [c[1], c[0]]));
  nav.line?.setLatLngs(nav.coords.slice(nav.idx).map(c => [c[1], c[0]]));
  let remM = 0;
  for (let i = nav.idx; i < nav.coords.length - 1; i++)
    remM += L.latLng(nav.coords[i][1], nav.coords[i][0]).distanceTo(L.latLng(nav.coords[i + 1][1], nav.coords[i + 1][0]));
  $('nav-dist').textContent = fmtDist(remM / 1000, curLang);
  $('nav-time').textContent = `~${Math.max(1, Math.ceil(remM / 1000 / 40 * 60))} ${t.minUnit}`;
  map.panTo([S.loc.lat, S.loc.lng], { animate: true, duration: .6, noMoveStart: true });
  if (remM < 60) { toast(t.navArrived, 4000); stopNavigation(true); }
}
function clearRoute() {
  if (nav.dest) map.removeLayer(nav.dest);
  if (nav.line) map.removeLayer(nav.line);
  if (nav.done) map.removeLayer(nav.done);
  if (nav.arrow) map.removeLayer(nav.arrow);
  nav.line = nav.done = nav.dest = nav.arrow = null;
}
export function stopNavigation(silent = false) {
  if (nav.watchId !== null) { navigator.geolocation.clearWatch(nav.watchId); nav.watchId = null; }
  clearRoute(); nav.coords = [];
  $('nav-hud').hidden = true;
  if (!silent) toast(t.navStopped);
  setTimeout(() => map?.invalidateSize(), 250);
}

/* mini map for the store form */
let modalMap = null, modalMarker = null;
export function initModalMap(lat, lng, onMove) {
  setTimeout(() => {
    if (modalMap) { modalMap.remove(); modalMap = null; }
    modalMap = L.map('modal-map').setView([lat, lng], 15);
    L.tileLayer(TILE_LAYERS.streets.url, { maxZoom: 19, noWrap: true }).addTo(modalMap);
    const icon = L.divIcon({ className: '', html: '<div style="width:28px;height:28px;border-radius:50%;background:#EB5B38;border:3px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,.3);cursor:grab"></div>', iconSize: [28, 28], iconAnchor: [14, 14] });
    modalMarker = L.marker([lat, lng], { draggable: true, icon }).addTo(modalMap);
    modalMarker.on('dragend', e => { const ll = e.target.getLatLng(); onMove(ll.lat, ll.lng); });
    modalMap.on('click', e => { modalMarker.setLatLng(e.latlng); onMove(e.latlng.lat, e.latlng.lng); });
    modalMap.invalidateSize();
  }, 180);
}

export function initMapEvents() {
  $('btn-locate').addEventListener('click', () => requestLocation());
  $('btn-layers').addEventListener('click', () => { $('layers-pop').hidden = !$('layers-pop').hidden; });
  document.querySelectorAll('.layer-opt').forEach(b => b.addEventListener('click', () => { setLayer(b.dataset.layer); $('layers-pop').hidden = true; }));
  $('loc-banner-retry').addEventListener('click', () => requestLocation());
  $('loc-banner-manual').addEventListener('click', () => emit('loc:help'));
  $('btn-nav-stop').addEventListener('click', () => stopNavigation());
  on('stores:changed', renderPins);
  on('loc:changed', renderPins);
  on('filters:changed', renderPins);
}
export { CITIES, FALLBACK_POS };
