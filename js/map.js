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
let nav = { watchId: null, line: null, done: null, dest: null, arrow: null, arrowEl: null, coords: [], latlngs: [], cumM: [], totalM: 0, idx: 0, last: 0, lastFix: null, offSince: 0, offCount: 0, lastReroute: 0, rerouting: false, heading: null, destStoreId: null };

export const getMap = () => map;

function makeTileLayer(cfg) {
  const layer = L.tileLayer(cfg.url, {
    attribution: cfg.attribution, noWrap: true,
    maxZoom: 20, maxNativeZoom: cfg.maxNativeZoom ?? 19,
    updateWhenIdle: true, updateWhenZooming: false, keepBuffer: 3
  });
  // one-shot fallback: if the primary CDN errors on a tile, serve the
  // layer's fallback source at a zoom it actually has (coords scaled down).
  layer.on('tileerror', e => {
    const img = e.tile;
    if (!img || img.dataset.fb || !cfg.fallback) return;
    img.dataset.fb = '1';
    const c = e.coords;
    const z2 = Math.min(c.z, cfg.fallback.maxZ);
    const s = 2 ** (c.z - z2);
    const x2 = Math.floor(c.x / s), y2 = Math.floor(c.y / s);
    img.src = cfg.fallback.url.replace('{z}', z2).replace('{x}', x2).replace('{y}', y2);
  });
  return layer;
}

/* Attribution pill: license text must stay visible, but as a tiny
   semi-transparent pill that never covers pins, controls or cards
   (Lotfi, 16 Dec 2026). Tap expands the full attribution. */
const ATTR_SHORT = { streets: '© OpenStreetMap', esriStreets: '© Esri · OSM', satellite: '© Esri' };
function addAttrPill(mapInstance, containerEl) {
  const pill = document.createElement('button');
  pill.type = 'button'; pill.className = 'attr-pill';
  pill.setAttribute('aria-label', 'Map attribution');
  const paint = () => {
    const cfg = TILE_LAYERS[currentLayer] || TILE_LAYERS.streets;
    pill.innerHTML = pill.classList.contains('open')
      ? `ⓘ <span class="attr-full">${cfg.attribution}</span>`
      : `ⓘ ${ATTR_SHORT[currentLayer] || '©'}`;
  };
  pill.addEventListener('click', e => { e.stopPropagation(); pill.classList.toggle('open'); paint(); });
  containerEl.appendChild(pill);
  paint();
  return paint;
}
let paintAttr = null;

export function initMap() {
  if (map) { setTimeout(() => map.invalidateSize(), 200); return; }
  map = L.map('map', {
    zoomControl: false, preferCanvas: true, attributionControl: false,
    minZoom: 5, maxZoom: 20, worldCopyJump: false,
    zoomAnimation: true, fadeAnimation: true, markerZoomAnimation: true,
    maxBounds: [[15, -12], [40, 35]], maxBoundsViscosity: 0.6
  }).setView([S.loc.lat, S.loc.lng], 12);
  paintAttr = addAttrPill(map, $('map'));
  for (const [k, cfg] of Object.entries(TILE_LAYERS)) {
    baseLayers[k] = makeTileLayer(cfg);
  }
  baseLayers.streets.addTo(map);
  map.on('zoomend', () => renderPins());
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
  paintAttr?.();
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
  const visible = Object.entries(S.stores).filter(([id, s]) => s.location?.lat && storeVisible(id));
  const zoom = map.getZoom();
  const addPin = (id, s) => {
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
  };
  if (zoom >= 14 || visible.length <= 8) {
    visible.forEach(([id, s]) => addPin(id, s));
  } else {
    // lightweight grid clustering (world-class pattern): group pins sharing a
    // 72px screen cell; tapping a cluster flies in two zoom levels.
    const cells = new Map();
    for (const [id, s] of visible) {
      const pt = map.latLngToContainerPoint([s.location.lat, s.location.lng]);
      const key = `${Math.floor(pt.x / 72)}:${Math.floor(pt.y / 72)}`;
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push([id, s]);
    }
    for (const [key, group] of cells) {
      if (group.length === 1) { addPin(group[0][0], group[0][1]); continue; }
      const lat = group.reduce((a, [, s]) => a + s.location.lat, 0) / group.length;
      const lng = group.reduce((a, [, s]) => a + s.location.lng, 0) / group.length;
      const m = L.marker([lat, lng], {
        icon: L.divIcon({
          className: '',
          html: `<div class="pin-cluster">${group.length}</div>`,
          iconSize: [44, 44], iconAnchor: [22, 22]
        })
      }).addTo(map);
      m.on('click', () => map.flyTo([lat, lng], Math.min(20, map.getZoom() + 2), { animate: true, duration: 0.7 }));
      markers['cluster:' + key] = m;
    }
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

/* ── Navigation (OSRM) — directional, forward-only, auto-reroute >30m (spec) ──
   Performance pass (16 Dec 2026 live feedback: route lag): geometry is
   simplified once (~5 m tolerance, far below the 30 m off-route threshold),
   cumulative distances are precomputed so each GPS tick is O(window) with no
   full-route rescans or array rebuilds, polylines update only when progress
   actually advances, the map pans only when the user nears the viewport edge,
   and reroutes are debounced (sustained off-route + accuracy gate + min
   interval) so GPS jitter cannot cause recompute storms. */
async function fetchRoute(toLat, toLng) {
  const url = `https://router.project-osrm.org/route/v1/driving/${S.loc.lng},${S.loc.lat};${toLng},${toLat}?overview=full&geometries=geojson&steps=false`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12000);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    return data.routes?.[0] || null;
  } finally { clearTimeout(timer); }
}
// Douglas–Peucker in metres (equirectangular approximation — fine at city scale)
function simplifyCoords(coords, tolM = 5) {
  if (coords.length < 3) return coords;
  const lat0 = coords[0][1] * Math.PI / 180;
  const mx = 111320 * Math.cos(lat0), my = 110540;
  const pts = coords.map(c => [c[0] * mx, c[1] * my]);
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let maxD = 0, maxI = -1;
    const [ax, ay] = pts[a], [bx, by] = pts[b];
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy || 1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = pts[i];
      const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
      const ex = ax + t * dx - px, ey = ay + t * dy - py;
      const d = Math.hypot(ex, ey);
      if (d > maxD) { maxD = d; maxI = i; }
    }
    if (maxD > tolM && maxI > 0) { keep[maxI] = 1; stack.push([a, maxI], [maxI, b]); }
  }
  return coords.filter((_, i) => keep[i]);
}
function drawRoute(route, store) {
  nav.coords = simplifyCoords(route.geometry.coordinates, 5);
  nav.latlngs = nav.coords.map(c => [c[1], c[0]]);
  nav.cumM = [0];
  for (let i = 1; i < nav.latlngs.length; i++)
    nav.cumM.push(nav.cumM[i - 1] + L.latLng(nav.latlngs[i - 1]).distanceTo(L.latLng(nav.latlngs[i])));
  nav.totalM = nav.cumM[nav.cumM.length - 1] || route.distance || 0;
  nav.idx = 0; nav.offSince = 0; nav.offCount = 0; nav.rerouting = false; nav.lastFix = null;
  clearRoute();
  nav.line = L.polyline(nav.latlngs, { color: '#EB5B38', weight: 6, opacity: .92, lineCap: 'round', lineJoin: 'round' }).addTo(map);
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
  if (Date.now() - nav.lastReroute < 12000) return; // min interval: no recompute storms
  nav.rerouting = true;
  nav.lastReroute = Date.now();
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
      if (now - nav.last < 1200) return;
      const lat = pos.coords.latitude, lng = pos.coords.longitude;
      const movedM = nav.lastFix ? calcDist(nav.lastFix.lat, nav.lastFix.lng, lat, lng) * 1000 : Infinity;
      const headingChanged = pos.coords.heading != null && !isNaN(pos.coords.heading) &&
        (nav.heading == null || Math.abs(((pos.coords.heading - nav.heading + 540) % 360) - 180) > 12);
      if (movedM < 4 && !headingChanged) return; // stationary jitter: skip the tick
      const prev = nav.lastFix || { lat: S.loc.lat, lng: S.loc.lng };
      nav.last = now;
      nav.lastFix = { lat, lng, accuracy: pos.coords.accuracy ?? null };
      S.loc.lat = lat; S.loc.lng = lng; S.loc.state = 'granted'; S.loc.accuracy = pos.coords.accuracy;
      // heading: GPS heading when moving, else bearing from last fix
      if (pos.coords.heading != null && !isNaN(pos.coords.heading)) nav.heading = pos.coords.heading;
      else if (movedM > 3 && movedM !== Infinity) nav.heading = bearing(prev, S.loc);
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
  if (!nav.arrow) {
    const icon = L.divIcon({ className: '', html: `<div class="nav-arrow-rot" style="width:30px;height:30px;display:flex;align-items:center;justify-content:center;will-change:transform"><svg viewBox="0 0 24 24" width="26" height="26" fill="#2B7CD3" stroke="#fff" stroke-width="1.5"><path d="M12 2 L19 21 L12 16 L5 21 Z"/></svg></div>`, iconSize: [30, 30], iconAnchor: [15, 15] });
    nav.arrow = L.marker([S.loc.lat, S.loc.lng], { icon, interactive: false }).addTo(map);
    nav.arrowEl = nav.arrow.getElement()?.querySelector('.nav-arrow-rot') || null;
  } else {
    nav.arrow.setLatLng([S.loc.lat, S.loc.lng]);
    if (!nav.arrowEl) nav.arrowEl = nav.arrow.getElement()?.querySelector('.nav-arrow-rot') || null;
  }
  // rotate the existing node (transform only) instead of rebuilding the icon per tick
  if (nav.arrowEl) nav.arrowEl.style.transform = `rotate(${nav.heading}deg)`;
}
function updateProgress() {
  if (!nav.coords.length || !nav.line) return;
  const u = L.latLng(S.loc.lat, S.loc.lng);
  const start = Math.max(0, nav.idx - 5), end = Math.min(nav.coords.length - 1, nav.idx + 60);
  let minD = Infinity, best = nav.idx;
  for (let i = start; i <= end; i++) {
    const d = u.distanceTo(L.latLng(nav.latlngs[i]));
    if (d < minD) { minD = d; best = i; }
  }
  const prevIdx = nav.idx;
  nav.idx = Math.max(nav.idx, best); // forward-only: progress never goes back (spec)
  const accurate = nav.lastFix?.accuracy == null || nav.lastFix.accuracy <= 50;
  if (minD > REROUTE_DIST_M && accurate) {
    nav.offCount++;
    if (!nav.offSince) { nav.offSince = Date.now(); toast(t.navOffRoute, 2500); }
    else if (Date.now() - nav.offSince > 4000 && nav.offCount >= 2) { nav.offSince = 0; nav.offCount = 0; reroute(); }
  } else if (minD <= REROUTE_DIST_M) { nav.offSince = 0; nav.offCount = 0; }
  if (nav.idx !== prevIdx) {
    nav.done?.setLatLngs(nav.latlngs.slice(0, nav.idx + 1));
    nav.line?.setLatLngs(nav.latlngs.slice(nav.idx));
  }
  const remM = Math.max(0, nav.totalM - (nav.cumM[nav.idx] || 0));
  $('nav-dist').textContent = fmtDist(remM / 1000, curLang);
  $('nav-time').textContent = `~${Math.max(1, Math.ceil(remM / 1000 / 40 * 60))} ${t.minUnit}`;
  // pan only when the user nears the viewport edge (avoids per-tick tile churn)
  const pt = map.latLngToContainerPoint(u), size = map.getSize();
  if (pt.x < size.x * 0.22 || pt.x > size.x * 0.78 || pt.y < size.y * 0.22 || pt.y > size.y * 0.78)
    map.panTo([S.loc.lat, S.loc.lng], { animate: true, duration: .5, noMoveStart: true });
  if (remM < 60) { toast(t.navArrived, 4000); stopNavigation(true); }
}
function clearRoute() {
  if (nav.dest) map.removeLayer(nav.dest);
  if (nav.line) map.removeLayer(nav.line);
  if (nav.done) map.removeLayer(nav.done);
  if (nav.arrow) map.removeLayer(nav.arrow);
  nav.line = nav.done = nav.dest = nav.arrow = nav.arrowEl = null;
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
    modalMap = L.map('modal-map', { maxZoom: 20, attributionControl: false, zoomControl: false }).setView([lat, lng], 15);
    makeTileLayer(TILE_LAYERS.streets).addTo(modalMap);
    L.control.zoom({ position: 'topright' }).addTo(modalMap);
    addAttrPill(modalMap, $('modal-map'));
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
