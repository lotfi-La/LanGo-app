// LanGo v2 — store discovery: filters, list, offers, drawer, product detail
import { S, emit, on, storeIsOpen, effPrice, hasOffer, discountPct, saveFavorites, isPriced, isUnpriced, isNegotiableCat, priceInBase, storeCurrency, storeThumb, prodThumb, tierOf, tierState, tierActive, tierRankOrder } from './state.js';
import { $, $$, esc, bdi, num, safeImg, toast, debounce, fmtDist, walkEta, timeSince, exactDate, storesAvailText, sparklineSVG, starsHTML, shareText, getUserId, getAlias, cellsForBounds, padBounds, boundsContain, geohashEncode, normSearch } from './utils.js';
import { t, fmt, fmtCur, fmtApprox, catLabel, subcatLabel, specLabel, storeCatLabel, curLang, saveErrText } from './i18n.js';
import { staggerIn, heartPop } from './motion.js';
import { CAT_ICON, CATEGORY_IDS, SUBCATS } from './config.js';
import { icon } from './icons.js';
import { matchName, sameProduct } from './match.js';
import { Data, saveProdToCache, loadFromCache, saveToCache, withTimeout } from './data.js';
import { openSheet, closeSheet, skeletonCards, emptyState, bindSwitch, animateCount } from './ui.js';
import { distTo, locIsReal, flyToStore, getMap, fitStores, fitStoreIds, startNavigation, refreshMapAndRefit } from './map.js';
import { addToBasket, isInBasket, basketQty, setBasketQty, toggleWatch, isWatching, checkWatchlist } from './compare.js';
import { trustBadgeHTML, trustDetailHTML, claimConfirmationPoint } from './features20.js';

const catIcon = c => icon(CAT_ICON[c] || 'tag');

/* Arabic-aware normalization lives in utils (normSearch) so the
   product_index writer (data.js) and every query side agree exactly. */
const norm = normSearch;
/* Round 21: every product-name search goes through the shared
   fuzzy matcher (long AI names, cross-language synonyms, typos).
   Barcode-shaped queries keep the exact substring path. */
function matchesQuery(hay, nq) {
  if (!nq) return true;
  const h = norm(hay);
  if (!h) return false;
  if (/^\d{4,}$/.test(nq.replace(/\s/g, ''))) return h.replace(/\s/g, '').includes(nq.replace(/\s/g, ''));
  if (h.includes(nq)) return true;
  return matchName(nq, hay).ok;
}
/* Product names in a store matching the query. Sources, in order: the loaded
   product records (name + brand + barcode — authoritative once loaded) and
   the store's denormalized product_names (available before products load,
   but can be stale — round-10 defect: «Bifa» existed in Mud yet matched
   nothing because product_names was not in sync). */
export function matchedProductsFor(id, q = S.filters.q) {
  const nq = norm(q); if (!nq) return [];
  const s = S.stores[id]; if (!s) return [];
  const out = [], seen = new Set();
  const push = name => { const k = norm(name); if (name && !seen.has(k)) { seen.add(k); out.push(name); } };
  for (const p of Object.values(S.productsCache[id] || {}))
    if (matchesQuery(`${p.name || ''} ${p.specs?.brand || ''} ${p.barcode || ''}`, nq)) push(p.name);
  // Round 26: once this store's real products are loaded they are
  // the ONLY truth. product_names is a denormalized hint that goes
  // stale (deleted/renamed products) — trusting it listed stores
  // whose drawer then showed «لا توجد نتائج» (Lotfi live 18 Dec).
  if (!S.productsLoadedFor.has(id))
    for (const pn of s.product_names || []) if (matchesQuery(pn, nq)) push(pn);
  return out;
}
/* Real matched product records (loaded products only) — the basis
   for search price display, price sorting and drawer highlight. */
export function matchedProductRecords(id, q = S.filters.q) {
  const nq = norm(q); if (!nq) return [];
  return Object.entries(S.productsCache[id] || {})
    .filter(([, p]) => matchesQuery(`${p.name || ''} ${p.specs?.brand || ''} ${p.barcode || ''}`, nq))
    .map(([pid, p]) => ({ pid, p }));
}
/* Cheapest matched price in base currency; Infinity when the store
   has no priced match (unpriced matches sort last in price sorts). */
export function matchedPriceBase(id, q = S.filters.q) {
  const s = S.stores[id]; if (!s) return Infinity;
  const priced = matchedProductRecords(id, q).filter(({ p }) => isPriced(p));
  if (!priced.length) return Infinity;
  const inStock = priced.filter(({ p }) => p.in_stock);
  return Math.min(...(inStock.length ? inStock : priced).map(({ p }) => priceInBase(p, s)));
}
const storeNameMatches = (id, nq) => {
  const s = S.stores[id]; if (!s) return false;
  return matchesQuery(s.name, nq) || matchesQuery(s.location?.address_name, nq);
};
const matchInLabel = () =>
  t.searchMatchIn ?? (curLang === 'ar' ? 'في محل' : 'at');

/* ── Filtering (single state) ──
   Round 17 viewport scope: without a search query, only stores inside
   the padded map viewport are listed/pinned/counted («في هذه المنطقة»).
   While searching, scope widens to every loaded region plus stores the
   server product-index pulled in (S.searchExtraIds). */
export function viewportStoreIds() {
  const b = S.viewportBounds;
  return Object.keys(S.stores).filter(id => {
    const s = S.stores[id];
    return s?.location && (!b || boundsContain(b, s.location.lat, s.location.lng));
  });
}
export function storeVisible(id) {
  const s = S.stores[id]; if (!s) return false;
  if (s.suspended) return false; // admin suspension hides the store everywhere (spec)
  const f = S.filters, q = norm(f.q);
  if (q) {
    // Search covers store names AND product names across loaded regions
    // (loaded product records + product_names — see matchedProductsFor),
    // widened server-side via product_index (ensureSearchProducts).
    if (!storeNameMatches(id, q) && !matchedProductsFor(id, q).length) return false;
  } else if (S.viewportBounds && s.location && !boundsContain(S.viewportBounds, s.location.lat, s.location.lng)) {
    return false; // outside the current map region
  }
  if (f.cat !== 'all' && s.category !== f.cat) return false;
  if (f.subcat) {
    const storeMatch = s.subcategory === f.subcat;
    const prodMatch = Object.values(S.productsCache[id] || {}).some(p => p.subcategory === f.subcat);
    if (!storeMatch && !prodMatch) return false;
  }
  if (f.openOnly && !storeIsOpen(s)) return false;
  if (f.delivery && !s.has_delivery) return false;
  if (f.cod && !s.cod) return false;
  if (f.radius > 0) { const d = distTo(s); if (d == null || d > f.radius) return false; }
  if (f.offersOnly || f.inStockOnly || f.pricedOnly || f.minPrice > 0 || f.maxPrice > 0) {
    const prods = Object.values(S.productsCache[id] || {});
    if (!prods.length) return !S.productsLoadedFor.has(id); // until this store's products load, don't hide it
    if (f.offersOnly && !prods.some(hasOffer)) return false;
    if (f.inStockOnly && !prods.some(p => p.in_stock)) return false;
    if (f.pricedOnly && !prods.some(isPriced)) return false;
    if (f.minPrice > 0 || f.maxPrice > 0) {
      // Price range is in base currency (DZD): foreign prices convert.
      const ok = prods.some(p => {
        if (!isPriced(p)) return false;
        const pr = priceInBase(p, s);
        return (f.minPrice <= 0 || pr >= f.minPrice) && (f.maxPrice <= 0 || pr <= f.maxPrice);
      });
      if (!ok) return false;
    }
  }
  return true;
}
/* Open-now smart default: until the user picks a sort explicitly, open
   stores come first (then the usual VIP/distance order). Missing hours
   count as open so a store without schedule data is never buried. */
let sortExplicit = false;
export const isOpenForGrouping = s => {
  if (!s) return false;
  if (s.status_mode === 'auto' && (!s.opening_time || !s.closing_time)) return true;
  if (!s.status_mode && s.is_open == null) return true;
  return storeIsOpen(s);
};
const openFirstActive = () => !sortExplicit && S.filters.sort === 'nearest';
export function visibleStoreIds() {
  let ids = Object.keys(S.stores).filter(storeVisible);
  const f = S.filters;
  const byDist = (a, b) => (distTo(S.stores[a]) ?? 1e9) - (distTo(S.stores[b]) ?? 1e9);
  // Tier priority (round 19): within an equal distance band (±200m)
  // active founders come first, then VIP, then others. A clearly
  // nearer store still wins its band; comparison ranking (compare.js)
  // stays price-true and never uses this.
  const tierBoost = (a, b) => tierRankOrder(S.stores[a]) - tierRankOrder(S.stores[b]);
  const band = id => Math.floor((distTo(S.stores[id]) ?? 1e9) / 0.2);
  const openBoost = (a, b) => (isOpenForGrouping(S.stores[b]) ? 1 : 0) - (isOpenForGrouping(S.stores[a]) ? 1 : 0);
  let cmp;
  if (f.sort === 'rated') cmp = (a, b) => (S.ratingsCache[b]?.avg || 0) - (S.ratingsCache[a]?.avg || 0) || tierBoost(a, b) || byDist(a, b);
  else if (f.sort === 'offers') cmp = (a, b) => offerCount(b) - offerCount(a) || tierBoost(a, b) || byDist(a, b);
  // Round 26 price sorts (product search): compare the matched
  // product's price in base currency; stores without a priced match
  // (unpriced-only or name-only hits) always sort last, both ways.
  else if (f.sort === 'cheapest') cmp = (a, b) => (matchedPriceBase(a) - matchedPriceBase(b)) || byDist(a, b);
  else if (f.sort === 'priciest') cmp = (a, b) => {
    const pa = matchedPriceBase(a), pb = matchedPriceBase(b);
    if (pa === Infinity && pb === Infinity) return byDist(a, b);
    if (pa === Infinity) return 1;
    if (pb === Infinity) return -1;
    return (pb - pa) || byDist(a, b);
  };
  else if (openFirstActive()) cmp = (a, b) => (band(a) - band(b)) || tierBoost(a, b) || openBoost(a, b) || byDist(a, b);
  else cmp = (a, b) => (band(a) - band(b)) || tierBoost(a, b) || byDist(a, b);
  const q = norm(f.q);
  if (q) {
    // While searching, stores carrying a matching product surface first,
    // then store-name matches; the chosen sort breaks ties. Until the
    // user picks a sort explicitly, product search defaults to
    // cheapest-first (Lotfi, 18 Dec: «ترتيب من الارخص للاغلى»).
    const score = id => (matchedProductsFor(id, q).length ? 2 : 0) + (storeNameMatches(id, q) ? 1 : 0);
    const priceCmp = !sortExplicit
      ? (a, b) => (matchedPriceBase(a) - matchedPriceBase(b)) || byDist(a, b)
      : cmp;
    ids.sort((a, b) => score(b) - score(a) || priceCmp(a, b));
  } else ids.sort(cmp);
  return ids;
}
export const vipBadgesHTML = s => {
  const tier = tierOf(s);
  if (!tier) return '';
  const frozen = tierState(s) === 'frozen';
  if (tier === 'founder') return `<span class="founder-badge ${esc(frozen ? 'tier-frozen' : '')}">${icon('crown')} ${esc(t.founderBadge)}${frozen ? ` · ${esc(t.tierFrozen)}` : ''}</span>`;
  return `<span class="vip-badge ${esc(frozen ? 'tier-frozen' : '')}" title="${esc(t.vipTitle)}">${esc(t.vipBadge)}${frozen ? ` · ${esc(t.tierFrozen)}` : ''}</span>`;
};
const offerCount = id => Object.values(S.productsCache[id] || {}).filter(hasOffer).length;
/* P1 offer alerts: new offers at favorite stores (in-app; push is phase 2) */
export function checkOfferAlerts() {
  if (localStorage.getItem('lango_offer_alerts') === '0') return;
  if (!S.favorites.length) return;
  let changed = false;
  for (const sid of S.favorites) {
    const s = S.stores[sid]; if (!s || s.suspended) continue;
    const offers = Object.values(S.productsCache[sid] || {}).filter(p => hasOffer(p) && p.in_stock);
    const newest = offers.reduce((m, p) => Math.max(m, p.updated_at || 0), 0);
    const seen = S.offerAlertsSeen[sid] || 0;
    if (offers.length && newest > seen) {
      toast(t.offerAlert(s.name, offers.length), 4500);
      S.offerAlertsSeen[sid] = newest; changed = true;
    }
  }
  if (changed) localStorage.setItem('lango_offer_seen', JSON.stringify(S.offerAlertsSeen));
}
export function activeFilterCount() {
  const f = S.filters;
  return [f.q, f.cat !== 'all', !!f.subcat, f.openOnly, f.offersOnly, f.inStockOnly, f.pricedOnly, f.delivery, f.cod, f.radius > 0, f.minPrice > 0 || f.maxPrice > 0].filter(Boolean).length;
}
/* ═══════════ VIEWPORT LOADING (round 17) ═══════════
   Stores load only for the current map viewport (bounds + 30% pad),
   debounced on moveend/zoomend ('map:moved' from map.js). Fetched
   geohash cells are cached with a timestamp — returning to an area
   within CELL_TTL_MS never refetches, but older cells revalidate so
   newly-registered stores appear without a manual refresh. Each load
   is bounded (≤500 stores, per-cell limitToFirst) so a dense world
   city cannot collapse the client. */
const CELL_TTL_MS = 45000;
let viewportSeq = 0;
let lastExpandKey = '';
export async function loadViewportStores({ force = false, expand = 0 } = {}) {
  const m = getMap(); if (!m) return 0;
  const b = m.getBounds();
  let bounds = padBounds({ south: b.getSouth(), north: b.getNorth(), west: b.getWest(), east: b.getEast() }, 0.3);
  if (expand) bounds = padBounds(bounds, expand);
  S.viewportBounds = bounds;
  const cells = cellsForBounds(bounds, m.getZoom());
  const now = Date.now();
  const missing = force ? cells : cells.filter(c => now - (S.loadedCells.get(c) || 0) > CELL_TTL_MS);
  if (!missing.length) { renderStoreList(); emit('stores:changed'); refreshEmptyHint(); return 0; }
  const seq = ++viewportSeq;
  S.viewportLoading = true;
  renderStoreList();
  try {
    // Round 25: bounded — a stalled SDK transport must land on the
    // list's error state within 8s, not pin its skeleton forever.
    const { stores } = await withTimeout(Data.getStoresInCells(missing, bounds), 8000);
    if (seq !== viewportSeq) return 0; // a newer viewport superseded this load
    S.viewportLoadError = false;
    for (const c of missing) S.loadedCells.set(c, Date.now());
    let added = 0;
    for (const [id, s] of Object.entries(stores)) { if (!S.stores[id]) added++; S.stores[id] = s; S.confirmedStores.add(id); }
    // Fetched cells are authoritative: a cached store inside a fetched
    // cell that the server no longer returns (deleted, or stale cache
    // paint) drops out — revalidation must be able to shrink the set,
    // not only grow it.
    const inFetchedCells = s => {
      if (!s.location) return false;
      const gh = s.geohash || geohashEncode(s.location.lat, s.location.lng, 9);
      return missing.some(c => gh.startsWith(c));
    };
    for (const [id, s] of Object.entries(S.stores)) if (inFetchedCells(s) && !stores[id]) { delete S.stores[id]; delete S.productsCache[id]; S.productsLoadedFor.delete(id); S.confirmedStores.delete(id); S.searchExtraIds.delete(id); S.searchMatchPid.delete(id); }
    evictFarStores();
    saveToCache(S.stores);
    S.viewportLoading = false;
    renderStoreList();
    emit('stores:changed');
    refreshEmptyHint();
    // Empty region (e.g. GPS landed far from any store): widen the net
    // once for this centre so the user still lands on stores.
    if (!viewportStoreIds().length && !expand) {
      const c = m.getCenter();
      const key = `${c.lat.toFixed(2)},${c.lng.toFixed(2)},${m.getZoom()}`;
      if (key !== lastExpandKey) { lastExpandKey = key; return loadViewportStores({ expand: 2 }); }
    }
    // Bounded side loads for the new region (products for badges/offers,
    // rating summaries, trust badges) — never the whole platform.
    ensureViewportProducts().catch(() => {});
    ensureProductsFor(S.favorites, 50).catch(() => {}); // offer alerts need favorite stores' products
    ensureProductsFor(S.watchlist.map(w => w.storeId), 50).catch(() => {}); // price-watch checks
    loadRatingsSummaries(viewportStoreIds()).catch(() => {});
    loadTrustData(viewportStoreIds()).catch(() => {});
    return added;
  } catch {
    S.viewportLoading = false;
    S.viewportLoadError = true;
    lastListSig = ''; // force the error state to paint
    renderStoreList();
    return 0;
  }
}
/* First load (round 19): frame the user's region; widen while empty;
   if the first view is sparse but a dense cluster sits nearby, frame
   that cluster once — the map must never open on a near-empty view
   while dozens of stores wait just outside it (Lotfi: stores
   «disappeared» NE of the test neighbourhood). */
export async function loadInitialViewport() {
  await loadViewportStores();
  if (!viewportStoreIds().length) await loadViewportStores({ expand: 2 });
  if (!viewportStoreIds().length) await loadViewportStores({ expand: 6 });
  const m = getMap();
  const inView = () => {
    if (!m) return 0;
    const b = m.getBounds();
    const vb = { south: b.getSouth(), north: b.getNorth(), west: b.getWest(), east: b.getEast() };
    return Object.values(S.stores).filter(s => s.location && boundsContain(vb, s.location.lat, s.location.lng)).length;
  };
  if (inView() < 5 && Object.keys(S.stores).length >= 5) {
    const cluster = nearestCluster();
    if (cluster) { fitStoreIds(cluster.ids); return; }
  }
  fitStores(false);
}
/* Densest nearby cluster among loaded stores: score each store by
   neighbours within 1.5km; ties go to the cluster nearest the map
   centre. Returns {ids, lat, lng} or null. */
function nearestCluster() {
  const m = getMap();
  const c = m?.getCenter();
  const stores = Object.entries(S.stores).filter(([, s]) => s.location && !s.suspended);
  if (!stores.length) return null;
  let best = null;
  for (const [id, s] of stores) {
    const near = stores.filter(([, o]) => Math.abs(o.location.lat - s.location.lat) < 0.02 && Math.abs(o.location.lng - s.location.lng) < 0.02);
    const dC = c ? Math.hypot(s.location.lat - c.lat, s.location.lng - c.lng) : 0;
    const score = near.length;
    if (!best || score > best.score || (score === best.score && dC < best.dC)) best = { score, dC, ids: near.map(([i]) => i), lat: s.location.lat, lng: s.location.lng };
  }
  return best;
}
/* Evict stores >50km from the viewport centre (round 19): memory and
   list DOM stay bounded on long pans. Favourites, the open drawer,
   search extras, watchlist stores and the merchant's own stores are
   protected; fetched-cell timestamps stay so returning revalidates. */
function evictFarStores() {
  const m = getMap(); if (!m) return;
  if (norm(S.filters.q)) return; // search results may legitimately be far
  const c = m.getCenter();
  const keep = new Set([...S.favorites, S.selectedStoreId, S.drawerStoreId, ...S.searchExtraIds, ...S.watchlist.map(w => w.storeId)]);
  for (const [id, s] of Object.entries(S.stores)) {
    if (keep.has(id) || !s.location) continue;
    if (S.user && s.owner === S.user.uid) continue;
    const dLat = (s.location.lat - c.lat) * 111, dLng = (s.location.lng - c.lng) * 85;
    if (Math.hypot(dLat, dLng) > 50) {
      delete S.stores[id];
      delete S.productsCache[id];
      S.productsLoadedFor.delete(id);
    }
  }
}
/* Empty-viewport hint (round 19): when the current view holds no
   stores but stores exist nearby, a tappable chip flies to the
   nearest cluster — zooming into an empty area never strands the
   user. Probes widen rings (without moving the viewport) when the
   loaded set has nothing. */
let hintTarget = null;
let hintProbeKey = '';
export async function refreshEmptyHint() {
  const el = $('empty-area-hint'); if (!el) return;
  const m = getMap();
  // Emptiness is judged on the RAW visible viewport, not the padded
  // fetch bounds (which widen to find stores — the user still sees an
  // empty map and needs the hint).
  const inView = () => {
    if (!m) return true;
    const b = m.getBounds();
    return Object.values(S.stores).some(s => s.location && !s.suspended &&
      s.location.lat >= b.getSouth() && s.location.lat <= b.getNorth() &&
      s.location.lng >= b.getWest() && s.location.lng <= b.getEast());
  };
  if (!m || norm(S.filters.q) || S.viewportLoading || inView()) {
    el.hidden = true; hintTarget = null; return;
  }
  let cluster = nearestCluster();
  if (!cluster) {
    const c = m.getCenter();
    const key = `${c.lat.toFixed(2)},${c.lng.toFixed(2)},${m.getZoom()}`;
    if (key !== hintProbeKey) {
      hintProbeKey = key;
      for (const expand of [2, 6, 20]) {
        const b = m.getBounds();
        const bounds = padBounds(padBounds({ south: b.getSouth(), north: b.getNorth(), west: b.getWest(), east: b.getEast() }, 0.3), expand);
        const cells = cellsForBounds(bounds, m.getZoom());
        const missing = cells.filter(cl => Date.now() - (S.loadedCells.get(cl) || 0) > CELL_TTL_MS);
        if (missing.length) {
          try {
            const { stores } = await Data.getStoresInCells(missing, bounds);
            for (const cl of missing) S.loadedCells.set(cl, Date.now());
            for (const [id, s] of Object.entries(stores)) S.stores[id] = s;
          } catch { /* probe is best-effort */ }
        }
        cluster = nearestCluster();
        if (cluster) break;
      }
      if (cluster) { renderStoreList(); emit('stores:changed'); }
    }
  }
  if (!cluster || inView()) { el.hidden = true; hintTarget = null; return; }
  hintTarget = cluster;
  el.hidden = false;
}
function onHintTap() {
  if (!hintTarget) return;
  const el = $('empty-area-hint'); if (el) el.hidden = true;
  fitStoreIds(hintTarget.ids);
  hintTarget = null;
}
export function mergeStore(id, store) {
  if (!id || !store) return;
  S.stores[id] = store;
  S.confirmedStores.add(id);
  saveToCache(S.stores);
  renderStoreList();
  emit('stores:changed');
}
export function removeStore(id) {
  delete S.stores[id];
  delete S.productsCache[id];
  S.productsLoadedFor.delete(id);
  S.confirmedStores.delete(id);
  S.searchExtraIds.delete(id);
  S.searchMatchPid.delete(id);
  saveToCache(S.stores);
  renderStoreList();
  emit('stores:changed');
}
/* Fetch one store by id when it is outside the loaded regions
   (deep links, community mentions, favorites). */
export async function ensureStore(id) {
  if (!id) return null;
  if (S.stores[id]) return S.stores[id];
  const s = await Data.getStore(id).catch(() => null);
  if (s) { S.stores[id] = s; saveToCache(S.stores); emit('stores:changed'); }
  return s;
}
on('store:saved', async ({ sid } = {}) => {
  const s = await Data.getStore(sid).catch(() => null);
  if (s) mergeStore(sid, s);
});
on('store:deleted', sid => removeStore(sid));
on('store:flags', async sid => {
  const s = await Data.getStore(sid).catch(() => null);
  if (s) mergeStore(sid, s); else removeStore(sid);
});

function fitToVisible() {
  const ids = visibleStoreIds();
  if (!getMap()) return;
  if (ids.length) fitStoreIds(ids); // fly/fit to the matching stores' pins
  else if (Object.keys(S.stores).length) fitStores(true); // no matches: frame the region, never a stray view
}
export function applyFilters() {
  if (!norm(S.filters.q)) S.searchExtraIds.clear();
  renderStoreList(); renderChips(); emit('filters:changed');
  const n = activeFilterCount();
  for (const id of ['filter-badge', 'panel-filter-badge']) { const el = $(id); if (el) el.hidden = !n; }
  // Product-aware filters/search need product records for the loaded
  // region: fetch them bounded (per-store, cached), widen search via
  // the server product index, then re-apply list + pins + fit.
  const f = S.filters, q = norm(f.q);
  const needsProducts = q || f.offersOnly || f.inStockOnly || f.pricedOnly || f.minPrice > 0 || f.maxPrice > 0 || f.subcat;
  if (needsProducts) {
    const run = q ? ensureSearchProducts(f.q) : ensureProductsFor(viewportStoreIds(), 200);
    run.then(() => { renderStoreList(); renderOffers(); emit('filters:changed'); fitToVisible(); }).catch(() => {});
  }
  fitToVisible();
}
export function resetFilters() {
  S.filters = { q: '', cat: 'all', subcat: '', openOnly: false, offersOnly: false, inStockOnly: false, pricedOnly: false, delivery: false, cod: false, radius: 0, minPrice: 0, maxPrice: 0, sort: 'nearest' };
  sortExplicit = false; // back to the open-first smart default
  syncFilterUI(); applyFilters();
}
function renderChips() {
  const f = S.filters, chips = [];
  if (f.q) chips.push({ k: 'q', label: `«${f.q}»` });
  if (f.cat !== 'all') chips.push({ k: 'cat', label: catLabel(f.cat) });
  if (f.subcat) chips.push({ k: 'subcat', label: subcatLabel(f.subcat) });
  if (f.openOnly) chips.push({ k: 'openOnly', label: t.open });
  if (f.offersOnly) chips.push({ k: 'offersOnly', label: t.offersLbl });
  if (f.inStockOnly) chips.push({ k: 'inStockOnly', label: t.inStock });
  if (f.pricedOnly) chips.push({ k: 'pricedOnly', label: t.pricedOnlyLbl });
  if (f.delivery) chips.push({ k: 'delivery', label: t.deliversBadge });
  if (f.cod) chips.push({ k: 'cod', label: t.codBadge });
  if (f.radius > 0) chips.push({ k: 'radius', label: `≤ ${f.radius} ${curLang === 'ar' ? 'كم' : 'km'}` });
  if (f.minPrice > 0 || f.maxPrice > 0) chips.push({ k: 'price', label: `${f.minPrice || 0}–${f.maxPrice || '∞'} ${t.currency}` });
  const html = chips.map(c => `<span class="active-chip">${esc(c.label)}<button data-chip="${esc(c.k)}" aria-label="${esc(t.remove)}" title="${esc(t.remove)}">${icon('x')}</button></span>`).join('');
  $('active-chips').innerHTML = html;
  $('header-chips').innerHTML = html;
  // Round 26: sort chips ride with the search state.
  const sc = $('sort-chips');
  if (sc) {
    sc.hidden = !f.q;
    const eff = sortExplicit ? f.sort : 'cheapest';
    $$('#sort-chips .sort-chip').forEach(b => b.classList.toggle('active', b.dataset.searchSort === eff));
  }
}
function removeChip(k) {
  const f = S.filters;
  if (k === 'q') f.q = ''; else if (k === 'cat') { f.cat = 'all'; f.subcat = ''; } else if (k === 'subcat') f.subcat = '';
  else if (k === 'price') { f.minPrice = 0; f.maxPrice = 0; }
  else if (k === 'radius') f.radius = 0;
  else f[k] = false;
  syncFilterUI(); applyFilters();
}

/* ── Store list ── */
function statusBadge(s) {
  if (s.status_mode === '24h') return `<span class="badge b-24h">${t.h24}</span>`;
  return storeIsOpen(s) ? `<span class="badge b-open">${t.open}</span>` : `<span class="badge b-closed">${t.closed}</span>`;
}
/* ── Price freshness + verified merchant (round 12) ── */
export const STALE_MS = 14 * 24 * 3600 * 1000;
export function priceAgeMs(p) {
  const ts = p?.updated_at || p?.created_at;
  return ts ? Date.now() - ts : null;
}
export function freshnessHTML(p) {
  const age = priceAgeMs(p);
  if (age == null) return '';
  const stale = age > STALE_MS;
  return `<span class="fresh-tag ${esc(stale ? 'stale' : '')}" ${stale ? `title="${esc(t.stalePriceTip)}"` : ''}>${icon('clock')} ${esc(t.updatedAgo(timeSince(p.updated_at || p.created_at, curLang)))}${stale ? ` · ${esc(t.stalePrice)}` : ''}</span>`;
}
export function confirmStats(storeId) {
  const byProd = S.confirmations[storeId] || {};
  let total = 0, products = 0;
  for (const confs of Object.values(byProd)) {
    const n = Object.keys(confs || {}).length;
    if (n) { total += n; products++; }
  }
  return { total, products };
}
export function storeVerified(storeId) {
  const s = S.stores[storeId];
  if (!s || s.verified_revoked) return false;
  const st = confirmStats(storeId);
  return st.total >= 10 && st.products >= 3;
}
export function verifiedBadgeHTML(storeId) {
  return storeVerified(storeId)
    ? `<span class="badge b-verified" title="${esc(t.verifiedTip)}">${icon('badge-check')} ${esc(t.verifiedMerchant)}</span>` : '';
}
export function underReviewHTML(storeId, pid) {
  const n = S.openReports[storeId]?.[pid] || 0;
  return n >= 3 ? `<span class="badge b-review" title="${esc(t.underReviewTip)}">${icon('flag')} ${esc(t.underReview)}</span>` : '';
}
export function freshestAgeHTML(storeId) {
  const prods = Object.values(S.productsCache[storeId] || {});
  const stamps = prods.map(p => p.updated_at || p.created_at).filter(Boolean);
  if (!stamps.length) return '';
  return `<span class="badge b-fresh">${icon('clock')} ${esc(t.freshestAgo(timeSince(Math.max(...stamps), curLang)))}</span>`;
}
/* Load confirmations + open-report counts (badges everywhere).
   Round 17: confirmations fetch per loaded-viewport store (bounded),
   merged into the cache; reports are a bounded newest-200 query. */
export async function loadTrustData(ids = viewportStoreIds()) {
  try {
    const confs = await Data.getConfirmationsFor(ids);
    S.confirmations = { ...S.confirmations, ...confs };
    const reports = await Data.getReports().catch(() => []);
    S.openReports = {};
    for (const r of reports) {
      if ((r.status || 'open') !== 'open') continue;
      S.openReports[r.storeId] = S.openReports[r.storeId] || {};
      S.openReports[r.storeId][r.productId] = (S.openReports[r.storeId][r.productId] || 0) + 1;
    }
  } catch { /* badges simply stay off */ }
  renderStoreList();
  emit('trust:changed');
}
/* Cheapest-match badge (search only): the store whose matched product
   is cheapest gets «الأرخص». Compares effective prices of matched,
   priced products (in-stock ones when any exist); hidden-price products
   never compete. Needs ≥2 comparable stores; a tie badges the first. */
let cheapestMatchId = null;
function computeCheapestMatch(ids) {
  cheapestMatchId = null;
  const q = norm(S.filters.q);
  if (!q) return;
  let best = Infinity, comparable = 0;
  for (const id of ids) {
    const prods = Object.values(S.productsCache[id] || {})
      .filter(p => isPriced(p) && matchesQuery(`${p.name || ''} ${p.specs?.brand || ''} ${p.barcode || ''}`, q));
    if (!prods.length) continue;
    const inStock = prods.filter(p => p.in_stock);
    // Cross-currency truth (round 19): compare in base currency.
    const price = Math.min(...(inStock.length ? inStock : prods).map(p => priceInBase(p, S.stores[id])));
    comparable++;
    if (price < best) { best = price; cheapestMatchId = id; }
  }
  if (comparable < 2) cheapestMatchId = null;
}
export function storeCardHTML(id) {
  const s = S.stores[id];
  const d = distTo(s);
  const r = S.ratingsCache[id];
  const offers = offerCount(id);
  const cover = storeThumb(s);
  // While searching, name the matched product («Bifa — في محل Mud») so a
  // product hit is never mistaken for a store-name hit.
  const matches = norm(S.filters.q) ? matchedProductsFor(id) : [];
  // Round 26: in search mode the matched product's price rides on
  // the card itself — comparing stores must not require opening
  // each drawer (Lotfi: sort cheapest→priciest while searching).
  const matchRecs = norm(S.filters.q) ? matchedProductRecords(id) : [];
  const matchPrice = matchRecs.length ? matchedPriceBase(id) : Infinity;
  const matchPriceHTML = matchPrice !== Infinity
    ? `<span class="match-price"><bdi>${fmtCur(matchPrice, 'DZD')}</bdi></span>` : '';
  const cheapestBadge = id === cheapestMatchId
    ? `<span class="badge b-open cheapest-badge">${icon('trophy')} ${esc(t.cheapestBadge ?? (curLang === 'ar' ? 'الأرخص' : 'Cheapest'))}</span>` : '';
  // Own row, bidi-segmented («<bdi>product</bdi> — في محل <bdi>store</bdi>»):
  // the text wraps/clamps inside the card and the badge wraps below it
  // instead of overflowing over the distance column (round-11 defect).
  const matchLine = matches.length
    ? `<span class="search-match-row"><span class="search-match-text">${icon('search')} ${bdi(matches[0])} — ${esc(matchInLabel())} ${bdi(s.name)}${matches.length > 1 ? ` <span class="num" dir="ltr">+${matches.length - 1}</span>` : ''}</span>${matchPriceHTML}${cheapestBadge}</span>` : '';
  // Distance + walking time on ONE clean line with icons (round 17 —
  // the old 80px side column clipped/wrapped «47 د مشيًا» badly).
  const routeLine = d != null
    ? `<span class="store-route"><span class="route-dist">${icon('route')} ${bdi(`${locIsReal() ? '' : '≈ '}${fmtDist(d, curLang)}`)}</span><span class="route-sep" aria-hidden="true">·</span><span class="route-eta">${icon('clock')} ${bdi(walkEta(d, curLang))}</span></span>` : '';
  return `<button class="store-card ${esc(id === S.selectedStoreId ? 'selected' : '')} ${esc(isOpenForGrouping(s) ? '' : 'is-closed')}" data-store="${esc(id)}" role="listitem">
    <span class="store-thumb rich">${cover ? `<img src="${esc(cover)}" alt="" loading="lazy" decoding="async">` : icon('store')}</span>
    <span class="store-info">
      <span class="store-name-row"><span class="store-name">${esc(s.name)}</span>${verifiedBadgeHTML(id)}${vipBadgesHTML(s)}${statusBadge(s)}${trustBadgeHTML(id)}</span>
      <span class="store-meta">${esc(storeCatLabel(s))}${s.subcategory ? ' · ' + esc(subcatLabel(s.subcategory)) : ''}${s.location?.address_name ? ` · ${icon('map-pin')} ${esc(s.location.address_name)}` : ''}</span>
      ${routeLine}
      ${matchLine}
      <span class="store-badges">
        ${r?.count ? `<span class="badge b-rate">${icon('star-filled')} ${num(`${r.avg.toFixed(1)} (${r.count})`)}</span>` : ''}
        ${offers ? `<span class="badge b-offers">${icon('tag')} ${bdi(`${offers} ${t.offersLbl}`)}</span>` : ''}
        ${s.has_delivery ? `<span class="badge b-del">${icon('truck')} ${t.deliversBadge}</span>` : ''}
        ${s.cod ? `<span class="badge b-cod">${icon('banknote')} ${t.codBadge}</span>` : ''}
        ${freshestAgeHTML(id)}
      </span>
    </span>
  </button>`;
}
let lastListSig = '';
let lastListBaseSig = '';
/* List pagination (round 19): at most 100 cards render at once;
   «عرض المزيد» reveals the next 100. DOM stays bounded at any
   catalog size. */
const LIST_PAGE = 100;
let listShown = LIST_PAGE;
export function renderStoreList() {
  const list = $('store-list'); if (!list) return;
  const ids = visibleStoreIds();
  animateCount($('store-count'), ids.length, n => storesAvailText(Math.round(n), curLang));
  $('panel-count').textContent = storesAvailText(ids.length, curLang);
  // r14 perf: tab returns re-rendered the whole list synchronously.
  // Skip the DOM rebuild when nothing visible changed.
  const prodVer = ids.reduce((a, id) => a + Object.values(S.productsCache[id] || {}).reduce((m, p) => Math.max(m, p.updated_at || 0), 0), 0);
  const baseSig = [ids.join(','), S.filters.q, S.filters.cat, S.filters.sort, S.filters.pricedOnly, curLang,
    S.loc.state, S.loc.lat?.toFixed(3), S.loc.lng?.toFixed(3),
    ids.reduce((a, id) => a + (S.stores[id]?.updated_at || 0), 0), prodVer].join('|');
  if (baseSig !== lastListBaseSig) { lastListBaseSig = baseSig; listShown = LIST_PAGE; }
  const sig = baseSig + '|' + listShown;
  if (sig === lastListSig && list.children.length) return;
  lastListSig = sig;
  if (!Object.keys(S.stores).length || (S.viewportLoading && !ids.length)) {
    // Round 25: a failed/timed-out viewport load shows an error
    // with Retry — the skeleton is only for loads still in flight.
    if (S.viewportLoadError && !S.viewportLoading) {
      list.innerHTML = emptyState('x-circle', t.loadErr, '',
        `<br><button class="btn-soft" id="btn-stores-retry">${t.retryLoad}</button>`);
      $('btn-stores-retry')?.addEventListener('click', () => { S.viewportLoadError = false; loadViewportStores({ force: true }).catch(() => {}); });
    } else list.innerHTML = skeletonCards(4);
    return;
  }
  if (!ids.length) {
    const sub = norm(S.filters.q)
      ? (t.searchNoMatchSub ?? (curLang === 'ar' ? 'لا توجد محلات أو منتجات مطابقة — امسح البحث لعرض كل المحلات' : 'No matching stores or products — clear the search to see all stores'))
      : (activeFilterCount() ? t.noResultsSub : (t.noStoresAreaSub ?? (curLang === 'ar' ? 'لا محلات في هذه المنطقة بعد — حرّك الخريطة أو قرّبها لاستكشاف مناطق أخرى' : 'No stores in this area yet — move or zoom the map to explore other areas')));
    list.innerHTML = emptyState('search', t.noResults, sub,
      `<br><button class="btn-soft" id="btn-clear-filters">${t.clearFilters}</button>`);
    $('btn-clear-filters')?.addEventListener('click', resetFilters);
    return;
  }
  computeCheapestMatch(ids);
  // Build render items (group headers + cards), then apply the
  // 100-card budget.
  const items = [];
  if (openFirstActive() && !norm(S.filters.q)) {
    const open = ids.filter(id => isOpenForGrouping(S.stores[id]));
    const closed = ids.filter(id => !isOpenForGrouping(S.stores[id]));
    if (open.length && closed.length) {
      const openLbl = t.openNowGroup ?? (curLang === 'ar' ? 'مفتوح الآن' : 'Open now');
      const closedLbl = t.closedNowGroup ?? (curLang === 'ar' ? 'مغلق الآن' : 'Closed now');
      items.push({ header: `<div class="sec-title">${icon('check-circle')} ${esc(openLbl)} <span class="num" dir="ltr">(${open.length})</span></div>` });
      open.forEach(id => items.push({ id }));
      items.push({ header: `<div class="sec-title">${icon('x-circle')} ${esc(closedLbl)} <span class="num" dir="ltr">(${closed.length})</span></div>` });
      closed.forEach(id => items.push({ id }));
    } else ids.forEach(id => items.push({ id }));
  } else ids.forEach(id => items.push({ id }));
  let html = '', cards = 0;
  for (const it of items) {
    if (cards >= listShown) break;
    if (it.header) { html += it.header; continue; }
    html += storeCardHTML(it.id);
    cards++;
  }
  const totalCards = items.filter(i => i.id).length;
  if (cards < totalCards || (items.filter(i => i.id).length > cards)) {
    const remaining = ids.length - Math.min(ids.length, listShown);
    if (remaining > 0) html += `<button class="btn-soft btn-list-more" id="btn-list-more">${esc(t.loadMore)} <span class="num" dir="ltr">(${remaining})</span></button>`;
  }
  list.innerHTML = html;
  $('btn-list-more')?.addEventListener('click', () => { listShown += LIST_PAGE; lastListSig = ''; renderStoreList(); });
  staggerIn(list.querySelectorAll('.store-card'));
  refreshEmptyHint();
  schedulePrefetch(ids.slice(0, 10));
}
/* Round 25 prefetch: the first rendered stores' products load at
   idle time so opening one is instant. In-flight dedupe in
   ensureProducts makes this free when the viewport loader or a
   tap already asked; concurrency stays low (2) so prefetch never
   competes with the user's own navigation. */
let prefetchScheduled = false;
function schedulePrefetch(ids) {
  const todo = (ids || []).filter(id => S.stores[id] && !S.productsLoadedFor.has(id));
  if (!todo.length || prefetchScheduled) return;
  prefetchScheduled = true;
  const run = () => {
    prefetchScheduled = false;
    let ix = 0;
    const worker = async () => { while (ix < todo.length) { const id = todo[ix++]; await ensureProducts(id).catch(() => {}); } };
    Promise.all([worker(), worker()]).then(() => { renderOffers(); }).catch(() => {});
  };
  if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 2500 });
  else setTimeout(run, 350);
}
export function renderCatRow() {
  const grid = $('f-cat-grid'); if (!grid) return;
  grid.innerHTML = CATEGORY_IDS.map(id =>
    `<button class="cat-cell ${esc(id === S.filters.cat ? 'active' : '')}" data-cat="${esc(id)}"><span class="ico">${id === 'all' ? icon('store') : catIcon(id)}</span><span class="lbl">${esc(catLabel(id))}</span></button>`).join('');
  const subs = SUBCATS[S.filters.cat] || [];
  const row = $('f-subcat-row');
  if (row) {
    row.innerHTML = subs.length ? subs.map(sc =>
      `<button class="chip ${esc(S.filters.subcat === sc ? 'active' : '')}" data-subcat="${esc(sc)}">${esc(subcatLabel(sc))}</button>`).join('') : '';
    row.hidden = !subs.length;
  }
}

/* ── Offers strip (أكبر تخفيضات اليوم) ── */
export function renderOffers() {
  const strip = $('offers-strip');
  // Round 26: dismissed for the day stays dismissed.
  if (localStorage.getItem('lango_deals_dismissed') === new Date().toISOString().slice(0, 10)) { strip.hidden = true; lastStripH = 0; return; }
  const deals = [];
  // Viewport-scoped (round 17): deals come from this region's stores.
  // Round 19: only frequency-gated featured offers enter the strip
  // (founders weekly, VIP monthly); other discounts still show on
  // their cards and in the drawer.
  // Round 26: confirmed stores only — the localStorage cache paint
  // must never resurrect a deleted store's deal (Dirasa card).
  for (const sid of viewportStoreIds()) {
    if (!S.confirmedStores.has(sid)) continue;
    const prods = S.productsCache[sid] || {};
    const s = S.stores[sid]; if (!s || s.suspended) continue;
    for (const [pid, p] of Object.entries(prods)) {
      if (hasOffer(p) && p.in_stock && !p.hide_price && p.offerFeatured && tierActive(s))
        deals.push({ sid, pid, p, pct: discountPct(p), storeName: s.name, cur: storeCurrency(s) });
    }
  }
  deals.sort((a, b) => b.pct - a.pct);
  if (!deals.length) { strip.hidden = true; lastStripH = 0; return; }
  strip.hidden = false;
  $('offers-count').textContent = deals.length;
  $('offers-scroll').innerHTML = deals.slice(0, 12).map(d => {
    const img = prodThumb(d.p);
    return `<button class="offer-card" data-offer-store="${esc(d.sid)}" data-offer-prod="${esc(d.pid)}">
      <span class="offer-thumb">${img ? `<img src="${esc(img)}" alt="" loading="lazy" decoding="async">` : catIcon(d.p.category)}</span>
      <span style="flex:1;min-width:0">
        <span class="offer-name">${esc(d.p.name)}</span>
        <span class="offer-store">${esc(d.storeName)}</span>
        <span class="offer-prices"><span class="offer-price"><bdi>${fmtCur(effPrice(d.p), d.cur)}</bdi></span><span class="offer-old"><bdi>${fmtCur(d.p.price, d.cur)}</bdi></span><span class="offer-pct">-${d.pct}%</span></span>
      </span>
    </button>`;
  }).join('');
  // Round 26: the strip now appears only after server confirmation,
  // which can land after the user scrolled — compensate the list
  // scroll by the strip's height delta so cards never jump under
  // the user's finger/nav.
  const list = $('store-list');
  const newH = strip.offsetHeight;
  if (list && list.scrollTop > 0 && newH !== lastStripH) list.scrollTop += newH - lastStripH;
  lastStripH = newH;
}
let lastStripH = 0;

/* ── Products loading ──
   Round 25: one in-flight fetch per store (prefetch, viewport
   badges and the drawer share it), an 8s hard bound, and a
   cache-first read for instant drawer opens. */
const productsInFlight = new Map(); // storeId -> Promise<products>
export function cachedProducts(storeId) {
  if (S.productsCache[storeId]) return S.productsCache[storeId];
  const cached = loadFromCache();
  return cached?.products?.[storeId] || null;
}
export async function ensureProducts(storeId, { force = false } = {}) {
  if (!force && S.productsCache[storeId]) { S.productsLoadedFor.add(storeId); return S.productsCache[storeId]; }
  if (productsInFlight.has(storeId)) return productsInFlight.get(storeId);
  const run = (async () => {
    if (!navigator.onLine) {
      const cached = cachedProducts(storeId);
      if (cached) { S.productsCache[storeId] = cached; S.productsLoadedFor.add(storeId); return cached; }
    }
    try {
      const prods = await withTimeout(Data.getProducts(storeId), 8000);
      S.productsCache[storeId] = prods;
      S.productsLoadedFor.add(storeId);
      saveProdToCache(storeId, prods);
      return prods;
    } catch {
      const cached = cachedProducts(storeId);
      if (cached) { S.productsCache[storeId] = cached; S.productsLoadedFor.add(storeId); return cached; }
      throw new Error('load');
    } finally { productsInFlight.delete(storeId); }
  })();
  productsInFlight.set(storeId, run);
  return run;
}
/* Bounded per-store product loading (round 17 — replaces the old
   whole-products-tree download). Concurrency-capped; already-loaded
   stores are skipped, so repeat calls are free. */
export async function ensureProductsFor(ids, cap = 200) {
  const todo = (ids || []).filter(id => S.stores[id] && !S.productsLoadedFor.has(id)).slice(0, cap);
  if (!todo.length) return;
  let ix = 0;
  const worker = async () => {
    while (ix < todo.length) {
      const id = todo[ix++];
      await ensureProducts(id).catch(() => {});
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, todo.length) }, worker));
  renderOffers();
  checkWatchlist(); checkOfferAlerts();
}
/* Products for the nearest viewport stores (badges + offers strip). */
export async function ensureViewportProducts(cap = 80) {
  const ids = viewportStoreIds()
    .sort((a, b) => (distTo(S.stores[a]) ?? 1e9) - (distTo(S.stores[b]) ?? 1e9))
    .slice(0, cap);
  await ensureProductsFor(ids, cap);
  renderStoreList();
}
/* Search widening (round 17): substring search runs over the loaded
   region's products; the server product_index (name-prefix range
   query, bounded) pulls in matching stores from other regions so a
   product search never requires downloading every product. */
let searchSeq = 0;
export async function ensureSearchProducts(q) {
  const nq = norm(q);
  if (!nq) return;
  const seq = ++searchSeq;
  await ensureProductsFor(viewportStoreIds(), 200);
  if (seq !== searchSeq) return;
  let hits = [];
  try { hits = await Data.searchProductIndex(nq, 50); } catch { /* index unavailable → loaded-region search only */ }
  if (seq !== searchSeq || !hits.length) return;
  const hitStoreIds = [...new Set(hits.map(h => h.storeId).filter(Boolean))];
  for (const id of hitStoreIds.slice(0, 24)) {
    if (S.stores[id]) { S.searchExtraIds.add(id); continue; }
    const s = await Data.getStore(id).catch(() => null);
    if (s && !s.suspended) { S.stores[id] = s; S.confirmedStores.add(id); S.searchExtraIds.add(id); }
  }
  await ensureProductsFor(hitStoreIds, 50);
  if (seq !== searchSeq) return;
  // Round 26 verification: an index hit is a claim, not proof. The
  // index held ~400 entries for deleted stores (18 Dec) and entries
  // for edited/deleted products — each hit store must now show a
  // real matching product, and the verified pid is remembered so
  // the drawer can highlight exactly what global search matched.
  S.searchMatchPid.clear();
  for (const h of hits) {
    if (!h.storeId || !h.pid || S.searchMatchPid.has(h.storeId)) continue;
    const rec = matchedProductRecords(h.storeId, q).find(r => r.pid === h.pid);
    if (rec) S.searchMatchPid.set(h.storeId, rec.pid);
  }
  for (const id of hitStoreIds) {
    if (!S.productsLoadedFor.has(id)) continue;
    if (!matchedProductRecords(id, q).length) S.searchExtraIds.delete(id); // claim did not survive verification
  }
}
export async function loadRatingsSummaries(ids = viewportStoreIds()) {
  const todo = (ids || []).filter(id => !S.ratingsCache[id]);
  await Promise.all(todo.map(async id => {
    try {
      const r = await Data.getRatings(id);
      const vals = Object.values(r);
      if (vals.length) S.ratingsCache[id] = { avg: vals.reduce((a, x) => a + x.stars, 0) / vals.length, count: vals.length };
    } catch { /* ignore */ }
  }));
  renderStoreList();
}

/* ── Drawer ── */
export async function openDrawer(storeId) {
  const s = S.stores[storeId]; if (!s) return;
  S.selectedStoreId = storeId; S.drawerStoreId = storeId;
  S.drawerCat = 'all'; S.drawerOffersOnly = false;
  $('d-search').value = '';
  $('d-offers-toggle').classList.remove('on');
  renderDrawerHeader(s);
  $('d-total').textContent = '–'; $('d-avail').textContent = '–'; $('d-offers-n').textContent = '–';
  $('d-cats').innerHTML = '';
  openSheet('store-drawer');
  emit('filters:changed');
  loadDrawerRating(storeId);
  // Round 25 cache-first: known products paint instantly; the
  // network refresh lands behind them and re-renders only when
  // something actually changed. No cache → skeleton, bounded by
  // ensureProducts' 8s deadline, then the error state below.
  const cached = cachedProducts(storeId);
  const paintFrom = prods => {
    S.drawerProducts = prods;
    // Arrived from a global product search: pre-fill the drawer search so
    // the matched product is what the user sees first.
    const gq = S.filters.q.trim();
    if (gq && Object.values(prods).some(p => matchesQuery(`${p.name || ''} ${p.specs?.brand || ''} ${p.barcode || ''}`, norm(gq))))
      $('d-search').value = gq;
    renderDrawerProducts();
  };
  if (cached) paintFrom(cached);
  else $('d-products').innerHTML = skeletonCards(3);
  try {
    const fresh = await ensureProducts(storeId, { force: true });
    if (S.drawerStoreId !== storeId) return;
    if (!cached || JSON.stringify(fresh) !== JSON.stringify(cached)) paintFrom(fresh);
  } catch {
    if (S.drawerStoreId !== storeId) return;
    if (cached) return; // stale-but-real products stay on screen
    $('d-products').innerHTML = emptyState('x-circle', t.loadErr, '',
      `<br><button class="btn-soft" id="btn-drawer-retry">${t.retryLoad}</button>`);
    $('btn-drawer-retry')?.addEventListener('click', () => openDrawer(storeId));
  }
}
function renderDrawerHeader(s) {
  const d = distTo(s);
  const cover = storeThumb(s);
  const fav = S.favorites.includes(S.drawerStoreId);
  const following = (S.myFollows || []).includes(S.drawerStoreId);
  const hours = s.status_mode === 'auto' && s.opening_time && s.closing_time
    ? `<div class="drawer-meta">${icon('clock')} ${t.hoursLbl}: ${num(`${s.opening_time} – ${s.closing_time}`)}</div>` : '';
  const accent = s.accent && tierOf(s) === 'founder' ? ` style="--store-accent:${esc(s.accent)}"` : '';
  $('drawer-header').innerHTML = `
    ${cover ? `<div class="cover-banner"${accent}><img id="d-cover-img" src="${esc(cover)}" alt="" decoding="async" data-img-fallback="parent"><div class="cover-name">${esc(s.name)}</div></div>` : ''}
    <div class="drawer-head"${accent}>
      <span class="drawer-ico">${cover ? `<img id="d-ico-img" src="${esc(cover)}" alt="" decoding="async">` : icon('store')}</span>
      <div style="flex:1;min-width:0">
        <div class="drawer-name">${esc(s.name)} ${verifiedBadgeHTML(S.drawerStoreId)} ${vipBadgesHTML(s)}${s.tierRank && !s.testStore ? `<span class="store-number" title="${esc(t.storeNumber(s.tierRank))}">#${s.tierRank}</span>` : ''} ${statusBadge(s)} ${trustBadgeHTML(S.drawerStoreId, { full: true })}</div>
        ${trustDetailHTML(S.drawerStoreId)}
        <div class="drawer-meta">${esc(catLabel(s.category))}${s.location?.address_name ? ` · ${icon('map-pin')} ${esc(s.location.address_name)}` : ''}</div>
        ${d != null ? `<div class="drawer-meta">${icon('route')} ${bdi(`${locIsReal() ? '' : '≈ '}${fmtDist(d, curLang)}`)} · ${bdi(walkEta(d, curLang))}</div>` : ''}
        ${s.phone ? `<div class="drawer-meta">${icon('phone')} <a href="tel:${esc(s.phone)}" dir="ltr" class="num">${esc(s.phone)}</a></div>` : ''}
        ${hours}
        <span class="store-badges">
          ${s.has_delivery ? `<span class="badge b-del">${icon('truck')} ${t.deliversBadge}</span>` : ''}
          ${s.cod ? `<span class="badge b-cod">${icon('banknote')} ${t.codBadge}</span>` : ''}
          <span class="badge b-followers" id="d-followers" hidden></span>
        </span>
      </div>
      <button class="btn-fav" id="d-fav-btn" aria-label="${esc(t.favorite)}" title="${esc(t.favorite)}">${icon(fav ? 'heart-filled' : 'heart')}</button>
      <button class="sheet-x" data-close aria-label="${esc(t.close)}" title="${esc(t.close)}">${icon('x')}</button>
    </div>
    <div class="contact-row">
      ${s.whatsapp ? `<button class="btn-wa" id="d-wa">${icon('message-circle')} ${t.whatsapp}</button>` : ''}
      ${s.phone ? `<button class="btn-call" id="d-call">${icon('phone')} ${t.callBtn}</button>` : ''}
      ${s.location?.lat ? `<button class="btn-nav" id="d-nav">${icon('route')} ${t.navigate}</button>` : ''}
      <button class="btn-follow ${esc(following ? 'on' : '')}" id="d-follow">${icon(following ? 'check' : 'bell')} ${esc(following ? t.followingLbl : t.followLbl)}</button>
      <button class="btn-share" id="d-share" aria-label="${esc(t.share)}" title="${esc(t.share)}">${icon('share')}</button>
    </div>
    <div class="rating-line" id="d-rating-line">
      <span class="stars-row" id="d-stars"></span>
      <span class="rating-avg num" id="d-rating-avg" dir="ltr"></span>
      <span class="rating-count num" id="d-rating-count" dir="ltr"></span>
      <button class="btn-rate" id="d-rate">${icon('star')} ${t.rateStore}</button>
    </div>`;
  $('d-fav-btn').addEventListener('click', () => toggleFavorite(S.drawerStoreId));
  $('d-wa')?.addEventListener('click', () => { Data.bumpStoreStat(S.drawerStoreId, 'whatsapp'); window.open(`https://wa.me/${String(s.whatsapp).replace(/\D/g, '')}`, '_blank'); });
  $('d-call')?.addEventListener('click', () => { Data.bumpStoreStat(S.drawerStoreId, 'calls'); location.href = `tel:${s.phone}`; });
  $('d-nav')?.addEventListener('click', () => { closeSheet('store-drawer'); startNavigation(S.drawerStoreId); });
  $('d-rate').addEventListener('click', () => emit('rating:open', S.drawerStoreId));
  $('d-share').addEventListener('click', () => shareText('LanGo', t.shareStoreText(s.name, s.location?.address_name), location.href.split('#')[0]));
  $('d-follow')?.addEventListener('click', async () => {
    const sid = S.drawerStoreId;
    const isF = (S.myFollows || []).includes(sid);
    try {
      if (isF) { await Data.unfollowStore(sid); S.myFollows = (S.myFollows || []).filter(x => x !== sid); toast(t.unfollowedLbl); }
      else { await Data.followStore(sid); S.myFollows = [...(S.myFollows || []), sid]; toast(t.followedLbl); }
      if (S.drawerStoreId === sid) renderDrawerHeader(S.stores[sid]);
    } catch (e) { toast(saveErrText(e)); }
  });
  // Full photo swap (round 19): thumb paints instantly, full loads on demand.
  if (s.photoRef) {
    const sid = S.drawerStoreId;
    Data.getPhoto(s.photoRef).then(full => {
      if (!full || S.drawerStoreId !== sid) return;
      const ci = $('d-cover-img'); if (ci) ci.src = full;
      const ii = $('d-ico-img'); if (ii) ii.src = full;
    }).catch(() => {});
  }
  Data.getFollowerCount(S.drawerStoreId).then(n => {
    const el = $('d-followers');
    if (el && n > 0) { el.hidden = false; el.innerHTML = `${icon('users')} ${esc(t.followersN(n))}`; }
  }).catch(() => {});
}
async function loadDrawerRating(storeId) {
  try {
    const r = await Data.getRatings(storeId);
    const vals = Object.values(r);
    if (!vals.length) { $('d-stars').innerHTML = ''; $('d-rating-avg').textContent = ''; $('d-rating-count').textContent = ''; return; }
    const avg = vals.reduce((a, x) => a + x.stars, 0) / vals.length;
    S.ratingsCache[storeId] = { avg, count: vals.length };
    $('d-stars').innerHTML = starsHTML(avg);
    $('d-rating-avg').textContent = (Math.round(avg * 10) / 10).toFixed(1);
    $('d-rating-count').textContent = `(${vals.length})`;
  } catch { /* ignore */ }
}
export function toggleFavorite(storeId) {
  const adding = !S.favorites.includes(storeId);
  S.favorites = adding ? [...S.favorites, storeId] : S.favorites.filter(id => id !== storeId);
  saveFavorites();
  const btn = $('d-fav-btn');
  if (btn && S.drawerStoreId === storeId) {
    btn.innerHTML = icon(adding ? 'heart-filled' : 'heart');
    btn.classList.remove('popping'); void btn.offsetWidth; btn.classList.add('popping');
    heartPop(btn);
  }
  toast(adding ? t.favAdded : t.favRemoved, 3400);
  renderFavorites();
}
/* Price-drop chip («▼ انخفض 12%»): compares the current effective price
   with the previous distinct price-history point. Histories are fetched
   lazily per drawer (cached for the session) and patched into the cards,
   so list rendering never waits on the network. */
const dropCache = new Map(); // `${sid}/${pid}` -> pct (0 = no drop)
let reportCtx = null; // product being reported (round 12 report loop)
function priceDropPct(p, hist) {
  if (!p || p.hide_price || !hist?.length) return 0;
  const eff = effPrice(p);
  if (!(eff > 0)) return 0;
  const pts = [...hist].sort((a, b) => a.ts - b.ts).filter(h => h.price > 0);
  if (!pts.length) return 0;
  // Previous price: if the last history point is the current price, the
  // point before it is the comparison; otherwise the last point is.
  const last = pts[pts.length - 1];
  const prev = Math.abs(last.price - eff) < 0.5 ? pts[pts.length - 2]?.price : last.price;
  if (!prev || prev <= eff) return 0;
  const pct = Math.round((1 - eff / prev) * 100);
  return pct >= 1 ? pct : 0;
}
const dropChipHTML = pct => pct
  ? `<span class="badge b-open price-drop-chip">▼ ${esc(t.priceDrop?.(pct) ?? (curLang === 'ar' ? `انخفض ${pct}%` : `Down ${pct}%`))}</span>` : '';
async function annotatePriceDrops(storeId, prodIds) {
  const todo = prodIds.filter(pid => !dropCache.has(`${storeId}/${pid}`));
  if (todo.length) {
    await Promise.all(todo.map(async pid => {
      try {
        const hist = await Data.getPriceHistory(storeId, pid);
        dropCache.set(`${storeId}/${pid}`, priceDropPct(S.drawerProducts?.[pid], hist));
      } catch { dropCache.set(`${storeId}/${pid}`, 0); }
    }));
  }
  if (S.drawerStoreId !== storeId) return; // drawer moved on meanwhile
  for (const pid of prodIds) {
    const pct = dropCache.get(`${storeId}/${pid}`);
    if (!pct) continue;
    const card = document.querySelector(`#d-products [data-prod="${CSS.escape(pid)}"] .prod-trust`);
    if (card && !card.querySelector('.price-drop-chip')) card.insertAdjacentHTML('beforeend', dropChipHTML(pct));
  }
}
function prodCardHTML(p) {
  const offer = hasOffer(p);
  const img = prodThumb(p);
  const store = S.stores[S.drawerStoreId];
  const cur = storeCurrency(store);
  const dropPct = dropCache.get(`${S.drawerStoreId}/${p.id}`) || 0;
  const unpriced = isUnpriced(p);
  const priceHTML = p.hide_price
    ? `<span style="font-size:11.5px;color:var(--muted);font-weight:700">${t.callPrice}</span>`
    : unpriced
      ? `<span class="chip-noprice">${esc(isNegotiableCat(p.category || store?.category) ? t.negotiablePrice : t.noPrice)}</span>`
      : `<span class="prod-price ${esc(priceAgeMs(p) > STALE_MS ? 'stale' : '')}"><bdi>${fmtCur(effPrice(p), cur)}</bdi></span>${offer ? `<span class="prod-old"><bdi>${fmtCur(p.price, cur)}</bdi></span>` : ''}`;
  return `<button class="prod-card" data-prod="${esc(p.id)}">
    <span class="prod-thumb">${img ? `<img src="${esc(img)}" alt="" loading="lazy" decoding="async">` : catIcon(p.category)}
      ${offer ? `<span class="badge-offer">-${discountPct(p)}%</span>` : ''}${!p.in_stock ? `<span class="badge-out">${t.outStock}</span>` : ''}${p.pinned ? `<span class="badge-pin">${icon('pin')}</span>` : ''}</span>
    <span style="flex:1;min-width:0">
      <span class="prod-name">${esc(p.name)}</span>
      <span class="prod-cat">${esc(catLabel(p.category))}${p.subcategory ? ' · ' + esc(subcatLabel(p.subcategory)) : ''}${p.specs?.year ? ' · ' + esc(p.specs.year) : ''}${p.specs?.brand ? ' · ' + esc(p.specs.brand) : ''}</span><br>
      ${priceHTML}
      <span class="prod-trust"><span class="trust-tag">${icon('check')} ${t.priceFromMerchant}</span>${freshnessHTML(p)}${underReviewHTML(S.drawerStoreId, p.id)}${dropChipHTML(dropPct)}</span>
    </span>
    ${store?.whatsapp && p.in_stock ? `<span class="btn-prod-wa" data-wa="${esc(store.whatsapp)}" aria-label="${esc(t.whatsapp)}" title="${esc(t.whatsapp)}">${icon('message-circle')}</span>` : ''}
  </button>`;
}
/* «ابحث في كل المحلات»: hand the drawer query to the global search, close
   the drawer, and land on the stores view with the matching stores fitted
   on the map (app.js switches the tab on 'search:global'). */
export function searchAllStores(q) {
  const query = String(q ?? '').trim(); if (!query) return;
  S.filters.q = query;
  saveRecentSearch(query);
  closeSheet('store-drawer');
  syncFilterUI();
  emit('search:global', query);
  applyFilters();
  // The tab switch slides the side panel over the map (350ms): re-measure
  // and replay the match framing with the panel accounted for, once the
  // slide has settled (timers inside refreshMapAndRefit, animation×0 safe).
  refreshMapAndRefit(false);
}
let drawerRenderToken = 0; // round 25: supersedes stale progressive-render chunks
export function renderDrawerProducts() {
  const prods = Object.entries(S.drawerProducts).map(([id, p]) => ({ id, ...p }));  const rawQ = $('d-search').value.trim();
  const q = norm(rawQ);
  // The «found elsewhere» hint uses loaded-region products + product_names;
  // ensure this region's products in the background, then re-render once.
  if (q && viewportStoreIds().some(id => !S.productsLoadedFor.has(id)))
    ensureProductsFor(viewportStoreIds(), 200).then(() => { if (S.drawerStoreId) renderDrawerProducts(); }).catch(() => {});
  const filtered = prods.filter(p => {
    if (S.drawerCat !== 'all' && p.category !== S.drawerCat) return false;
    if (q && !matchesQuery(`${p.name || ''} ${p.specs?.brand || ''} ${p.barcode || ''}`, q)) return false;
    if (S.drawerOffersOnly && !hasOffer(p)) return false;
    return true;
  });
  // Round 26: the product global search verified for this store is
  // never filtered out of its own drawer — matcher drift between
  // the index claim and the drawer filter must not strand the user
  // on «لا توجد نتائج» inside a store search just recommended.
  const matchPid = S.searchMatchPid.get(S.drawerStoreId);
  if (q && matchPid && !filtered.some(p => p.id === matchPid)) {
    const rec = prods.find(p => p.id === matchPid);
    if (rec) filtered.unshift(rec);
  }
  $('d-total').textContent = prods.length;
  $('d-avail').textContent = prods.filter(p => p.in_stock).length;
  $('d-offers-n').textContent = prods.filter(hasOffer).length;
  const cats = ['all', ...new Set(prods.map(p => p.category).filter(Boolean))];
  $('d-cats').innerHTML = cats.map(c =>
    `<button class="cat-chip ${esc(c === S.drawerCat ? 'active' : '')}" data-dcat="${esc(c)}">${c === 'all' ? icon('store') : catIcon(c)} ${esc(catLabel(c))}</button>`).join('');
  // Round 19 ordering: pinned first (tier benefit), then priced
  // available, priced out-of-stock, and unpriced last in their own
  // muted section — unpriced never outrank priced products.
  const pinned = filtered.filter(p => p.pinned);
  const rest = filtered.filter(p => !p.pinned);
  const avail = rest.filter(p => p.in_stock && !isUnpriced(p));
  const out = rest.filter(p => !p.in_stock && !isUnpriced(p));
  const unpriced = rest.filter(isUnpriced);
  // Round 25 progressive render: section shells paint at once, the
  // first 12 cards render immediately, the rest append in chunks
  // of 12 on timers (animation-scale ×0 safe — no rAF dependence
  // for correctness, rAF only paces the chunks). A render token
  // stops stale chunks when the drawer re-renders mid-append.
  const sections = [];
  if (pinned.length) sections.push({ wrap: '', items: pinned });
  if (avail.length) sections.push({ wrap: `<div class="sec-title">${t.availSec(avail.length)}</div>`, items: avail });
  if (out.length) sections.push({ wrap: `<div class="sec-out"><div class="sec-title">${t.outSec(out.length)}</div>`, close: '</div>', items: out });
  if (unpriced.length) sections.push({ wrap: `<div class="sec-unpriced"><div class="sec-title">${esc(t.unpricedSection)} <span class="num" dir="ltr">(${unpriced.length})</span></div>`, close: '</div>', items: unpriced });
  let html = '';
  if (!filtered.length) {
    if (q) {
      // In-store dead end (round-10 defect: «Bifa» inside «New»): offer the
      // global search with the same query, noting when other stores carry it.
      const elsewhere = Object.keys(S.stores).filter(id =>
        id !== S.drawerStoreId && !S.stores[id].suspended && matchedProductsFor(id, rawQ).length).length;
      const sub = elsewhere
        ? (t.searchFoundElsewhere?.(elsewhere) ?? (curLang === 'ar' ? `متاح في ${elsewhere} محل آخر` : `Available at ${elsewhere} other store${elsewhere === 1 ? '' : 's'}`))
        : (t.searchElsewhereHint ?? (curLang === 'ar' ? 'قد يكون متاحًا في محل آخر' : 'It may be available at another store'));
      const btn = t.searchAllStores ?? (curLang === 'ar' ? 'ابحث في كل المحلات' : 'Search all stores');
      html = emptyState('search', t.noResults, sub,
        `<br><button class="btn-primary small" id="btn-search-all-stores">${icon('search')} ${esc(btn)}</button>`);
    } else html = emptyState('search', t.noResults, t.noResultsSub);
  }
  const token = ++drawerRenderToken;
  if (!filtered.length) {
    $('d-products').innerHTML = html;
    $('btn-search-all-stores')?.addEventListener('click', () => searchAllStores(rawQ));
    return;
  }
  $('d-products').innerHTML = sections.map((s, i) =>
    `${s.wrap}<div class="prods-list" data-sec="${esc(i)}"></div>${s.close || ''}`).join('');
  const flat = sections.flatMap((s, i) => s.items.map(p => ({ sec: i, p })));
  const CHUNK = 12;
  let ix = 0;
  const appendChunk = () => {
    if (token !== drawerRenderToken) return; // superseded render
    const host = $('d-products');
    if (!host) return;
    const end = Math.min(flat.length, ix + CHUNK);
    let sec = -1, buf = '';
    const flush = () => { if (buf) host.querySelector(`[data-sec="${esc(sec)}"]`)?.insertAdjacentHTML('beforeend', buf); buf = ''; };
    for (; ix < end; ix++) {
      if (flat[ix].sec !== sec) { flush(); sec = flat[ix].sec; }
      buf += prodCardHTML(flat[ix].p);
    }
    flush();
    // Round 26: ring the globally-matched product as soon as its
    // chunk lands and bring it into view (timers only — safe at
    // animation scale ×0; scrollIntoView without smooth behavior).
    if (matchPid) {
      const card = [...host.querySelectorAll('[data-prod]')].find(el => el.dataset.prod === matchPid);
      if (card && !card.classList.contains('match-highlight')) {
        card.classList.add('match-highlight');
        card.scrollIntoView({ block: 'nearest' });
      }
    }
    if (ix < flat.length) {
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => setTimeout(appendChunk, 0));
      else setTimeout(appendChunk, 0);
    } else {
      annotatePriceDrops(S.drawerStoreId, filtered.map(p => p.id)).catch(() => {});
    }
  };
  appendChunk();
}

/* ── Product detail ── */
// Basket control: plain add button, morphing into a − qty + stepper once the
// product is in the basket (quantity 0 removes it, with undo toast).
function basketControlHTML(name) {
  const q = basketQty(name);
  if (!q) return `<button class="btn-soft2" id="pd-basket">${icon('basket')} ${t.addToBasket}</button>`;
  return `<span class="pd-stepper" role="group" aria-label="${esc(t.qtyLbl)}">
    <button class="qty-btn" data-pd-qty="-1" aria-label="${esc(t.decrease)}" title="${esc(t.decrease)}">${icon('minus')}</button>
    <span class="pd-stepper-n">${icon('basket')} ${q}</span>
    <button class="qty-btn" data-pd-qty="1" aria-label="${esc(t.increase)}" title="${esc(t.increase)}">${icon('plus')}</button>
  </span>`;
}
export async function openProdDetail(storeId, prodId) {
  const store = S.stores[storeId];
  const prods = S.productsCache[storeId] || await ensureProducts(storeId).catch(() => ({}));
  const p = prods[prodId]; if (!p) return;
  S.drawerStoreId = storeId; S.drawerProducts = prods;
  Data.incrementViews(storeId, prodId);
  const offer = hasOffer(p);
  const img = prodThumb(p);
  const cur = storeCurrency(store);
  const unpriced = isUnpriced(p);
  const mySug = (() => { try { return JSON.parse(localStorage.getItem('lango_my_suggestions') || '{}')[`${storeId}/${prodId}`]; } catch { return null; } })();
  const d = distTo(store);
  const r = S.ratingsCache[storeId];
  const inB = isInBasket(p.name);
  const watching = isWatching(storeId, prodId);
  $('prod-sheet-body').innerHTML = `
    <div class="sheet-head"><span>${esc(store?.name || '')}</span><button class="sheet-x" data-close aria-label="${esc(t.close)}" title="${esc(t.close)}">${icon('x')}</button></div>
    <div id="pd-media">${img ? `<img class="pd-img" src="${esc(img)}" alt="" data-img-fallback="sibling"><div class="pd-img-ph" hidden>${catIcon(p.category)}</div>`
          : `<div class="pd-img-ph">${catIcon(p.category)}</div>`}</div>
    <div class="pd-name">${esc(p.name)}</div>
    <div class="drawer-meta">${esc(catLabel(p.category))}${p.subcategory ? ' · ' + esc(subcatLabel(p.subcategory)) : ''}${p.barcode ? ` · ${num(p.barcode)}` : ''}</div>
    ${p.specs && Object.keys(p.specs).length ? `<div class="spec-row">${Object.entries(p.specs).filter(([, v]) => v !== '' && v != null).map(([k, v]) => `<span class="spec-chip"><b>${esc(specLabel(k))}:</b> ${bdi(v)}</span>`).join('')}</div>` : ''}
    <div style="display:flex;align-items:center;gap:11px;margin-top:9px;flex-wrap:wrap">
      ${p.hide_price ? `<span style="font-size:16px;color:var(--muted);font-weight:800">${t.callPrice}</span>`
        : unpriced ? `<span class="chip-noprice lg">${esc(isNegotiableCat(p.category || store?.category) ? t.negotiablePrice : t.noPrice)}</span>`
        : `<span class="pd-price"><bdi>${fmtCur(effPrice(p), cur)}</bdi></span>${fmtApprox(effPrice(p), cur) ? `<span class="comp-approx"><bdi>${esc(fmtApprox(effPrice(p), cur))}</bdi></span>` : ''}${offer ? `<span class="prod-old" style="font-size:13px"><bdi>${fmtCur(p.price, cur)}</bdi></span><span class="offer-pct">-${discountPct(p)}%</span>` : ''}`}
      <span id="pd-drop-chip">${dropChipHTML(dropCache.get(`${storeId}/${prodId}`) || 0)}</span>
      <span class="badge ${esc(p.in_stock ? 'b-open' : 'b-closed')}">${p.in_stock ? t.inStock : t.outStock}</span>
    </div>
    ${unpriced ? `<div class="pd-suggest">
      ${mySug ? `<span class="sug-chip">${icon('tag')} ${esc(t.suggestedPrice(fmtCur(mySug, cur)))}</span>` : ''}
      <button class="btn-soft2" id="pd-suggest">${icon('tag')} ${esc(t.sawPriceBtn)}</button>
    </div>` : ''}
    <div class="prod-trust" style="margin-top:7px"><span class="trust-tag">${icon('check')} ${t.priceFromMerchant}</span>${freshnessHTML(p)}${underReviewHTML(storeId, prodId)}</div>
    ${p.description ? `<div class="pd-desc">${esc(p.description)}</div>` : ''}
    <div id="pd-history"></div>
    <button class="pd-store" id="pd-store-btn">
      <span>${icon('store')}</span>
      <span style="flex:1;min-width:0">
        <span style="display:block;font-size:11px;color:var(--muted)">${t.storeLbl}</span>
        <span style="display:block;font-size:14px;font-weight:800">${esc(store?.name || '')}</span>
        <span style="display:block;font-size:11px;color:var(--muted)">${store?.location?.address_name ? `${icon('map-pin')} ${esc(store.location.address_name)}` : ''}${d != null ? ` · ${bdi(`${locIsReal() ? '' : '≈ '}${fmtDist(d, curLang)}`)}` : ''}${r?.count ? ` · ${icon('star-filled')} ${num(`${r.avg.toFixed(1)} (${r.count})`)}` : ''}</span>
      </span>
      ${store ? statusBadge(store) : ''}
    </button>
    <div class="contact-row">
      ${store?.whatsapp ? `<button class="btn-wa" id="pd-wa">${icon('message-circle')} ${t.whatsapp}</button>` : ''}
      ${store?.phone ? `<button class="btn-call" id="pd-call">${icon('phone')} ${t.callBtn}</button>` : ''}
      ${store?.location?.lat ? `<button class="btn-nav" id="pd-nav">${icon('route')} ${t.navigate}</button>` : ''}
    </div>
    <div class="pd-actions">
      <span id="pd-basket-wrap">${basketControlHTML(p.name)}</span>
      <button class="btn-soft2 ${esc(watching ? 'on' : '')}" id="pd-watch">${icon('bell')} ${watching ? t.watching : t.watchPrice}</button>
      <button class="btn-soft2" id="pd-share">${icon('share')} ${t.share}</button>
    </div>
    <div class="pd-actions">
      <button class="btn-soft2" id="pd-confirm">${icon('badge-check')} ${t.priceCorrect}</button>
    </div>
    <div id="pd-also"></div>
    <button class="report-link" id="pd-report">${icon('flag')} ${t.reportPrice}</button>`;
  openSheet('prod-sheet');
  // Full photo swap (round 19): thumb paints instantly, full on demand.
  if (p.image_ref) {
    Data.getPhoto(p.image_ref).then(full => {
      if (!full) return;
      const el = document.querySelector('#pd-media .pd-img');
      if (el) el.src = full;
    }).catch(() => {});
  }
  $('pd-suggest')?.addEventListener('click', async () => {
    const raw = prompt(t.suggestPricePrompt);
    const price = parseFloat(String(raw ?? '').replace(',', '.'));
    if (!price || price <= 0) return;
    try {
      await Data.suggestPrice(storeId, prodId, price);
      try {
        const mine = JSON.parse(localStorage.getItem('lango_my_suggestions') || '{}');
        mine[`${storeId}/${prodId}`] = price;
        localStorage.setItem('lango_my_suggestions', JSON.stringify(mine));
      } catch { /* ignore */ }
      toast(t.suggestionSent);
      openProdDetail(storeId, prodId);
    } catch (e) { toast(saveErrText(e)); }
  });
  $('pd-store-btn').addEventListener('click', () => { closeSheet('prod-sheet'); openDrawer(storeId); });
  $('pd-wa')?.addEventListener('click', () => { Data.bumpStoreStat(storeId, 'whatsapp'); window.open(`https://wa.me/${String(store.whatsapp).replace(/\D/g, '')}`, '_blank'); });
  $('pd-call')?.addEventListener('click', () => { Data.bumpStoreStat(storeId, 'calls'); location.href = `tel:${store.phone}`; });
  $('pd-nav')?.addEventListener('click', () => { closeSheet('prod-sheet'); closeSheet('store-drawer'); startNavigation(storeId); });
  const paintBasket = () => { const w = $('pd-basket-wrap'); if (w) w.innerHTML = basketControlHTML(p.name); };
  $('pd-basket-wrap').addEventListener('click', e => {
    const add = e.target.closest('#pd-basket');
    const step = e.target.closest('[data-pd-qty]');
    if (add) { addToBasket(p.name); paintBasket(); }
    else if (step) { setBasketQty(p.name, basketQty(p.name) + (+step.dataset.pdQty)); paintBasket(); }
  });
  $('pd-watch').addEventListener('click', () => toggleWatch(storeId, prodId, p));
  $('pd-share').addEventListener('click', () => shareText('LanGo', `${p.name} — ${p.hide_price ? t.callPrice : isUnpriced(p) ? t.noPrice : fmtCur(effPrice(p), cur)} · ${store?.name || ''}`, location.href.split('#')[0]));
  $('pd-confirm').addEventListener('click', async () => {
    try {
      const okNew = await Data.confirmPrice(storeId, prodId);
      toast(okNew ? t.priceConfirmed : t.priceAlreadyConfirmed);
      if (okNew) {
        await loadTrustData(); renderDrawerProducts();
        claimConfirmationPoint(storeId, prodId); // round 20 points (rules-validated)
      }
    } catch (e) { toast(saveErrText(e)); }
  });
  $('pd-report').addEventListener('click', () => {
    reportCtx = { storeId, prodId, p, store };
    $('report-price-name').textContent = p.name;
    $('report-correct-price').value = '';
    openSheet('report-price-sheet');
  });
  // price history + also-available (async, non-blocking)
  Data.getPriceHistory(storeId, prodId).then(hist => {
    const pct = priceDropPct(p, hist);
    dropCache.set(`${storeId}/${prodId}`, pct);
    const chip = $('pd-drop-chip'); if (chip) chip.innerHTML = dropChipHTML(pct);
    const el = $('pd-history'); if (!el || hist.length < 2) return;
    const prices = hist.map(h => h.price);
    el.innerHTML = `<div class="spark-wrap"><div class="spark-head"><span>${t.priceHistory}</span><span>${t.lowestPrice(fmtCur(Math.min(...prices), cur))}</span></div>${sparklineSVG(hist)}</div>`;
  }).catch(() => {});
  renderAlsoAt(storeId, p);
  upgradeCarousel(storeId, p);
}
/* swipeable gallery: this product's image + same-product images from other stores */
async function upgradeCarousel(storeId, p) {
  await ensureSearchProducts(p.name).catch(() => {});
  const q = norm(p.name);
  const imgs = [];
  const own = prodThumb(p); if (own) imgs.push(own);
  for (const [sid, prods] of Object.entries(S.productsCache)) {
    if (sid === storeId) continue;
    for (const op of Object.values(prods)) {
      const im = prodThumb(op);
      if (im && sameProduct(p.name, op.name) && !imgs.includes(im)) imgs.push(im);
    }
  }
  const host = $('pd-media');
  if (!host || imgs.length < 2) return;
  host.innerHTML = `<div class="pd-carousel" data-no-swipe><div class="pd-track">${imgs.map(u =>
    `<div class="pd-slide"><img src="${esc(u)}" alt="" loading="lazy" data-img-fallback="parent"></div>`).join('')}</div>
    <div class="pd-dots">${imgs.map((_, i) => `<span class="${esc(i === 0 ? 'active' : '')}"></span>`).join('')}</div></div>`;
  const track = host.querySelector('.pd-track'), dots = [...host.querySelectorAll('.pd-dots span')];
  track.addEventListener('scroll', () => {
    const i = Math.round(Math.abs(track.scrollLeft) / Math.max(1, track.clientWidth));
    dots.forEach((d, j) => d.classList.toggle('active', j === i));
  }, { passive: true });
}
async function renderAlsoAt(storeId, p) {
  await ensureSearchProducts(p.name).catch(() => {});
  const q = norm(p.name);
  const others = [];
  for (const [sid, prods] of Object.entries(S.productsCache)) {
    if (sid === storeId) continue;
    for (const [pid, op] of Object.entries(prods)) {
      const mm = matchName(p.name, op.name);
      if (mm.ok && (mm.tier <= 1 || mm.score >= 0.75))
        others.push({ sid, pid, op, store: S.stores[sid], score: mm.score });
    }
  }
  const el = $('pd-also'); if (!el || !others.length) return;
  others.sort((a, b) => (b.score - a.score) || ((isPriced(a.op) ? priceInBase(a.op, a.store) : Infinity) - (isPriced(b.op) ? priceInBase(b.op, b.store) : Infinity)));
  el.innerHTML = `<div class="f-section">${t.alsoAt}</div>` + others.slice(0, 5).map(o => `
    <button class="also-card" data-also-store="${esc(o.sid)}" data-also-prod="${esc(o.pid)}">
      <span>${icon('store')}</span>
      <span style="flex:1;min-width:0">
        <span style="display:block;font-size:12.5px;font-weight:800">${esc(o.store?.name || '')}</span>
        <span style="display:block;font-size:10.5px;color:var(--muted)">${distTo(o.store) != null ? bdi(fmtDist(distTo(o.store), curLang)) : ''} · ${storeIsOpen(o.store) ? t.open : t.closed}</span>
      </span>
      <span class="pr">${o.op.hide_price ? t.callPrice : isUnpriced(o.op) ? t.noPrice : fmtCur(effPrice(o.op), storeCurrency(o.store))}</span>
    </button>`).join('');
  el.querySelectorAll('[data-also-store]').forEach(b => b.addEventListener('click', () => {
    closeSheet('prod-sheet'); flyToStore(b.dataset.alsoStore); setTimeout(() => openDrawer(b.dataset.alsoStore), 700);
  }));
}

/* ── Favorites sheet ──
   Favorites may live outside the loaded regions (round 17): fetch any
   missing ones by id (bounded by the favorites count) before render. */
let favLoadSeq = 0;
export function renderFavorites() {
  const missing = S.favorites.filter(id => !S.stores[id]);
  if (missing.length) {
    const seq = ++favLoadSeq;
    Promise.all(missing.map(async id => {
      const s = await Data.getStore(id).catch(() => null);
      if (s) S.stores[id] = s;
    })).then(() => { if (seq === favLoadSeq) renderFavorites(); }).catch(() => {});
  }
  const favs = S.favorites.filter(id => S.stores[id]);
  $('fav-title').textContent = `${t.favorites} (${favs.length})`;
  const badge = $('fav-badge');
  if (badge) { badge.hidden = !favs.length; badge.textContent = favs.length; }
  $('menu-fav-n').textContent = favs.length || '';
  $('fav-list').innerHTML = favs.length ? favs.map(id => {
    const s = S.stores[id];
    const cover = storeThumb(s);
    return `<div class="fav-card" data-fav="${esc(id)}">
      <span class="fav-ico">${cover ? `<img src="${esc(cover)}" alt="">` : icon('store')}</span>
      <span class="fav-info"><span class="fav-name">${esc(s.name)}</span>
      <span class="fav-addr">${s.location?.address_name ? `${icon('map-pin')} ${esc(s.location.address_name)}` : ''}</span></span>
      ${statusBadge(s)}
      <button class="fav-remove" data-fav-remove="${esc(id)}" aria-label="${esc(t.removeLbl)}" title="${esc(t.removeLbl)}">${icon('x')}</button>
    </div>`;
  }).join('') : emptyState('heart', t.favEmpty, t.favEmptySub);
}

/* ── Filter sheet sync ── */
let fSwitches = {};
export function syncFilterUI() {
  const f = S.filters;
  const hs = $('header-search-input'); if (hs && hs.value !== f.q) hs.value = f.q;
  fSwitches.open?.set(f.openOnly); fSwitches.offers?.set(f.offersOnly); fSwitches.stock?.set(f.inStockOnly); fSwitches.priced?.set(f.pricedOnly);
  fSwitches.delivery?.set(f.delivery); fSwitches.cod?.set(f.cod);
  $$('#f-radius-row .chip').forEach(c => c.classList.toggle('active', +c.dataset.km === f.radius));
  $$('#f-sort-seg .seg-btn').forEach(b => b.classList.toggle('active', b.dataset.sort === f.sort));
  $('f-min-price').value = f.minPrice || ''; $('f-max-price').value = f.maxPrice || '';
  renderCatRow();
}
/* Recent searches: last 5 distinct queries as tappable chips under the
   header search box (localStorage). Shown while the box is focused and
   empty; tapping a chip re-runs that search. The container is created
   here (index.html belongs to another workstream) and reuses the
   existing chips-row/chip styles. */
const RECENT_KEY = 'lango_recent_searches';
const loadRecentSearches = () => { try { return JSON.parse(localStorage.getItem(RECENT_KEY)) || []; } catch { return []; } };
function saveRecentSearch(q) {
  const query = String(q ?? '').trim();
  if (query.length < 2) return;
  const list = loadRecentSearches().filter(x => norm(x) !== norm(query));
  list.unshift(query);
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 5))); } catch { /* storage full/blocked: non-fatal */ }
  renderRecentSearches();
}
function renderRecentSearches() {
  const box = $('recent-searches'); if (!box) return;
  const list = loadRecentSearches();
  const input = $('header-search-input');
  const show = list.length && document.activeElement === input && !input.value.trim();
  box.hidden = !show;
  // r13: rebuild even while hidden — a language switch must not leave
  // stale Arabic chips/aria-label in the (hidden) box.
  box.setAttribute('aria-label', t.recentSearches);
  const clearLbl = t.recentClear ?? (curLang === 'ar' ? 'مسح' : 'Clear');
  box.innerHTML = list.map(q => `<button type="button" class="chip" data-recent="${esc(q)}">${icon('clock')} ${esc(q)}</button>`).join('')
    + `<button type="button" class="chip" data-recent-clear aria-label="${esc(clearLbl)}" title="${esc(clearLbl)}">${icon('x')} ${esc(clearLbl)}</button>`;
}
function initRecentSearches() {
  const input = $('header-search-input');
  const searchRow = input?.closest('.header-search');
  if (!input || !searchRow || $('recent-searches')) return;
  const box = document.createElement('div');
  box.id = 'recent-searches'; box.className = 'chips-row'; box.hidden = true;
  box.setAttribute('aria-label', t.recentSearches);
  searchRow.insertAdjacentElement('afterend', box);
  // pointerdown fires before the input blur hides the chips
  box.addEventListener('pointerdown', e => {
    const clear = e.target.closest('[data-recent-clear]');
    const chip = e.target.closest('[data-recent]');
    if (clear) { e.preventDefault(); try { localStorage.removeItem(RECENT_KEY); } catch { /* ignore */ } renderRecentSearches(); return; }
    if (!chip) return;
    e.preventDefault();
    const q = chip.dataset.recent;
    input.value = q;
    S.filters.q = q; saveRecentSearch(q); syncFilterUI(); applyFilters();
    renderRecentSearches();
  });
  input.addEventListener('focus', renderRecentSearches);
  input.addEventListener('input', renderRecentSearches);
  input.addEventListener('blur', () => setTimeout(renderRecentSearches, 120));
}
export function initStoreEvents() {
  initRecentSearches();
  $('empty-area-hint')?.addEventListener('click', onHintTap);
  Data.getMyFollows().then(f => { S.myFollows = f; }).catch(() => {});
  $('report-send')?.addEventListener('click', async () => {
    if (!reportCtx) return;
    const { storeId, prodId, p, store } = reportCtx;
    const correct = Number($('report-correct-price').value) || null;
    try {
      await Data.reportPrice({ storeId, productId: prodId, productName: p.name, storeName: store?.name || '', price: effPrice(p), correctPrice: correct, uid: getUserId(), alias: getAlias(), status: 'open', ts: Date.now() });
      closeSheet('report-price-sheet');
      toast(t.reportSent);
      loadTrustData();
    } catch (e) { toast(saveErrText(e)); }
  });
  const onSearch = debounce(v => { S.filters.q = v.trim(); saveRecentSearch(v); syncFilterUI(); applyFilters(); }, 220);
  $('header-search-input').addEventListener('input', e => onSearch(e.target.value));

  const openFilters = () => { syncFilterUI(); openSheet('filter-sheet'); };
  $('btn-filters').addEventListener('click', openFilters);
  $('btn-panel-filters').addEventListener('click', openFilters);
  fSwitches = {
    open: bindSwitch($('f-open'), false, v => S.filters.openOnly = v),
    offers: bindSwitch($('f-offers'), false, v => S.filters.offersOnly = v),
    stock: bindSwitch($('f-stock'), false, v => S.filters.inStockOnly = v),
    priced: bindSwitch($('f-priced'), false, v => S.filters.pricedOnly = v),
    delivery: bindSwitch($('f-delivery'), false, v => S.filters.delivery = v),
    cod: bindSwitch($('f-cod'), false, v => S.filters.cod = v)
  };
  $('f-radius-row').addEventListener('click', e => {
    const c = e.target.closest('[data-km]'); if (!c) return;
    S.filters.radius = +c.dataset.km; syncFilterUI();
  });
  $('f-sort-seg').addEventListener('click', e => {
    const b = e.target.closest('[data-sort]'); if (!b) return;
    S.filters.sort = b.dataset.sort; sortExplicit = true; syncFilterUI();
  });
  // Round 26: search sort chips («الأرخص / الأغلى / الأقرب») shown
  // while a product query is active; cheapest is the search default.
  $('sort-chips')?.addEventListener('click', e => {
    const b = e.target.closest('[data-search-sort]'); if (!b) return;
    S.filters.sort = b.dataset.searchSort; sortExplicit = true; syncFilterUI(); applyFilters();
  });
  // Round 26: deals strip dismissal persists for the day.
  $('offers-close')?.addEventListener('click', () => {
    localStorage.setItem('lango_deals_dismissed', new Date().toISOString().slice(0, 10));
    $('offers-strip').hidden = true;
  });
  $('btn-f-apply').addEventListener('click', () => {
    S.filters.minPrice = parseFloat($('f-min-price').value) || 0;
    S.filters.maxPrice = parseFloat($('f-max-price').value) || 0;
    closeSheet('filter-sheet'); applyFilters();
  });
  $('btn-f-reset').addEventListener('click', resetFilters);
  // Round 25: touching a card starts its product fetch immediately
  // (pointerdown precedes click by the tap duration — the drawer
  // then opens on data, not on a skeleton).
  document.addEventListener('pointerdown', e => {
    const card = e.target.closest('[data-store]');
    if (card) ensureProducts(card.dataset.store).catch(() => {});
  }, { passive: true });
  document.addEventListener('click', e => {
    const chip = e.target.closest('[data-chip]'); if (chip) removeChip(chip.dataset.chip);
    const cat = e.target.closest('[data-cat]'); if (cat) { S.filters.cat = cat.dataset.cat; S.filters.subcat = ''; syncFilterUI(); applyFilters(); }
    const subcat = e.target.closest('[data-subcat]'); if (subcat) { S.filters.subcat = S.filters.subcat === subcat.dataset.subcat ? '' : subcat.dataset.subcat; syncFilterUI(); applyFilters(); }
    const card = e.target.closest('[data-store]'); if (card) { flyToStore(card.dataset.store); openDrawer(card.dataset.store); }
    const offer = e.target.closest('[data-offer-store]'); if (offer) { flyToStore(offer.dataset.offerStore); openDrawer(offer.dataset.offerStore).then(() => openProdDetail(offer.dataset.offerStore, offer.dataset.offerProd)); }
    const prod = e.target.closest('[data-prod]'); if (prod) openProdDetail(S.drawerStoreId, prod.dataset.prod);
    const wa = e.target.closest('[data-wa]'); if (wa) { e.stopPropagation(); window.open(`https://wa.me/${wa.dataset.wa.replace(/\D/g, '')}`, '_blank'); }
    const dcat = e.target.closest('[data-dcat]'); if (dcat) { S.drawerCat = dcat.dataset.dcat; renderDrawerProducts(); }
    const fav = e.target.closest('[data-fav]'); if (fav && !e.target.closest('[data-fav-remove]')) { closeSheet('fav-sheet'); flyToStore(fav.dataset.fav); setTimeout(() => openDrawer(fav.dataset.fav), 650); }
    const favRm = e.target.closest('[data-fav-remove]'); if (favRm) { S.favorites = S.favorites.filter(id => id !== favRm.dataset.favRemove); saveFavorites(); renderFavorites(); }
  });
  const onDrawerFilter = debounce(() => renderDrawerProducts(), 160);
  $('d-search').addEventListener('input', onDrawerFilter);
  $('d-offers-toggle').addEventListener('click', e => {
    S.drawerOffersOnly = !S.drawerOffersOnly;
    e.currentTarget.classList.toggle('on', S.drawerOffersOnly);
    renderDrawerProducts();
  });
  $('btn-favs')?.addEventListener('click', () => { renderFavorites(); openSheet('fav-sheet'); });
  /* pull-to-refresh on the store list */
  const listEl = $('store-list');
  let ptrY = null, ptrDy = 0;
  listEl.addEventListener('touchstart', e => { if (listEl.scrollTop <= 0) { ptrY = e.touches[0].clientY; ptrDy = 0; } }, { passive: true });
  listEl.addEventListener('touchmove', e => {
    if (ptrY == null) return;
    ptrDy = e.touches[0].clientY - ptrY;
    $('ptr')?.classList.toggle('show', ptrDy > 24);
  }, { passive: true });
  listEl.addEventListener('touchend', () => {
    const go = ptrY != null && ptrDy > 70;
    ptrY = null; ptrDy = 0;
    if (!go) { $('ptr')?.classList.remove('show'); return; }
    emit('stores:refresh');
    setTimeout(() => $('ptr')?.classList.remove('show'), 700);
  });
  on('store:open', openDrawer);
  /* Viewport loading (round 17): map pans/zooms load the new region
     (debounced; cached cells skip the network), pull-to-refresh
     refetches the current region, and seller product saves refresh
     the customer caches for that store. */
  const onMapMoved = debounce(() => { loadViewportStores().catch(() => {}); }, 350);
  on('map:moved', onMapMoved);
  on('stores:refresh', () => { loadViewportStores({ force: true }).catch(() => {}); });
  on('products:changed', async () => {
    const sid = S.selectedSellerStoreId;
    if (!sid) return;
    try {
      S.productsCache[sid] = await Data.getProducts(sid);
      S.productsLoadedFor.add(sid);
      const st = S.stores[sid];
      if (st) st.product_names = Object.values(S.productsCache[sid] || {}).map(p => p.name).filter(Boolean);
      renderStoreList(); renderOffers(); emit('filters:changed');
    } catch { /* next viewport load reconciles */ }
  });
  on('sheet:close', id => { if (id === 'store-drawer') { S.selectedStoreId = null; emit('filters:changed'); renderStoreList(); } });
  on('favorites', renderFavorites);
  on('lang:changed', () => { renderCatRow(); renderStoreList(); renderOffers(); renderFavorites(); renderRecentSearches(); syncFilterUI(); if (S.drawerStoreId && S.stores[S.drawerStoreId]) { renderDrawerHeader(S.stores[S.drawerStoreId]); renderDrawerProducts(); if ($('store-drawer').classList.contains('open')) loadDrawerRating(S.drawerStoreId); } if (!$('prod-sheet').classList.contains('open')) $('prod-sheet-body').innerHTML = ''; });
}
