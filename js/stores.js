// LanGo v2 — store discovery: filters, list, offers, drawer, product detail
import { S, emit, on, storeIsOpen, effPrice, hasOffer, discountPct, saveFavorites } from './state.js';
import { $, $$, esc, bdi, num, safeImg, toast, debounce, fmtDist, walkEta, timeSince, exactDate, storesAvailText, sparklineSVG, starsHTML, shareText, getUserId } from './utils.js';
import { t, fmt, catLabel, subcatLabel, specLabel, storeCatLabel, curLang } from './i18n.js';
import { CAT_EMOJI, CATEGORY_IDS, SUBCATS } from './config.js';
import { Data, saveProdToCache, loadFromCache } from './data.js';
import { openSheet, closeSheet, skeletonCards, emptyState, bindSwitch, animateCount } from './ui.js';
import { distTo, locIsReal, flyToStore, getMap, startNavigation } from './map.js';
import { addToBasket, isInBasket, basketQty, setBasketQty, toggleWatch, isWatching, checkWatchlist } from './compare.js';

const norm = s => (s || '').toLowerCase().trim();

/* ── Filtering (single state) ── */
export function storeVisible(id) {
  const s = S.stores[id]; if (!s) return false;
  if (s.suspended) return false; // admin suspension hides the store everywhere (spec)
  const f = S.filters, q = norm(f.q);
  if (q) {
    const nameMatch = norm(s.name).includes(q) || norm(s.location?.address_name).includes(q);
    const prodMatch = (s.product_names || []).some(pn => norm(pn).includes(q));
    if (!nameMatch && !prodMatch) return false;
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
  if (f.offersOnly || f.inStockOnly || f.minPrice > 0 || f.maxPrice > 0) {
    const prods = Object.values(S.productsCache[id] || {});
    if (!prods.length) return !S.allProductsLoaded; // until products load, don't hide
    if (f.offersOnly && !prods.some(hasOffer)) return false;
    if (f.inStockOnly && !prods.some(p => p.in_stock)) return false;
    if (f.minPrice > 0 || f.maxPrice > 0) {
      const ok = prods.some(p => {
        if (p.hide_price) return false;
        const pr = effPrice(p);
        return (f.minPrice <= 0 || pr >= f.minPrice) && (f.maxPrice <= 0 || pr <= f.maxPrice);
      });
      if (!ok) return false;
    }
  }
  return true;
}
export function visibleStoreIds() {
  let ids = Object.keys(S.stores).filter(storeVisible);
  const f = S.filters;
  const byDist = (a, b) => (distTo(S.stores[a]) ?? 1e9) - (distTo(S.stores[b]) ?? 1e9);
  // VIP visibility advantage (spec): VIP/Founder stores surface first within equal sort keys
  const vipBoost = (a, b) => ((S.stores[b].isVip || S.stores[b].founder) ? 1 : 0) - ((S.stores[a].isVip || S.stores[a].founder) ? 1 : 0);
  if (f.sort === 'nearest') ids.sort((a, b) => vipBoost(a, b) || byDist(a, b));
  else if (f.sort === 'rated') ids.sort((a, b) => (S.ratingsCache[b]?.avg || 0) - (S.ratingsCache[a]?.avg || 0) || vipBoost(a, b) || byDist(a, b));
  else if (f.sort === 'offers') ids.sort((a, b) => offerCount(b) - offerCount(a) || vipBoost(a, b) || byDist(a, b));
  return ids;
}
export const vipBadgesHTML = s => `${s?.isVip ? `<span class="vip-badge" title="${esc(t.vipTitle)}">${t.vipBadge}</span>` : ''}${s?.founder ? `<span class="founder-badge">${t.founderBadge}</span>` : ''}`;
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
  return [f.q, f.cat !== 'all', !!f.subcat, f.openOnly, f.offersOnly, f.inStockOnly, f.delivery, f.cod, f.radius > 0, f.minPrice > 0 || f.maxPrice > 0].filter(Boolean).length;
}
export function applyFilters() {
  renderStoreList(); renderChips(); emit('filters:changed');
  const n = activeFilterCount();
  for (const id of ['filter-badge', 'panel-filter-badge']) { const el = $(id); if (el) el.hidden = !n; }
  const ids = visibleStoreIds();
  if (ids.length && getMap()) {
    const pts = ids.map(id => S.stores[id].location).filter(l => l?.lat).map(l => [l.lat, l.lng]);
    if (pts.length) getMap().fitBounds(L.latLngBounds(pts).pad(0.15), { animate: true, maxZoom: 15, paddingTopLeft: [10, 130], paddingBottomRight: [10, 90] });
  }
}
export function resetFilters() {
  S.filters = { q: '', cat: 'all', subcat: '', openOnly: false, offersOnly: false, inStockOnly: false, delivery: false, cod: false, radius: 0, minPrice: 0, maxPrice: 0, sort: 'nearest' };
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
  if (f.delivery) chips.push({ k: 'delivery', label: t.deliversBadge });
  if (f.cod) chips.push({ k: 'cod', label: t.codBadge });
  if (f.radius > 0) chips.push({ k: 'radius', label: `≤ ${f.radius} كم` });
  if (f.minPrice > 0 || f.maxPrice > 0) chips.push({ k: 'price', label: `${f.minPrice || 0}–${f.maxPrice || '∞'} ${t.currency}` });
  const html = chips.map(c => `<span class="active-chip">${esc(c.label)}<button data-chip="${c.k}" aria-label="Remove">✕</button></span>`).join('');
  $('active-chips').innerHTML = html;
  $('header-chips').innerHTML = html;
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
export function storeCardHTML(id) {
  const s = S.stores[id];
  const d = distTo(s);
  const r = S.ratingsCache[id];
  const offers = offerCount(id);
  const cover = safeImg(s.cover_image_url);
  return `<button class="store-card ${id === S.selectedStoreId ? 'selected' : ''}" data-store="${id}" role="listitem">
    <span class="store-thumb rich">${cover ? `<img src="${esc(cover)}" alt="" loading="lazy" onerror="this.remove()">` : '🏪'}</span>
    <span class="store-info">
      <span class="store-name-row"><span class="store-name">${esc(s.name)}</span>${vipBadgesHTML(s)}${statusBadge(s)}</span>
      <span class="store-meta">${esc(storeCatLabel(s))}${s.subcategory ? ' · ' + esc(subcatLabel(s.subcategory)) : ''}${s.location?.address_name ? ' · 📍 ' + esc(s.location.address_name) : ''}</span>
      <span class="store-badges">
        ${r?.count ? `<span class="badge b-rate">⭐ ${num(`${r.avg.toFixed(1)} (${r.count})`)}</span>` : ''}
        ${offers ? `<span class="badge b-offers">🏷️ ${bdi(`${offers} ${t.offersLbl}`)}</span>` : ''}
        ${s.has_delivery ? `<span class="badge b-del">${t.deliversBadge}</span>` : ''}
        ${s.cod ? `<span class="badge b-cod">${t.codBadge}</span>` : ''}
      </span>
    </span>
    <span class="store-side">
      ${d != null ? `<span class="store-dist">${bdi(`${locIsReal() ? '' : '≈ '}${fmtDist(d, curLang)}`)}</span><br><span class="store-eta">${bdi(walkEta(d, curLang))}</span>` : ''}
    </span>
  </button>`;
}
export function renderStoreList() {
  const list = $('store-list'); if (!list) return;
  const ids = visibleStoreIds();
  animateCount($('store-count'), ids.length, n => storesAvailText(Math.round(n), curLang));
  $('panel-count').textContent = storesAvailText(ids.length, curLang);
  if (!Object.keys(S.stores).length) { list.innerHTML = skeletonCards(4); return; }
  if (!ids.length) {
    list.innerHTML = emptyState('🔍', t.noResults, t.noResultsSub,
      `<br><button class="btn-soft" id="btn-clear-filters">${t.clearFilters}</button>`);
    $('btn-clear-filters')?.addEventListener('click', resetFilters);
    return;
  }
  list.innerHTML = ids.map(storeCardHTML).join('');
}
export function renderCatRow() {
  const grid = $('f-cat-grid'); if (!grid) return;
  grid.innerHTML = CATEGORY_IDS.map(id =>
    `<button class="cat-cell ${id === S.filters.cat ? 'active' : ''}" data-cat="${id}"><span class="ico">${id === 'all' ? '🏪' : CAT_EMOJI[id]}</span><span class="lbl">${esc(catLabel(id))}</span></button>`).join('');
  const subs = SUBCATS[S.filters.cat] || [];
  const row = $('f-subcat-row');
  if (row) {
    row.innerHTML = subs.length ? subs.map(sc =>
      `<button class="chip ${S.filters.subcat === sc ? 'active' : ''}" data-subcat="${sc}">${esc(subcatLabel(sc))}</button>`).join('') : '';
    row.hidden = !subs.length;
  }
}

/* ── Offers strip (أكبر تخفيضات اليوم) ── */
export function renderOffers() {
  const strip = $('offers-strip');
  const deals = [];
  for (const [sid, prods] of Object.entries(S.productsCache)) {
    const s = S.stores[sid]; if (!s || s.suspended) continue;
    for (const [pid, p] of Object.entries(prods)) {
      if (hasOffer(p) && p.in_stock && !p.hide_price)
        deals.push({ sid, pid, p, pct: discountPct(p), storeName: s.name });
    }
  }
  deals.sort((a, b) => b.pct - a.pct);
  if (!deals.length) { strip.hidden = true; return; }
  strip.hidden = false;
  $('offers-count').textContent = deals.length;
  $('offers-scroll').innerHTML = deals.slice(0, 12).map(d => {
    const img = safeImg(d.p.image_url);
    return `<button class="offer-card" data-offer-store="${d.sid}" data-offer-prod="${d.pid}">
      <span class="offer-thumb">${img ? `<img src="${esc(img)}" alt="" loading="lazy" onerror="this.remove()">` : (CAT_EMOJI[d.p.category] || '🏷️')}</span>
      <span style="flex:1;min-width:0">
        <span class="offer-name">${esc(d.p.name)}</span>
        <span class="offer-store">${esc(d.storeName)}</span><br>
        <span class="offer-price">${fmt(effPrice(d.p))}</span><span class="offer-old">${fmt(d.p.price)}</span>
        <span class="offer-pct">-${d.pct}%</span>
      </span>
    </button>`;
  }).join('');
}

/* ── Products loading ── */
export async function ensureProducts(storeId, { force = false } = {}) {
  if (!force && S.productsCache[storeId]) return S.productsCache[storeId];
  if (!navigator.onLine) {
    const cached = loadFromCache();
    if (cached?.products?.[storeId]) { S.productsCache[storeId] = cached.products[storeId]; return S.productsCache[storeId]; }
  }
  try {
    const prods = await Promise.race([
      Data.getProducts(storeId),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 8000))
    ]);
    S.productsCache[storeId] = prods;
    saveProdToCache(storeId, prods);
    return prods;
  } catch {
    const cached = loadFromCache();
    if (cached?.products?.[storeId]) { S.productsCache[storeId] = cached.products[storeId]; return S.productsCache[storeId]; }
    throw new Error('load');
  }
}
export async function loadAllProducts() {
  try {
    const all = await Data.getAllProducts();
    S.productsCache = { ...S.productsCache, ...all };
    S.allProductsLoaded = true;
    for (const [sid, prods] of Object.entries(all)) saveProdToCache(sid, prods);
    renderOffers(); renderStoreList(); emit('filters:changed'); checkWatchlist(); checkOfferAlerts();
  } catch (e) { console.warn('[products]', e); }
}
export async function loadRatingsSummaries() {
  await Promise.all(Object.keys(S.stores).map(async id => {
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
  $('d-products').innerHTML = skeletonCards(3);
  $('d-cats').innerHTML = '';
  openSheet('store-drawer');
  emit('filters:changed');
  loadDrawerRating(storeId);
  try {
    S.drawerProducts = await ensureProducts(storeId, { force: true });
    if (S.drawerStoreId !== storeId) return;
    renderDrawerProducts();
  } catch {
    $('d-products').innerHTML = emptyState('❌', t.loadErr, '',
      `<br><button class="btn-soft" id="btn-drawer-retry">${t.retryLoad}</button>`);
    $('btn-drawer-retry')?.addEventListener('click', () => openDrawer(storeId));
  }
}
function renderDrawerHeader(s) {
  const d = distTo(s);
  const cover = safeImg(s.cover_image_url);
  const fav = S.favorites.includes(S.drawerStoreId);
  const hours = s.status_mode === 'auto' && s.opening_time && s.closing_time
    ? `<div class="drawer-meta">⏰ ${t.hoursLbl}: ${num(`${s.opening_time} – ${s.closing_time}`)}</div>` : '';
  $('drawer-header').innerHTML = `
    ${cover ? `<div class="cover-banner"><img src="${esc(cover)}" alt="" onerror="this.parentElement.remove()"><div class="cover-name">${esc(s.name)}</div></div>` : ''}
    <div class="drawer-head">
      <span class="drawer-ico">${cover ? `<img src="${esc(cover)}" alt="" onerror="this.remove()">` : '🏪'}</span>
      <div style="flex:1;min-width:0">
        <div class="drawer-name">${esc(s.name)} ${vipBadgesHTML(s)} ${statusBadge(s)}</div>
        <div class="drawer-meta">${esc(catLabel(s.category))}${s.location?.address_name ? ` · 📍 ${esc(s.location.address_name)}` : ''}</div>
        ${d != null ? `<div class="drawer-meta">📏 ${bdi(`${locIsReal() ? '' : '≈ '}${fmtDist(d, curLang)}`)} · ${bdi(walkEta(d, curLang))}</div>` : ''}
        ${s.phone ? `<div class="drawer-meta">📞 <a href="tel:${esc(s.phone)}" dir="ltr" class="num">${esc(s.phone)}</a></div>` : ''}
        ${hours}
        <span class="store-badges">
          ${s.has_delivery ? `<span class="badge b-del">${t.deliversBadge}</span>` : ''}
          ${s.cod ? `<span class="badge b-cod">${t.codBadge}</span>` : ''}
        </span>
      </div>
      <button class="btn-fav" id="d-fav-btn" aria-label="Favorite">${fav ? '🧡' : '🤍'}</button>
      <button class="sheet-x" data-close aria-label="Close">✕</button>
    </div>
    <div class="contact-row">
      ${s.whatsapp ? `<button class="btn-wa" id="d-wa">${t.whatsapp}</button>` : ''}
      ${s.phone ? `<button class="btn-call" id="d-call">${t.callBtn}</button>` : ''}
      ${s.location?.lat ? `<button class="btn-nav" id="d-nav">${t.navigate}</button>` : ''}
      <button class="btn-share" id="d-share" aria-label="Share">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="m8.2 10.8 7.6-3.6M8.2 13.2l7.6 3.6"/></svg>
      </button>
    </div>
    <div class="rating-line" id="d-rating-line">
      <span class="stars-row" id="d-stars"></span>
      <span class="rating-avg num" id="d-rating-avg" dir="ltr"></span>
      <span class="rating-count num" id="d-rating-count" dir="ltr"></span>
      <button class="btn-rate" id="d-rate">${t.rateStore}</button>
    </div>`;
  $('d-fav-btn').addEventListener('click', () => toggleFavorite(S.drawerStoreId));
  $('d-wa')?.addEventListener('click', () => window.open(`https://wa.me/${String(s.whatsapp).replace(/\D/g, '')}`, '_blank'));
  $('d-call')?.addEventListener('click', () => { location.href = `tel:${s.phone}`; });
  $('d-nav')?.addEventListener('click', () => { closeSheet('store-drawer'); startNavigation(S.drawerStoreId); });
  $('d-rate').addEventListener('click', () => emit('rating:open', S.drawerStoreId));
  $('d-share').addEventListener('click', () => shareText('LanGo', t.shareStoreText(s.name, s.location?.address_name), location.href.split('#')[0]));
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
    btn.textContent = adding ? '🧡' : '🤍';
    btn.classList.remove('popping'); void btn.offsetWidth; btn.classList.add('popping');
  }
  toast(adding ? t.favAdded : t.favRemoved, 2000);
  renderFavorites();
}
function prodCardHTML(p) {
  const offer = hasOffer(p);
  const img = safeImg(p.image_url);
  const store = S.stores[S.drawerStoreId];
  return `<button class="prod-card" data-prod="${p.id}">
    <span class="prod-thumb">${img ? `<img src="${esc(img)}" alt="" loading="lazy" onerror="this.remove()">` : (CAT_EMOJI[p.category] || '🏷️')}
      ${offer ? `<span class="badge-offer">-${discountPct(p)}%</span>` : ''}${!p.in_stock ? `<span class="badge-out">${t.outStock}</span>` : ''}</span>
    <span style="flex:1;min-width:0">
      <span class="prod-name">${esc(p.name)}</span>
      <span class="prod-cat">${esc(catLabel(p.category))}${p.subcategory ? ' · ' + esc(subcatLabel(p.subcategory)) : ''}${p.specs?.year ? ' · ' + esc(p.specs.year) : ''}${p.specs?.brand ? ' · ' + esc(p.specs.brand) : ''}</span><br>
      ${p.hide_price ? `<span style="font-size:11.5px;color:var(--muted);font-weight:700">${t.callPrice}</span>`
        : `<span class="prod-price">${fmt(effPrice(p))}</span>${offer ? `<span class="prod-old">${fmt(p.price)}</span>` : ''}`}
      <span class="prod-trust"><span class="trust-tag">✓ ${t.priceFromMerchant}</span>${p.updated_at ? `<span>${t.lastUpdated(timeSince(p.updated_at, curLang))}</span>` : ''}</span>
    </span>
    ${store?.whatsapp && p.in_stock ? `<span class="btn-prod-wa" data-wa="${esc(store.whatsapp)}">💬</span>` : ''}
  </button>`;
}
export function renderDrawerProducts() {
  const prods = Object.entries(S.drawerProducts).map(([id, p]) => ({ id, ...p }));
  const q = norm($('d-search').value);
  const filtered = prods.filter(p => {
    if (S.drawerCat !== 'all' && p.category !== S.drawerCat) return false;
    if (q && !norm(p.name).includes(q)) return false;
    if (S.drawerOffersOnly && !hasOffer(p)) return false;
    return true;
  });
  $('d-total').textContent = prods.length;
  $('d-avail').textContent = prods.filter(p => p.in_stock).length;
  $('d-offers-n').textContent = prods.filter(hasOffer).length;
  const cats = ['all', ...new Set(prods.map(p => p.category).filter(Boolean))];
  $('d-cats').innerHTML = cats.map(c =>
    `<button class="cat-chip ${c === S.drawerCat ? 'active' : ''}" data-dcat="${c}">${c === 'all' ? '🏪' : (CAT_EMOJI[c] || '🏷️')} ${esc(catLabel(c))}</button>`).join('');
  const avail = filtered.filter(p => p.in_stock), out = filtered.filter(p => !p.in_stock);
  let html = '';
  if (avail.length) html += `<div class="sec-title">${t.availSec(avail.length)}</div><div class="prods-list">${avail.map(prodCardHTML).join('')}</div>`;
  if (out.length) html += `<div class="sec-out"><div class="sec-title">${t.outSec(out.length)}</div><div class="prods-list">${out.map(prodCardHTML).join('')}</div></div>`;
  if (!filtered.length) html = emptyState('🔍', t.noResults, t.noResultsSub);
  $('d-products').innerHTML = html;
}

/* ── Product detail ── */
// Basket control: plain add button, morphing into a − qty + stepper once the
// product is in the basket (quantity 0 removes it, with undo toast).
function basketControlHTML(name) {
  const q = basketQty(name);
  if (!q) return `<button class="btn-soft2" id="pd-basket">🧺 ${t.addToBasket}</button>`;
  return `<span class="pd-stepper" role="group" aria-label="${esc(t.qtyLbl)}">
    <button class="qty-btn" data-pd-qty="-1" aria-label="−">−</button>
    <span class="pd-stepper-n">🧺 ${q}</span>
    <button class="qty-btn" data-pd-qty="1" aria-label="+">+</button>
  </span>`;
}
export async function openProdDetail(storeId, prodId) {
  const store = S.stores[storeId];
  const prods = S.productsCache[storeId] || await ensureProducts(storeId).catch(() => ({}));
  const p = prods[prodId]; if (!p) return;
  S.drawerStoreId = storeId; S.drawerProducts = prods;
  Data.incrementViews(storeId, prodId);
  const offer = hasOffer(p);
  const img = safeImg(p.image_url);
  const d = distTo(store);
  const r = S.ratingsCache[storeId];
  const inB = isInBasket(p.name);
  const watching = isWatching(storeId, prodId);
  $('prod-sheet-body').innerHTML = `
    <div class="sheet-head"><span>${esc(store?.name || '')}</span><button class="sheet-x" data-close aria-label="Close">✕</button></div>
    <div id="pd-media">${img ? `<img class="pd-img" src="${esc(img)}" alt="" onerror="this.outerHTML='<div class=\\'pd-img-ph\\'>${CAT_EMOJI[p.category] || '🏷️'}</div>'">`
          : `<div class="pd-img-ph">${CAT_EMOJI[p.category] || '🏷️'}</div>`}</div>
    <div class="pd-name">${esc(p.name)}</div>
    <div class="drawer-meta">${esc(catLabel(p.category))}${p.subcategory ? ' · ' + esc(subcatLabel(p.subcategory)) : ''}${p.barcode ? ` · ${num(p.barcode)}` : ''}</div>
    ${p.specs && Object.keys(p.specs).length ? `<div class="spec-row">${Object.entries(p.specs).filter(([, v]) => v !== '' && v != null).map(([k, v]) => `<span class="spec-chip"><b>${esc(specLabel(k))}:</b> ${bdi(v)}</span>`).join('')}</div>` : ''}
    <div style="display:flex;align-items:center;gap:11px;margin-top:9px;flex-wrap:wrap">
      ${p.hide_price ? `<span style="font-size:16px;color:var(--muted);font-weight:800">${t.callPrice}</span>`
        : `<span class="pd-price">${fmt(effPrice(p))}</span>${offer ? `<span class="prod-old" style="font-size:13px">${fmt(p.price)}</span><span class="offer-pct">-${discountPct(p)}%</span>` : ''}`}
      <span class="badge ${p.in_stock ? 'b-open' : 'b-closed'}">${p.in_stock ? t.inStock : t.outStock}</span>
    </div>
    <div class="prod-trust" style="margin-top:7px"><span class="trust-tag">✓ ${t.priceFromMerchant}</span>${p.updated_at ? `<span>${t.lastUpdated(timeSince(p.updated_at, curLang))}</span>` : ''}</div>
    ${p.description ? `<div class="pd-desc">${esc(p.description)}</div>` : ''}
    <div id="pd-history"></div>
    <button class="pd-store" id="pd-store-btn">
      <span style="font-size:21px">🏪</span>
      <span style="flex:1;min-width:0">
        <span style="display:block;font-size:11px;color:var(--muted)">${t.storeLbl}</span>
        <span style="display:block;font-size:14px;font-weight:800">${esc(store?.name || '')}</span>
        <span style="display:block;font-size:11px;color:var(--muted)">${store?.location?.address_name ? '📍 ' + esc(store.location.address_name) : ''}${d != null ? ` · ${bdi(`${locIsReal() ? '' : '≈ '}${fmtDist(d, curLang)}`)}` : ''}${r?.count ? ` · ⭐ ${num(`${r.avg.toFixed(1)} (${r.count})`)}` : ''}</span>
      </span>
      ${store ? statusBadge(store) : ''}
    </button>
    <div class="contact-row">
      ${store?.whatsapp ? `<button class="btn-wa" id="pd-wa">${t.whatsapp}</button>` : ''}
      ${store?.phone ? `<button class="btn-call" id="pd-call">${t.callBtn}</button>` : ''}
      ${store?.location?.lat ? `<button class="btn-nav" id="pd-nav">${t.navigate}</button>` : ''}
    </div>
    <div class="pd-actions">
      <span id="pd-basket-wrap">${basketControlHTML(p.name)}</span>
      <button class="btn-soft2 ${watching ? 'on' : ''}" id="pd-watch">🔔 ${watching ? t.watching : t.watchPrice}</button>
      <button class="btn-soft2" id="pd-share">↗ ${t.share}</button>
    </div>
    <div id="pd-also"></div>
    <button class="report-link" id="pd-report">${t.reportPrice}</button>`;
  openSheet('prod-sheet');
  $('pd-store-btn').addEventListener('click', () => { closeSheet('prod-sheet'); openDrawer(storeId); });
  $('pd-wa')?.addEventListener('click', () => window.open(`https://wa.me/${String(store.whatsapp).replace(/\D/g, '')}`, '_blank'));
  $('pd-call')?.addEventListener('click', () => { location.href = `tel:${store.phone}`; });
  $('pd-nav')?.addEventListener('click', () => { closeSheet('prod-sheet'); closeSheet('store-drawer'); startNavigation(storeId); });
  const paintBasket = () => { const w = $('pd-basket-wrap'); if (w) w.innerHTML = basketControlHTML(p.name); };
  $('pd-basket-wrap').addEventListener('click', e => {
    const add = e.target.closest('#pd-basket');
    const step = e.target.closest('[data-pd-qty]');
    if (add) { addToBasket(p.name); paintBasket(); }
    else if (step) { setBasketQty(p.name, basketQty(p.name) + (+step.dataset.pdQty)); paintBasket(); }
  });
  $('pd-watch').addEventListener('click', () => toggleWatch(storeId, prodId, p));
  $('pd-share').addEventListener('click', () => shareText('LanGo', `${p.name} — ${p.hide_price ? t.callPrice : fmt(effPrice(p))} · ${store?.name || ''}`, location.href.split('#')[0]));
  $('pd-report').addEventListener('click', async () => {
    await Data.reportPrice({ storeId, productId: prodId, productName: p.name, storeName: store?.name || '', price: effPrice(p), uid: getUserId(), ts: Date.now() });
    toast(t.reportThanks);
  });
  // price history + also-available (async, non-blocking)
  Data.getPriceHistory(storeId, prodId).then(hist => {
    const el = $('pd-history'); if (!el || hist.length < 2) return;
    const prices = hist.map(h => h.price);
    el.innerHTML = `<div class="spark-wrap"><div class="spark-head"><span>${t.priceHistory}</span><span>${t.lowestPrice(fmt(Math.min(...prices)))}</span></div>${sparklineSVG(hist)}</div>`;
  }).catch(() => {});
  renderAlsoAt(storeId, p);
  upgradeCarousel(storeId, p);
}
/* swipeable gallery: this product's image + same-product images from other stores */
async function upgradeCarousel(storeId, p) {
  if (!S.allProductsLoaded) await loadAllProducts().catch(() => {});
  const q = norm(p.name);
  const imgs = [];
  const own = safeImg(p.image_url); if (own) imgs.push(own);
  for (const [sid, prods] of Object.entries(S.productsCache)) {
    if (sid === storeId) continue;
    for (const op of Object.values(prods)) {
      const im = safeImg(op.image_url);
      if (im && norm(op.name) === q && !imgs.includes(im)) imgs.push(im);
    }
  }
  const host = $('pd-media');
  if (!host || imgs.length < 2) return;
  host.innerHTML = `<div class="pd-carousel"><div class="pd-track">${imgs.map(u =>
    `<div class="pd-slide"><img src="${esc(u)}" alt="" loading="lazy" onerror="this.parentElement.remove()"></div>`).join('')}</div>
    <div class="pd-dots">${imgs.map((_, i) => `<span class="${i === 0 ? 'active' : ''}"></span>`).join('')}</div></div>`;
  const track = host.querySelector('.pd-track'), dots = [...host.querySelectorAll('.pd-dots span')];
  track.addEventListener('scroll', () => {
    const i = Math.round(Math.abs(track.scrollLeft) / Math.max(1, track.clientWidth));
    dots.forEach((d, j) => d.classList.toggle('active', j === i));
  }, { passive: true });
}
async function renderAlsoAt(storeId, p) {
  if (!S.allProductsLoaded) await loadAllProducts().catch(() => {});
  const q = norm(p.name);
  const others = [];
  for (const [sid, prods] of Object.entries(S.productsCache)) {
    if (sid === storeId) continue;
    for (const [pid, op] of Object.entries(prods)) {
      if (norm(op.name) === q || norm(op.name).includes(q) || q.includes(norm(op.name)))
        others.push({ sid, pid, op, store: S.stores[sid] });
    }
  }
  const el = $('pd-also'); if (!el || !others.length) return;
  others.sort((a, b) => effPrice(a.op) - effPrice(b.op));
  el.innerHTML = `<div class="f-section">${t.alsoAt}</div>` + others.slice(0, 5).map(o => `
    <button class="also-card" data-also-store="${o.sid}" data-also-prod="${o.pid}">
      <span style="font-size:18px">🏪</span>
      <span style="flex:1;min-width:0">
        <span style="display:block;font-size:12.5px;font-weight:800">${esc(o.store?.name || '')}</span>
        <span style="display:block;font-size:10.5px;color:var(--muted)">${distTo(o.store) != null ? bdi(fmtDist(distTo(o.store), curLang)) : ''} · ${storeIsOpen(o.store) ? t.open : t.closed}</span>
      </span>
      <span class="pr">${o.op.hide_price ? t.callPrice : fmt(effPrice(o.op))}</span>
    </button>`).join('');
  el.querySelectorAll('[data-also-store]').forEach(b => b.addEventListener('click', () => {
    closeSheet('prod-sheet'); flyToStore(b.dataset.alsoStore); setTimeout(() => openDrawer(b.dataset.alsoStore), 700);
  }));
}

/* ── Favorites sheet ── */
export function renderFavorites() {
  const favs = S.favorites.filter(id => S.stores[id]);
  $('fav-title').textContent = `🧡 ${t.favorites} (${favs.length})`;
  const badge = $('fav-badge');
  if (badge) { badge.hidden = !favs.length; badge.textContent = favs.length; }
  $('menu-fav-n').textContent = favs.length || '';
  $('fav-list').innerHTML = favs.length ? favs.map(id => {
    const s = S.stores[id];
    const cover = safeImg(s.cover_image_url);
    return `<div class="fav-card" data-fav="${id}">
      <span class="fav-ico">${cover ? `<img src="${esc(cover)}" alt="" onerror="this.remove()">` : '🏪'}</span>
      <span class="fav-info"><span class="fav-name">${esc(s.name)}</span>
      <span class="fav-addr">${s.location?.address_name ? '📍 ' + esc(s.location.address_name) : ''}</span></span>
      ${statusBadge(s)}
      <button class="fav-remove" data-fav-remove="${id}" aria-label="Remove">✕</button>
    </div>`;
  }).join('') : emptyState('🤍', t.favEmpty, t.favEmptySub);
}

/* ── Filter sheet sync ── */
let fSwitches = {};
export function syncFilterUI() {
  const f = S.filters;
  const hs = $('header-search-input'); if (hs && hs.value !== f.q) hs.value = f.q;
  fSwitches.open?.set(f.openOnly); fSwitches.offers?.set(f.offersOnly); fSwitches.stock?.set(f.inStockOnly);
  fSwitches.delivery?.set(f.delivery); fSwitches.cod?.set(f.cod);
  $$('#f-radius-row .chip').forEach(c => c.classList.toggle('active', +c.dataset.km === f.radius));
  $$('#f-sort-seg .seg-btn').forEach(b => b.classList.toggle('active', b.dataset.sort === f.sort));
  $('f-min-price').value = f.minPrice || ''; $('f-max-price').value = f.maxPrice || '';
  renderCatRow();
}
export function initStoreEvents() {
  const onSearch = debounce(v => { S.filters.q = v.trim(); syncFilterUI(); applyFilters(); }, 220);
  $('header-search-input').addEventListener('input', e => onSearch(e.target.value));

  const openFilters = () => { syncFilterUI(); openSheet('filter-sheet'); };
  $('btn-filters').addEventListener('click', openFilters);
  $('btn-panel-filters').addEventListener('click', openFilters);
  fSwitches = {
    open: bindSwitch($('f-open'), false, v => S.filters.openOnly = v),
    offers: bindSwitch($('f-offers'), false, v => S.filters.offersOnly = v),
    stock: bindSwitch($('f-stock'), false, v => S.filters.inStockOnly = v),
    delivery: bindSwitch($('f-delivery'), false, v => S.filters.delivery = v),
    cod: bindSwitch($('f-cod'), false, v => S.filters.cod = v)
  };
  $('f-radius-row').addEventListener('click', e => {
    const c = e.target.closest('[data-km]'); if (!c) return;
    S.filters.radius = +c.dataset.km; syncFilterUI();
  });
  $('f-sort-seg').addEventListener('click', e => {
    const b = e.target.closest('[data-sort]'); if (!b) return;
    S.filters.sort = b.dataset.sort; syncFilterUI();
  });
  $('btn-f-apply').addEventListener('click', () => {
    S.filters.minPrice = parseFloat($('f-min-price').value) || 0;
    S.filters.maxPrice = parseFloat($('f-max-price').value) || 0;
    closeSheet('filter-sheet'); applyFilters();
  });
  $('btn-f-reset').addEventListener('click', resetFilters);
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
  on('sheet:close', id => { if (id === 'store-drawer') { S.selectedStoreId = null; emit('filters:changed'); renderStoreList(); } });
  on('favorites', renderFavorites);
  on('lang:changed', () => { renderCatRow(); renderStoreList(); renderOffers(); renderFavorites(); syncFilterUI(); if (S.drawerStoreId && $('store-drawer').classList.contains('open')) { renderDrawerHeader(S.stores[S.drawerStoreId]); renderDrawerProducts(); loadDrawerRating(S.drawerStoreId); } });
}
