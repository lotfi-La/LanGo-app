// LanGo v2 — map, geolocation state machine, navigation
// Audit fixes: initial framing fits the stores (v1 opened on Algiers street zoom
// with all stores off-screen); zoom controls visible & reachable; distances are
// never presented as real when location is a fallback.
import { TILE_LAYERS, FALLBACK_POS, CITIES, REROUTE_DIST_M } from './config.js';
import { S, emit, on, storeIsOpen, storeThumb, tierOf, tierActive } from './state.js';
import { $, esc, calcDist, fmtDist, toast, safeImg, boundsContain } from './utils.js';
import { openSheet, closeSheet } from './ui.js';
import { pinDrop } from './motion.js';
import { t, curLang } from './i18n.js';
import { storeVisible, matchedProductsFor, storeVerified } from './stores.js';
import { icon } from './icons.js';

let map = null, markers = {}, userMarker = null, accCircle = null;
/* Diff-based pin rendering (round 19 flicker fix): markers live in
   one persistent layer group and are pooled by key. A render only
   creates/removes markers whose membership changed and only calls
   setIcon when the icon content actually changed — an unchanged
   photo-pin <img> is never recreated, so base64 thumbs never
   re-decode mid-pan. Cluster membership recomputes on
   moveend/zoomend (debounced), never during move. */
let pinLayer = null;
const pinPool = new Map(); // key -> {marker, iconKey, lat, lng}
let spiderKey = '';
let pinRenderTimer = null;
let baseLayers = {}, currentLayer = 'streets';
let fittedOnce = false;
/* Last fit request (points + mode) so tab switches / resizes / panel
   transitions can re-apply the exact same framing once the container has
   settled — the round-10 grey-void defect came from fitting against a
   stale Leaflet size and never re-fitting. Cleared when the user takes
   manual control of the view (drag, fly-to, navigation, GPS fly). */
let lastFit = null; // { pts: [[lat,lng],…] }
let settleTimers = [];
let userMoved = false;
let lastMapSize = null;
let nav = { watchId: null, line: null, done: null, dest: null, arrow: null, arrowEl: null, coords: [], latlngs: [], cumM: [], totalM: 0, idx: 0, last: 0, lastFix: null, offSince: 0, offCount: 0, lastReroute: 0, rerouting: false, heading: null, destStoreId: null };

export const getMap = () => map;

/* Tile resilience (round 12 — Lotfi's grey map after «Bifa» search):
   a tile that errors is retried up to 3× with backoff (400/1200/3000ms,
   cache-busted), then served from the layer's fallback source. If the
   streets (OSM) source keeps failing (≥6 errors in 5s), the whole
   layer auto-swaps to Esri streets once — no grey void, no loop. A
   small «جارٍ تحميل الخريطة…» pill shows while tiles load. */
let tileErrTimes = [];
let tileAutoSwapped = false;
function noteTileError() {
  const now = Date.now();
  tileErrTimes = tileErrTimes.filter(ts => now - ts < 5000);
  tileErrTimes.push(now);
  if (tileErrTimes.length >= 6 && currentLayer === 'streets' && !tileAutoSwapped && map) {
    tileAutoSwapped = true;
    setLayer('esriStreets');
  }
}
function makeTileLayer(cfg) {
  const layer = L.tileLayer(cfg.url, {
    // Round 17: tiles wrap with the world (worldCopyJump) so panning
    // past the antimeridian is seamless instead of hitting a grey wall.
    attribution: cfg.attribution, noWrap: false,
    maxZoom: 20, maxNativeZoom: cfg.maxNativeZoom ?? 19,
    updateWhenIdle: true, updateWhenZooming: false, keepBuffer: 3
  });
  layer.on('tileerror', e => {
    const img = e.tile;
    if (!img) return;
    noteTileError();
    const tries = Number(img.dataset.retry || 0);
    const c = e.coords;
    // Wrapped copies report x outside [0, 2^z): normalize before building URLs.
    const n = 2 ** c.z;
    const wx = ((c.x % n) + n) % n, wy = Math.max(0, Math.min(n - 1, c.y));
    if (tries < 3) {
      img.dataset.retry = String(tries + 1);
      const base = cfg.url.replace('{z}', c.z).replace('{x}', wx).replace('{y}', wy);
      setTimeout(() => { if (img.isConnected) img.src = `${base}${base.includes('?') ? '&' : '?'}r=${tries + 1}`; }, [400, 1200, 3000][tries]);
      return;
    }
    if (img.dataset.fb || !cfg.fallback) return;
    img.dataset.fb = '1';
    const z2 = Math.min(c.z, cfg.fallback.maxZ);
    const s = 2 ** (c.z - z2);
    const x2 = Math.floor(wx / s), y2 = Math.floor(wy / s);
    img.src = cfg.fallback.url.replace('{z}', z2).replace('{x}', x2).replace('{y}', y2);
  });
  return layer;
}
function tilesLoadedCount() {
  return [...document.querySelectorAll('#map .leaflet-tile')].filter(i => i.complete && i.naturalWidth > 0).length;
}
function showMapLoading(on) {
  const el = $('map-loading');
  if (el) el.hidden = !on;
}
function wireTileLoading(layer) {
  layer.on('loading', () => showMapLoading(true));
  layer.on('load', () => showMapLoading(false));
}

/* Attribution pill: license text must stay visible, but as a tiny
   semi-transparent pill that never covers pins, controls or cards
   (Lotfi, 16 Dec 2026). Tap expands the full attribution. */
const ATTR_SHORT = { streets: '© OpenStreetMap', esriStreets: '© Esri · OSM', satellite: '© Esri' };
function addAttrPill(mapInstance, containerEl) {
  const pill = document.createElement('button');
  pill.type = 'button'; pill.className = 'attr-pill';
  pill.dataset.i18nAria = 'mapAttribution';
 pill.setAttribute('aria-label', t.mapAttribution);
  const paint = () => {
    const cfg = TILE_LAYERS[currentLayer] || TILE_LAYERS.streets;
    pill.innerHTML = pill.classList.contains('open')
      ? `${icon('info')} <span class="attr-full">${cfg.attribution}</span>`
      : `${icon('info')} ${ATTR_SHORT[currentLayer] || '©'}`;
  };
  pill.addEventListener('click', e => { e.stopPropagation(); pill.classList.toggle('open'); paint(); });
  containerEl.appendChild(pill);
  paint();
  return paint;
}
let paintAttr = null;

export function initMap() {
  // Tab switch back to the map: the container may have been display:none
  // (community screen) or newly occluded (stores side panel sliding in).
  // Re-measure, then re-apply the last framing with fresh padding.
  if (map) { refreshMapAndRefit(false); return; }
  map = L.map('map', {
    zoomControl: false, preferCanvas: true, attributionControl: false,
    // Round 17 (Lotfi: «ليش الخريطة تقاومني وحاصرتني في الجزائر»): the
    // old maxBounds box [[15,-12],[40,35]] + minZoom 5 confined panning
    // to Algeria/Africa/Spain. The map is worldwide now: z2 shows the
    // whole world, panning wraps seamlessly (worldCopyJump), and the
    // only bound is the world itself. Initial framing still fits the
    // loaded region's stores.
    minZoom: 2, maxZoom: 20, worldCopyJump: true,
    zoomAnimation: true, fadeAnimation: true, markerZoomAnimation: true,
    maxBounds: [[-85, -180], [85, 180]], maxBoundsViscosity: 1.0
  }).setView([S.loc.lat, S.loc.lng], 12);
  paintAttr = addAttrPill(map, $('map'));
  for (const [k, cfg] of Object.entries(TILE_LAYERS)) {
    baseLayers[k] = makeTileLayer(cfg);
    wireTileLoading(baseLayers[k]);
  }
  baseLayers.streets.addTo(map);
  pinLayer = L.layerGroup().addTo(map);
  map.on('zoomend', () => { scheduleRenderPins(); emit('map:moved'); });
  map.on('moveend', () => { scheduleRenderPins(); emit('map:moved'); });
  map.on('click', () => { if (spiderfyState) { spiderfyState = null; renderPins(); } });
  // A manual drag takes ownership of the view: pending settle refits and
  // resize refits must not yank the map back.
  map.on('dragstart', () => { userMoved = true; cancelSettle(); });
  L.control.zoom({ position: 'bottomright' }).addTo(map);
  // Round 26 (Lotfi): no scale control — «300 m» chrome removed.
  // The attribution pill stays (ODbL) but shrinks to a whisper.
  // Container resizes Leaflet cannot see by itself: mobile keyboard
  // (visualViewport), rotation, browser chrome show/hide. Re-measure and
  // re-frame; without this the tile pane keeps the old size (grey void).
  let resizeT = null;
  const onResize = () => {
    clearTimeout(resizeT);
    resizeT = setTimeout(() => {
      if (!map) return;
      const size = map.getContainer().getBoundingClientRect();
      const key = `${Math.round(size.width)}x${Math.round(size.height)}`;
      map.invalidateSize({ pan: false });
      if (key !== lastMapSize) { lastMapSize = key; if (lastFit && !userMoved) applyFit(lastFit.pts, false); }
    }, 150);
  };
  window.addEventListener('resize', onResize);
  window.addEventListener('orientationchange', onResize);
  window.visualViewport?.addEventListener('resize', onResize);
  setTimeout(() => map.invalidateSize(), 250);
  renderPins();
  fitStores(false);
  emit('map:ready'); // stores.js runs the initial viewport load + framing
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

/* Padding that matches what actually covers the map right now: the
   floating header card (grows when filter chips appear), the pill nav,
   the navigation HUD while navigating, and the stores side panel (a
   bottom sheet on mobile, a side card on desktop). Measured from live
   DOM rects so framing never hides pins under chrome. */
function mapViewportPadding() {
  const c = map.getContainer().getBoundingClientRect();
  // Lateral base 72: pin elements (bubble + label) extend ~65px from the
  // anchor point, so 16px padding clipped labels at the screen edge.
  let top = 140, bottom = 90, left = 72, right = 72;
  // Whole floating header (card + loc/offline banners + recent-search
  // chips all live inside it), not just the card.
  const header = document.querySelector('.float-header')?.getBoundingClientRect();
  if (header && header.height) top = Math.max(60, header.bottom - c.top + 12);
  const pill = $('pill-nav')?.getBoundingClientRect();
  if (pill && pill.height) bottom = Math.max(bottom, c.bottom - pill.top + 12);
  const hud = $('nav-hud');
  if (hud && !hud.hidden) {
    const r = hud.getBoundingClientRect();
    if (r.height) bottom = Math.max(bottom, c.bottom - r.top + 12);
  }
  const panel = $('side-panel');
  if (panel) {
    const r = panel.getBoundingClientRect();
    const overlaps = r.width > 0 && r.height > 0 && r.left < c.right && r.right > c.left && r.top < c.bottom && r.bottom > c.top
      && getComputedStyle(panel).visibility !== 'hidden';
    if (overlaps) {
      if (r.width < c.width * 0.62 && r.height > c.height * 0.6) {
        // desktop side card: pad the side it sits on (RTL-aware via rects)
        if ((r.left + r.right) / 2 < (c.left + c.right) / 2) left = Math.max(left, r.right - c.left + 12);
        else right = Math.max(right, c.right - r.left + 12);
      } else {
        bottom = Math.max(bottom, c.bottom - r.top + 12);
      }
    }
  }
  // Keep a usable window even when chrome covers most of the screen:
  // shrink bottom first, then top, but never below 60px of clear height.
  const maxPad = Math.max(60, c.height - 60);
  if (top + bottom > maxPad) { bottom = Math.max(40, maxPad - top); if (top + bottom > maxPad) top = Math.max(40, maxPad - bottom); }
  return { paddingTopLeft: [left, top], paddingBottomRight: [right, bottom] };
}
function cancelSettle() { settleTimers.forEach(clearTimeout); settleTimers = []; }
/* Re-apply the current fit once the container has settled (tab switch,
   panel slide, keyboard). Timers, not rAF-only: Lotfi's phone runs with
   system animation scale 0, so anything keyed to animation frames or
   transitionend is unreliable there. */
function scheduleSettle() {
  cancelSettle();
  const settle = () => {
    if (!map || !lastFit || userMoved) return;
    map.invalidateSize({ pan: false });
    applyFit(lastFit.pts, false);
  };
  if (window.requestAnimationFrame) requestAnimationFrame(() => setTimeout(settle, 60));
  settleTimers.push(setTimeout(settle, 160));
  settleTimers.push(setTimeout(settle, 430)); // after the 350ms side-panel slide
}
/* One framing pass. Assumes Leaflet's size is current (callers
   invalidateSize first); records the request as lastFit. */
function applyFit(pts, animate) {
  if (!map || !pts.length) return;
  lastFit = { pts };
  const bounds = L.latLngBounds(pts);
  const diagM = bounds.getSouthWest().distanceTo(bounds.getNorthEast());
  if (pts.length === 1 || diagM < 60) {
    // One store, or several at (nearly) the same spot: street-level view
    // on the point itself — never a far-away leftover centre. Fit a small
    // box around the point (instead of a centred flyTo) so the dynamic
    // padding keeps the pin clear of the header / side panel.
    const c = bounds.getCenter();
    const box = L.latLngBounds([c.lat - 0.0012, c.lng - 0.0012], [c.lat + 0.0012, c.lng + 0.0012]);
    // Cap at 17: street tiles are guaranteed at that zoom, so a single
    // matched pin lands with streets visible (round 12).
    map.fitBounds(box, { animate, maxZoom: 17, ...mapViewportPadding() });
    return;
  }
  map.fitBounds(bounds.pad(0.08), { animate, maxZoom: 17, ...mapViewportPadding() });
}
function fitPoints(pts, animate = true) {
  if (!map || !pts.length) return;
  userMoved = false;
  lastFit = { pts }; // remembered even if the container is hidden right now
  const size = map.getContainer().getBoundingClientRect();
  if (!size.width || !size.height) return; // hidden screen: refreshMapAndRefit replays this on return
  map.invalidateSize({ pan: false });
  applyFit(pts, animate);
  scheduleSettle();
}
/* Re-measure the container and replay the last framing (tab switches,
   sheet closes, navigation end). Exported for stores.js search flows. */
export function refreshMapAndRefit(animate = false) {
  if (!map) return;
  map.invalidateSize({ pan: false });
  if (lastFit && !userMoved) { applyFit(lastFit.pts, animate); scheduleSettle(); }
  else scheduleSettle();
}
/* Map recovery (round 12 — «لما تخرج من دخول التاجر تختفي الخريطة»):
   EVERY return to the map view runs this automatically: re-measure,
   redraw tiles, then verify tiles actually loaded; if none did after
   ~1.5s, refit and swap the tile source. No tab-switch workaround. */
let recoverT = null;
export function recoverMap() {
  if (!map) { initMap(); return; }
  // r14 perf: let the tab transition paint first, then recover.
  requestAnimationFrame(() => recoverMapNow());
}
function recoverMapNow() {
  if (!map) return;
  // redraw() re-lays every tile and janks tab switches. Only redraw
  // when the container size actually changed or tiles are missing;
  // a plain tab return keeps its tiles.
  const before = map.getSize();
  map.invalidateSize({ pan: false });
  const after = map.getSize();
  if (before.x !== after.x || before.y !== after.y || tilesLoadedCount() === 0) {
    baseLayers[currentLayer]?.redraw();
  }
  if (lastFit && !userMoved) applyFit(lastFit.pts, false);
  scheduleSettle();
  clearTimeout(recoverT);
  recoverT = setTimeout(() => {
    if (!map) return;
    if (tilesLoadedCount() === 0) {
      map.invalidateSize({ pan: false });
      if (currentLayer === 'streets' && !tileAutoSwapped) { tileAutoSwapped = true; setLayer('esriStreets'); }
      else baseLayers[currentLayer]?.redraw();
      if (lastFit && !userMoved) applyFit(lastFit.pts, false);
      else fitStores(false);
    }
  }, 1500);
}
/* Default view (no GPS fix): frame the loaded region's stores — never a
   zoomed-out view with the stores off-screen (round-10 defect), and
   never stores from other loaded regions (round 17 viewport scope). */
export function fitStores(animate = true) {
  if (!map) return;
  const inRegion = Object.values(S.stores).filter(s => s.location?.lat && !s.suspended &&
    (!S.viewportBounds || boundsContain(S.viewportBounds, s.location.lat, s.location.lng)));
  const pool = inRegion.length ? inRegion : Object.values(S.stores).filter(s => s.location?.lat && !s.suspended);
  const pts = pool.map(s => [s.location.lat, s.location.lng]);
  if (!pts.length) return;
  // Set BEFORE fitting: fitBounds(animate:false) fires moveend
  // synchronously → renderPins → auto-fit check; setting it after
  // recursed until the stack blew (round 17).
  fittedOnce = true;
  fitPoints(pts, animate);
}
/* Frame a specific set of stores (search/filter matches). */
export function fitStoreIds(ids, animate = true) {
  if (!map) return;
  const pts = (ids || []).map(id => S.stores[id]?.location).filter(l => l?.lat).map(l => [l.lat, l.lng]);
  fitPoints(pts, animate);
}

/* Pin label collision handling (round-10 defect 13: «Mud» / «عجلات ارزو»
   labels overlapped at region zoom). Rules:
   - zoom < 13: no permanent labels (pin only; name on hover tooltip,
     tap opens the store) — except the selected store and, during
     navigation, the destination, whose labels always show.
   - zoom 13–14: labels only where they do not collide (de-overlap).
   - zoom ≥ 15: labels on, still de-overlapped by priority:
     selected > nav destination > product-match > name-match > VIP >
     open > nearest. A hidden label keeps its tooltip.
   Clustering (round 17 — Lotfi: «في مدن تكون زحمة كثير وكثير محلات جنب
   بعض»): grid clustering over the FILTERED visible set at zoom < 16
   (filters/search respected — clusters count only visible stores),
   brand count bubbles that break apart as zoom rises, individual
   photo pins at zoom ≥ 16, and spiderfy (fan-out with leader lines)
   when stores share nearly identical coordinates. The selected and
   navigation-destination pins are never clustered. Tap a cluster →
   smooth zoom to its bounds; tap again at street level → spiderfy. */
let spiderfyState = null; // {ids, center:[lat,lng], zoom}
let spiderLines = [];
const clusterSize = n => n < 10 ? 40 : n < 50 ? 48 : n < 200 ? 56 : 64;
let labelCtx = null;
function labelWidthPx(name) {
  if (!labelCtx) labelCtx = document.createElement('canvas').getContext('2d');
  labelCtx.font = '800 9.5px system-ui, sans-serif';
  return Math.min(120, Math.max(28, labelCtx.measureText(name).width + 16));
}
function decideLabels(visible, zoom, navDestId) {
  const show = new Set();
  const q = S.filters.q;
  const prio = ([id, s]) => {
    let p = 0;
    if (id === S.selectedStoreId) p += 1000;
    if (id === navDestId) p += 900;
    if (q) p += matchedProductsFor(id, q).length ? 500 : 400;
    if (s.isVip || s.founder) p += 200;
    if (storeIsOpen(s)) p += 50;
    const d = distTo(s);
    if (d != null) p += Math.max(0, 40 - d);
    return p;
  };
  const forced = ([id]) => id === S.selectedStoreId || id === navDestId;
  const candidates = visible.filter(e => forced(e) || zoom >= 13)
    .sort((a, b) => prio(b) - prio(a));
  const boxes = [];
  for (const [id, s] of candidates) {
    const pt = map.latLngToContainerPoint([s.location.lat, s.location.lng]);
    const w = labelWidthPx(s.name);
    const box = { x1: pt.x - w / 2 - 2, x2: pt.x + w / 2 + 2, y1: pt.y - 22, y2: pt.y };
    const hit = boxes.some(b => box.x1 < b.x2 && box.x2 > b.x1 && box.y1 < b.y2 && box.y2 > b.y1);
    if (hit && !forced([id, s])) continue;
    boxes.push(box); show.add(id);
  }
  return show;
}
export function scheduleRenderPins() {
  if (pinRenderTimer) return;
  pinRenderTimer = setTimeout(() => { pinRenderTimer = null; renderPins(); }, 120);
}
function pinIconFor(id, s, withLabel, zoom) {
  const open = storeIsOpen(s), sel = id === S.selectedStoreId;
  const cls = sel ? 'selected' : open ? 'open' : 'closed';
  const cover = storeThumb(s);
  const founder = tierActive(s) && tierOf(s) === 'founder';
  const verified = storeVerified(id);
  const bubbleInner = cover
    ? `<img class="pin-photo" src="${esc(cover)}" alt="" loading="lazy" decoding="async">`
    : icon('store');
  const verifiedMark = verified ? `<span class="pin-verified" title="${esc(t.verifiedMerchant)}">${icon('badge-check')}</span>` : '';
  const bubbleCls = `pin-bubble ${cls}${founder ? ' pin-founder' : ''}`;
  const html = withLabel
    ? `<div class="map-pin" data-pin-store="${esc(id)}"><div class="${esc(bubbleCls)}">${bubbleInner}</div>${verifiedMark}<div class="pin-tip ${esc(cls)}"></div><div class="pin-label ${esc(cls)}">${esc(s.name)}</div></div>`
    : `<div class="map-pin" data-pin-store="${esc(id)}"><div class="${esc(bubbleCls)}">${bubbleInner}</div>${verifiedMark}<div class="pin-tip ${esc(cls)}"></div></div>`;
  const size = founder ? [54, 57] : [44, 47];
  const iconKey = [cls, withLabel ? s.name : '', cover ? cover.slice(0, 32) + cover.slice(-32) + cover.length : '', verified, founder, curLang].join('|');
  return {
    iconKey,
    icon: L.divIcon({
      className: '',
      html,
      iconSize: withLabel ? [130, 72] : size,
      iconAnchor: withLabel ? [65, 72] : [size[0] / 2, size[1]]
    })
  };
}
export function renderPins() {
  if (!map || !pinLayer) return;
  const zoom = map.getZoom();
  const navDestId = (nav.coords.length && nav.destStoreId) ? nav.destStoreId : null;
  const pinned = id => id === S.selectedStoreId || id === navDestId;
  const visibleMap = new Map(Object.entries(S.stores).filter(([id, s]) => s.location?.lat && storeVisible(id)));
  for (const id of [S.selectedStoreId, navDestId]) {
    const s = id && S.stores[id];
    if (s?.location?.lat && !s.suspended && !visibleMap.has(id)) visibleMap.set(id, s);
  }
  const visible = [...visibleMap.entries()];
  if (spiderfyState && spiderfyState.zoom !== zoom) spiderfyState = null;
  const spiderIds = new Set(spiderfyState ? spiderfyState.ids.filter(id => visibleMap.has(id)) : []);
  if (spiderfyState && spiderIds.size < 2) spiderfyState = null;

  /* Grid clustering (O(n), screen-space cells). Below z16 cells are
     64px; at z16+ only near-identical points (<28px) group. */
  const cellPx = zoom >= 16 ? 28 : 64;
  const singles = [];
  const cells = new Map();
  for (const [id, s] of visible) {
    if (pinned(id) || spiderIds.has(id)) { singles.push([id, s]); continue; }
    const pt = map.latLngToContainerPoint([s.location.lat, s.location.lng]);
    const key = `${Math.floor(pt.x / cellPx)}:${Math.floor(pt.y / cellPx)}`;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push([id, s]);
  }
  const clusters = [];
  for (const group of cells.values()) {
    if (group.length === 1) singles.push(group[0]);
    else clusters.push(group);
  }
  const labelIds = decideLabels(singles, zoom, navDestId);

  // Desired pin set: key -> {lat, lng, iconKey, makeIcon, zOff, onClick, storeId?}
  const desired = new Map();
  const addDesired = (id, s, latlng = null) => {
    const { iconKey, icon: ic } = pinIconFor(id, s, labelIds.has(id), zoom);
    const sel = id === S.selectedStoreId;
    desired.set(`s:${id}`, {
      lat: latlng ? latlng.lat : s.location.lat,
      lng: latlng ? latlng.lng : s.location.lng,
      iconKey, icon: ic,
      zOff: sel ? 1000 : id === navDestId ? 900 : tierActive(s) ? 200 : 0,
      storeId: id,
      tooltip: labelIds.has(id) ? null : s.name,
      onClick: () => emit('store:open', id)
    });
  };
  singles.forEach(([id, s]) => { if (!spiderIds.has(id)) addDesired(id, s); });

  for (const group of clusters) {
    const n = group.length;
    const lat = group.reduce((a, [, s]) => a + s.location.lat, 0) / n;
    const lng = group.reduce((a, [, s]) => a + s.location.lng, 0) / n;
    const size = clusterSize(n);
    const memberIds = group.map(([id]) => id).sort();
    const key = `c:${memberIds.join(',')}`;
    desired.set(key, {
      lat, lng,
      iconKey: `cluster|${n}|${size}`,
      icon: L.divIcon({
        className: '',
        html: `<div class="pin-cluster" style="width:${esc(size)}px;height:${esc(size)}px" data-cluster-count="${esc(n)}">${n}</div>`,
        iconSize: [size, size], iconAnchor: [size / 2, size / 2]
      }),
      zOff: 500,
      onClick: () => {
        const bounds = L.latLngBounds(group.map(([, s]) => [s.location.lat, s.location.lng]));
        const diagM = bounds.getSouthWest().distanceTo(bounds.getNorthEast());
        if (diagM < 25 || map.getZoom() >= 17) {
          spiderfyState = { ids: group.map(([id]) => id), center: [lat, lng], zoom: map.getZoom() };
          renderPins();
          return;
        }
        spiderfyState = null;
        cancelSettle(); lastFit = null;
        map.flyToBounds(bounds.pad(0.18), { animate: true, duration: 0.7, maxZoom: 17, ...mapViewportPadding() });
      }
    });
  }

  /* Spiderfy: fan grouped pins around their shared point. Leader
     lines rebuild only when the spider set/zoom/centre changes. */
  if (spiderfyState) {
    const ids = [...spiderIds];
    const center = L.latLng(spiderfyState.center);
    const cPt = map.latLngToContainerPoint(center);
    const newSpiderKey = `${ids.join(',')}|${zoom}|${spiderfyState.center.join(',')}`;
    if (newSpiderKey !== spiderKey) {
      spiderKey = newSpiderKey;
      spiderLines.forEach(l => pinLayer.removeLayer(l));
      spiderLines = [];
      ids.forEach((id, i) => {
        const ang = (i / ids.length) * Math.PI * 2 - Math.PI / 2;
        const radius = 46 + (ids.length > 8 ? (i % 2) * 26 : 0);
        const pt = L.point(cPt.x + Math.cos(ang) * radius, cPt.y + Math.sin(ang) * radius);
        const ll = map.containerPointToLatLng(pt);
        const line = L.polyline([center, ll], { color: '#C94727', weight: 2, opacity: 0.75, dashArray: '3 4', interactive: false });
        line.addTo(pinLayer);
        spiderLines.push(line);
      });
    }
    ids.forEach((id, i) => {
      const ang = (i / ids.length) * Math.PI * 2 - Math.PI / 2;
      const radius = 46 + (ids.length > 8 ? (i % 2) * 26 : 0);
      const pt = L.point(cPt.x + Math.cos(ang) * radius, cPt.y + Math.sin(ang) * radius);
      addDesired(id, S.stores[id], map.containerPointToLatLng(pt));
    });
  } else if (spiderKey) {
    spiderKey = '';
    spiderLines.forEach(l => pinLayer.removeLayer(l));
    spiderLines = [];
  }

  // Diff-apply: reuse pooled markers; touch the DOM only on change.
  const newKeys = [];
  for (const [key, d] of desired) {
    const pooled = pinPool.get(key);
    if (!pooled) {
      const m = L.marker([d.lat, d.lng], { zIndexOffset: d.zOff, icon: d.icon });
      m.on('click', () => pinPool.get(key)?.onClick?.());
      if (d.tooltip) m.bindTooltip(esc(d.tooltip), { direction: 'bottom', offset: [0, 2], opacity: 0.95 });
      m.addTo(pinLayer);
      pinPool.set(key, { marker: m, iconKey: d.iconKey, lat: d.lat, lng: d.lng, onClick: d.onClick, tooltip: d.tooltip });
      newKeys.push(key);
    } else {
      pooled.onClick = d.onClick;
      if (pooled.lat !== d.lat || pooled.lng !== d.lng) {
        pooled.marker.setLatLng([d.lat, d.lng]);
        pooled.lat = d.lat; pooled.lng = d.lng;
      }
      if (pooled.iconKey !== d.iconKey) {
        pooled.marker.setIcon(d.icon);
        pooled.iconKey = d.iconKey;
      }
      if (pooled.tooltip !== d.tooltip) {
        pooled.marker.unbindTooltip();
        if (d.tooltip) pooled.marker.bindTooltip(esc(d.tooltip), { direction: 'bottom', offset: [0, 2], opacity: 0.95 });
        pooled.tooltip = d.tooltip;
      }
      pooled.marker.setZIndexOffset(d.zOff);
    }
  }
  for (const [key, pooled] of [...pinPool.entries()]) {
    if (!desired.has(key)) {
      pinLayer.removeLayer(pooled.marker);
      pinPool.delete(key);
    }
  }
  markers = {};
  for (const [key, pooled] of pinPool) markers[key.startsWith('s:') ? key.slice(2) : key] = pooled.marker;

  if (!fittedOnce) fitStores(false);
  // Pin drop for genuinely new pins only (WAAPI — shows at ×0 too).
  for (const key of newKeys) {
    pinDrop(pinPool.get(key)?.marker.getElement()?.querySelector('.map-pin'));
  }
}

export function flyToStore(id, zoom = 16) {
  const s = S.stores[id];
  if (!s?.location?.lat || !map) return;
  cancelSettle(); lastFit = null; // explicit destination wins over pending refits
  map.invalidateSize({ pan: false });
  map.flyTo([s.location.lat, s.location.lng], zoom, { animate: true, duration: 0.9 });
}

/* ── Geolocation ── */
let locatedToastShown = false;
export function requestLocation({ silent = false } = {}) {
  if (!navigator.geolocation) {
    S.loc.state = 'unavailable'; fitStores(true); updateLocUI();
    if (!silent) toast(t.gpsOff);
    return;
  }
  if (!silent) toast(t.locating);
  navigator.geolocation.getCurrentPosition(
    pos => {
      S.loc = { state: 'granted', lat: pos.coords.latitude, lng: pos.coords.longitude, label: '', accuracy: pos.coords.accuracy };
      placeUserMarker();
      if (map) {
        // Fly to the user: the move loads that region's stores
        // (round 17 viewport loading), expanding the net if the area
        // is empty — the map is never stranded away from the pins.
        cancelSettle(); lastFit = null;
        map.flyTo([S.loc.lat, S.loc.lng], Math.max(map.getZoom(), 13), { animate: true, duration: 1 });
      }
      // Success toast once per session — repeated fixes must not spam
      // (or stack over) the UI (r14).
      if (!silent && !locatedToastShown) { locatedToastShown = true; toast(t.located, 3500); }
      updateLocUI(); emit('loc:changed');
    },
    err => {
      S.loc.state = err.code === 1 ? 'denied' : 'unavailable';
      fitStores(true); // no GPS: default view frames all stores
      updateLocUI(); emit('loc:changed');
      if (!silent) toast(err.code === 1 ? t.gpsDenied : err.code === 3 ? t.gpsTimeout : t.gpsFail);
    },
    { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 }
  );
}
export function setManualCity(city) {
  S.loc = { state: 'manual', lat: city.lat, lng: city.lng, label: city.name, accuracy: null };
  placeUserMarker(true);
  if (map) { cancelSettle(); lastFit = null; map.flyTo([city.lat, city.lng], 12, { animate: true, duration: 1 }); }
  updateLocUI(); emit('loc:changed');
}
/* ── User-location marker (round 12 — Google-Maps style) ──
   Blue dot + soft accuracy halo + heading beam. Heading fuses GPS
   course (speed > 1 m/s) with the device compass (webkitCompassHeading
   / alpha corrected for screen orientation), low-pass smoothed with a
   ±3° deadband so the beam does not jitter. Position glides between
   fixes (lerp); a fix older than 10s dims the dot. */
let fusedHeading = null, headingSamples = [], calibToastShown = false;
let markerTarget = null, markerAnimT = null, lastFixAt = 0, staleT = null;
function angDelta(a, b) { return ((a - b + 540) % 360) - 180; }
function feedHeading(deg) {
  if (deg == null || isNaN(deg)) return;
  deg = ((deg % 360) + 360) % 360;
  headingSamples.push(deg); if (headingSamples.length > 12) headingSamples.shift();
  if (fusedHeading == null) fusedHeading = deg;
  else {
    const d = angDelta(deg, fusedHeading);
    if (Math.abs(d) > 3) fusedHeading = ((fusedHeading + d * 0.35) % 360 + 360) % 360; // low-pass + deadband
  }
  // Wild variance → suggest the figure-8 calibration once.
  if (!calibToastShown && headingSamples.length >= 10) {
    const jumps = headingSamples.slice(1).filter((h, i) => Math.abs(angDelta(h, headingSamples[i])) > 45).length;
    if (jumps >= 5) { calibToastShown = true; toast(t.compassCalibrate, 4000); }
  }
  paintHeadingBeam();
}
function paintHeadingBeam() {
  const beam = document.querySelector('.user-beam');
  if (beam) beam.style.transform = `rotate(${fusedHeading ?? 0}deg)`;
}
let compassWired = false;
function wireCompass() {
  if (compassWired) return; compassWired = true;
  const onOrient = e => {
    let h = null;
    if (e.webkitCompassHeading != null) h = e.webkitCompassHeading;
    else if (e.alpha != null) {
      const screenAngle = (screen.orientation?.angle ?? window.orientation ?? 0) || 0;
      h = 360 - e.alpha + screenAngle;
    }
    feedHeading(h);
  };
  window.addEventListener('deviceorientationabsolute', onOrient, { passive: true });
  window.addEventListener('deviceorientation', onOrient, { passive: true });
}
async function requestCompassPermission() {
  try {
    if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
      const r = await DeviceOrientationEvent.requestPermission();
      if (r !== 'granted') return;
    }
  } catch { return; }
  wireCompass();
}
function glideMarkerTo(lat, lng) {
  markerTarget = { lat, lng };
  lastFixAt = Date.now();
  const dot = document.querySelector('.user-dot-wrap');
  dot?.classList.remove('stale');
  clearTimeout(staleT);
  staleT = setTimeout(() => document.querySelector('.user-dot-wrap')?.classList.add('stale'), 10000);
  if (markerAnimT) return;
  const step = () => {
    markerAnimT = null;
    if (!userMarker || !markerTarget) return;
    const cur = userMarker.getLatLng();
    const dLat = markerTarget.lat - cur.lat, dLng = markerTarget.lng - cur.lng;
    if (Math.abs(dLat) < 1e-7 && Math.abs(dLng) < 1e-7) return;
    userMarker.setLatLng([cur.lat + dLat * 0.3, cur.lng + dLng * 0.3]);
    markerAnimT = setTimeout(step, 50);
  };
  markerAnimT = setTimeout(step, 50);
}
function placeUserMarker(approx = false) {
  if (!map) return;
  if (userMarker) map.removeLayer(userMarker);
  if (accCircle) map.removeLayer(accCircle);
  if (S.loc.accuracy && S.loc.accuracy < 600) {
    const radius = Math.max(10, Math.min(300, S.loc.accuracy));
    accCircle = L.circle([S.loc.lat, S.loc.lng], { radius, color: '#2B7CD3', fillColor: '#2B7CD3', fillOpacity: 0.08, weight: 1, interactive: false }).addTo(map);
  }
  userMarker = L.marker([S.loc.lat, S.loc.lng], {
    icon: L.divIcon({ className: '', html: '<div class="user-dot-wrap"><div class="user-beam"></div><div class="user-dot"></div></div>', iconSize: [56, 56], iconAnchor: [28, 28] }),
    interactive: false
  }).addTo(map);
  paintHeadingBeam();
  glideMarkerTo(S.loc.lat, S.loc.lng);
}
/* Test hooks (simulated fixes/headings in the suite). */
window.__langoLocTest = {
  feedHeading, getHeading: () => fusedHeading,
  place: (lat, lng, acc) => { S.loc = { state: 'granted', lat, lng, label: '', accuracy: acc ?? 12 }; placeUserMarker(); updateLocUI(); },
  setDenied: () => { S.loc.state = 'denied'; updateLocUI(); }
};
/* Location state on the locate button (round 12): the big denied
   banner is gone — the button itself shows a slashed pin when GPS is
   denied/unavailable; tapping it opens retry / manual-city /
   continue-without options. Distances stay «≈ تقريبي» without GPS. */
export function updateLocUI() {
  const banner = $('loc-banner');
  if (banner) banner.hidden = true;
  const btn = $('btn-locate');
  if (!btn) return;
  const denied = S.loc.state === 'denied' || S.loc.state === 'unavailable';
  btn.classList.toggle('loc-denied', denied);
  btn.classList.toggle('loc-on', S.loc.state === 'granted');
  btn.innerHTML = icon(denied ? 'pin-off' : 'locate');
  btn.setAttribute('aria-label', denied ? t.locOff : t.locateMe);
  btn.title = denied ? t.locOff : t.locateMe;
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
    icon: L.divIcon({ className: '', html: `<div style="width:32px;height:32px;border-radius:50%;background:#EB5B38;border:4px solid #fff;box-shadow:0 3px 12px rgba(235,91,56,.5);display:flex;align-items:center;justify-content:center;color:#fff">${icon('store')}</div>`, iconSize: [32, 32], iconAnchor: [16, 16] })
  }).addTo(map);
  $('nav-dist').textContent = fmtDist(route.distance / 1000, curLang);
  $('nav-time').textContent = `~${Math.ceil(route.duration / 60)} ${t.minUnit}`;
  $('nav-store').textContent = store.name;
  $('nav-hud').hidden = false;
  // Lets CSS lift the bottom-left scale control above the HUD (it was
  // clipped under it — round-10 defect 13). CSS rule reported to parent.
  map.getContainer().classList.add('nav-active');
  renderPins(); // destination pin label is forced on during navigation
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
    // Frame the whole route in the space actually visible: below the
    // header card and above the nav HUD + pill nav (dynamic padding —
    // the old fixed [70,60] left the route ends under the chrome).
    cancelSettle(); lastFit = null; userMoved = false;
    map.invalidateSize({ pan: false });
    map.fitBounds(nav.line.getBounds().pad(0.05), { animate: true, maxZoom: 16, ...mapViewportPadding() });
    startWatch();
    emit('nav:started');
  } catch (e) {
    console.error('[NAV]', e);
    toast(t.navErr);
  }
}
async function reroute(opts = {}) {
  const store = S.stores[nav.destStoreId];
  if (!store || nav.rerouting) return;
  if (Date.now() - nav.lastReroute < 12000) return; // min interval: no recompute storms
  nav.rerouting = true;
  nav.lastReroute = Date.now();
  if (!opts.quiet) toast(t.navRerouting, 3000);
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
      // heading: GPS course when actually moving (>1 m/s), else compass
      // (wired separately), else bearing from the last fix.
      if (pos.coords.heading != null && !isNaN(pos.coords.heading) && (pos.coords.speed ?? 0) > 1) { nav.heading = pos.coords.heading; feedHeading(pos.coords.heading); }
      else if (movedM > 3 && movedM !== Infinity) { nav.heading = bearing(prev, S.loc); feedHeading(nav.heading); }
      if (userMarker) glideMarkerTo(lat, lng); else placeUserMarker();
      updateLocUI();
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
  // Segment projection (round 12): progress is measured ALONG the
  // route by projecting onto the nearest segment, not snapped to
  // vertices — a simplified straight route has few vertices, and
  // vertex-snapping made remaining distance jump instead of shrink.
  const start = Math.max(0, nav.idx - 60), end = Math.min(nav.latlngs.length - 2, nav.idx + 60);
  let minD = Infinity, best = nav.idx, bestAlong = nav.cumM[nav.idx] || 0;
  const ux = u.lng, uy = u.lat;
  for (let i = start; i <= end; i++) {
    const a = nav.latlngs[i], b = nav.latlngs[i + 1];
    if (!a || !b) continue;
    const dx = b[1] - a[1], dy = b[0] - a[0];
    const len2 = dx * dx + dy * dy || 1e-12;
    let tt = ((ux - a[1]) * dx + (uy - a[0]) * dy) / len2;
    tt = Math.max(0, Math.min(1, tt));
    const px = a[1] + dx * tt, py = a[0] + dy * tt;
    const d = u.distanceTo(L.latLng(py, px));
    if (d < minD) {
      minD = d; best = i;
      const segLen = (nav.cumM[i + 1] || 0) - (nav.cumM[i] || 0);
      bestAlong = (nav.cumM[i] || 0) + tt * segLen;
    }
  }
  const prevIdx = nav.idx;
  // Progress follows the user both ways (round 12 — «الابتعاد عن
  // الموقع بدل الاقتراب»): walking away retreats the progress line
  // and the remaining distance grows.
  nav.idx = best;
  nav.alongM = bestAlong;
  const accurate = nav.lastFix?.accuracy == null || nav.lastFix.accuracy <= 50;
  if (minD > REROUTE_DIST_M && accurate) {
    nav.offCount++;
    if (!nav.offSince) { nav.offSince = Date.now(); toast(t.navOffRoute, 3000); }
    else if (Date.now() - nav.offSince > 4000 && nav.offCount >= 2) { nav.offSince = 0; nav.offCount = 0; reroute(); }
  } else if (minD <= REROUTE_DIST_M) { nav.offSince = 0; nav.offCount = 0; }
  if (nav.idx !== prevIdx) {
    nav.done?.setLatLngs(nav.latlngs.slice(0, nav.idx + 1));
    nav.line?.setLatLngs(nav.latlngs.slice(nav.idx));
  }
  // Remaining = route distance from the projected point + distance to
  // that point, so drifting away from the route also grows the total.
  const remM = Math.max(0, nav.totalM - bestAlong) + Math.min(minD, 500);
  // Wrong-way detection: remaining distance growing >30m sustained
  // over >20s → gentle hint + auto-reroute.
  const now = Date.now();
  if (nav.remMin == null || remM < nav.remMin - 5) { nav.remMin = remM; nav.remMinAt = now; nav.wrongWayHinted = false; }
  else if (remM - nav.remMin > 30 && now - (nav.remMinAt || now) > 20000 && accurate) {
    if (!nav.wrongWayHinted) { nav.wrongWayHinted = true; toast(t.navWrongWay, 3500); }
    reroute({ quiet: true }); // hint stays visible; reroute runs silently
    nav.remMin = remM; nav.remMinAt = now;
  }
  $('nav-dist').textContent = fmtDist(remM / 1000, curLang);
  $('nav-time').textContent = `~${Math.max(1, Math.ceil(remM / 1000 / 40 * 60))} ${t.minUnit}`;
  // pan only when the user nears the viewport edge (avoids per-tick tile churn)
  const pt = map.latLngToContainerPoint(u), size = map.getSize();
  if (pt.x < size.x * 0.22 || pt.x > size.x * 0.78 || pt.y < size.y * 0.22 || pt.y > size.y * 0.78)
    map.panTo([S.loc.lat, S.loc.lng], { animate: true, duration: .5, noMoveStart: true });
  if (remM < 60) { toast(t.navArrived, 4000); stopNavigation(true); }
  return remM;
}
/* Test hooks: inject a route + fixes without OSRM/GPS hardware. */
window.__langoNavTest = {
  injectRoute(latlngs, storeId) {
    const store = S.stores[storeId] || Object.values(S.stores)[0];
    nav.destStoreId = store?.id || storeId;
    drawRoute({ geometry: { coordinates: latlngs.map(p => [p[1], p[0]]) }, distance: 0, duration: 60 }, store);
    nav.remMin = null; nav.remMinAt = 0; nav.wrongWayHinted = false;
  },
  feedFix(lat, lng) {
    nav.lastFix = { lat, lng, accuracy: 8 };
    S.loc.lat = lat; S.loc.lng = lng; S.loc.state = 'granted'; S.loc.accuracy = 8;
    if (userMarker) glideMarkerTo(lat, lng); else placeUserMarker();
    return updateProgress();
  },
  state: () => ({ idx: nav.idx, remMin: nav.remMin, wrongWayHinted: !!nav.wrongWayHinted, totalM: nav.totalM }),
  backdateRemMin(ms) { nav.remMinAt = Date.now() - ms; }
};
function clearRoute() {
  if (nav.dest) map.removeLayer(nav.dest);
  if (nav.line) map.removeLayer(nav.line);
  if (nav.done) map.removeLayer(nav.done);
  if (nav.arrow) map.removeLayer(nav.arrow);
  nav.line = nav.done = nav.dest = nav.arrow = nav.arrowEl = null;
}
export function stopNavigation(silent = false) {
  if (nav.watchId !== null) { navigator.geolocation.clearWatch(nav.watchId); nav.watchId = null; }
  clearRoute(); nav.coords = []; nav.destStoreId = null;
  $('nav-hud').hidden = true;
  map?.getContainer().classList.remove('nav-active');
  if (!silent) toast(t.navStopped);
  renderPins(); // destination label returns to the normal zoom rules
  refreshMapAndRefit(false);
  if (!lastFit) fitStores(true); // back to framing the stores, not the route view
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
  $('btn-locate').addEventListener('click', () => {
    const denied = S.loc.state === 'denied' || S.loc.state === 'unavailable';
    if (denied) { openSheet('loc-options-sheet'); return; }
    requestCompassPermission();
    requestLocation();
  });
  $('loc-opt-retry')?.addEventListener('click', () => { closeSheet('loc-options-sheet'); requestCompassPermission(); requestLocation(); });
  $('loc-opt-manual')?.addEventListener('click', () => { closeSheet('loc-options-sheet'); emit('loc:help'); });
  $('loc-opt-continue')?.addEventListener('click', () => { closeSheet('loc-options-sheet'); fitStores(true); });
  $('btn-layers').addEventListener('click', e => { e.stopPropagation(); $('layers-pop').hidden = !$('layers-pop').hidden; });
  $('btn-layers-close')?.addEventListener('click', () => { $('layers-pop').hidden = true; });
  document.addEventListener('pointerdown', e => {
    const pop = $('layers-pop');
    if (!pop || pop.hidden) return;
    if (!pop.contains(e.target) && !$('btn-layers').contains(e.target)) pop.hidden = true;
  }, true);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') $('layers-pop').hidden = true; });
  document.querySelectorAll('.layer-opt').forEach(b => b.addEventListener('click', () => { setLayer(b.dataset.layer); $('layers-pop').hidden = true; }));
  $('loc-banner-retry').addEventListener('click', () => requestLocation());
  $('loc-banner-manual').addEventListener('click', () => emit('loc:help'));
  $('btn-nav-stop').addEventListener('click', () => stopNavigation());
  on('stores:changed', renderPins);
  on('lang:changed', renderPins); // r13: pin titles (verified badge) follow UI language
  on('loc:changed', renderPins);
  on('filters:changed', renderPins);
  // Every return to the customer/map screen recovers the map — seller
  // exit, tab returns, sheet closes (round 12).
  on('screen', id => { if (id === 'customer') recoverMap(); });
  on('trust:changed', renderPins);
}
export { CITIES, FALLBACK_POS };
