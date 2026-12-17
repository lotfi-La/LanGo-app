// LanGo v2 — price comparison, basket comparison, price watchlist
// Audit ideas applied: §3.1 cheapest-total (price + travel), §3.2 basket totals,
// §3.6 shareable comparison, B2 watchlist with target prices.
import { S, emit, on, storeIsOpen, effPrice, hasOffer, saveBasket, saveWatchlist } from './state.js';
import { $, $$, esc, bdi, num, toast, toastAction, debounce, fmtDist, shareText } from './utils.js';
import { t, fmt, curLang } from './i18n.js';
import { openSheet, closeSheet, emptyState } from './ui.js';
import { distTo, locIsReal, flyToStore } from './map.js';
import { ensureSearchProducts, ensureProductsFor, viewportStoreIds, openDrawer } from './stores.js';
import { icon } from './icons.js';

// Strong Arabic-aware normalization so the same product typed/stored with
// ة/ه, ى/ي, diacritics or Arabic-Indic digits never duplicates in the basket.
const norm = s => (s || '').toLowerCase().trim()
  .replace(/[ً-ٰٟ]/g, '')
  .replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/[ؤئ]/g, 'ء')
  .replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d))
  .replace(/\s+/g, ' ');
const travelCost = distKm => distKm == null ? null : Math.round(2 * distKm * S.travelCost);

/* Bounded product loading for compare/basket/watchlist (round 17):
   viewport stores' products + server-index widening for the query or
   basket item names — never a whole-products download. */
async function ensureCompareProducts(query = '') {
  if (query) await ensureSearchProducts(query).catch(() => {});
  else await ensureProductsFor(viewportStoreIds(), 200).catch(() => {});
}
async function ensureBasketProducts() {
  await ensureProductsFor(viewportStoreIds(), 200).catch(() => {});
  for (const item of S.basket.slice(0, 12)) await ensureSearchProducts(item.name).catch(() => {});
  await ensureProductsFor(S.watchlist.map(w => w.storeId), 50).catch(() => {});
}

/* ═══════════ PRICE COMPARISON ═══════════ */
export async function searchPrices(query) {
  const q = norm(query);
  if (q.length < 2) { $('comp-results').innerHTML = `<div class="comp-summary">${t.typeMore}</div>`; $('comp-summary').textContent = ''; return; }
  $('comp-results').innerHTML = `<div class="spinner"></div>`;
  await ensureCompareProducts(query);
  const results = [];
  for (const [sid, prods] of Object.entries(S.productsCache)) {
    const store = S.stores[sid]; if (!store) continue;
    for (const [pid, p] of Object.entries(prods)) {
      if (!norm(p.name).includes(q)) continue;
      const dist = distTo(store);
      const price = effPrice(p);
      results.push({
        sid, pid, storeName: store.name, prodName: p.name,
        price, originalPrice: p.price, offer: hasOffer(p),
        inStock: !!p.in_stock, hidePrice: !!p.hide_price,
        isOpen: storeIsOpen(store), dist,
        total: (!p.hide_price && dist != null) ? price + travelCost(dist) : null
      });
    }
  }
  S.compResults = results;
  renderCompResults();
}
function renderCompResults() {
  const results = S.compResults;
  const q = $('comp-search').value.trim();
  $('comp-total-note').hidden = S.compSort !== 'total';
  if (S.compSort === 'total') $('comp-total-note').textContent = t.totalNote(S.travelCost);
  if (!results.length) {
    $('comp-summary').textContent = '';
    $('comp-results').innerHTML = emptyState('search', t.noProduct(q), t.tryOther);
    return;
  }
  const sorted = [...results].sort((a, b) => {
    if (S.compSort === 'open' && a.isOpen !== b.isOpen) return b.isOpen - a.isOpen;
    if (S.compSort === 'dist') return (a.dist ?? 1e9) - (b.dist ?? 1e9);
    if (a.hidePrice && !b.hidePrice) return 1;
    if (!a.hidePrice && b.hidePrice) return -1;
    if (!a.inStock && b.inStock) return 1;
    if (a.inStock && !b.inStock) return -1;
    if (S.compSort === 'total') return (a.total ?? 1e12) - (b.total ?? 1e12);
    return a.price - b.price;
  });
  const cheapest = sorted.find(r => !r.hidePrice && r.inStock);
  $('comp-summary').textContent = t.foundIn(sorted.length, cheapest ? fmt(cheapest.price) : '—');
  $('comp-results').innerHTML = sorted.map((r, i) => {
    const isCheapest = i === 0 && !r.hidePrice && r.inStock;
    return `<button class="comp-card ${isCheapest ? 'cheapest' : ''}" data-cheapest="${esc(t.cheapestBadge)}" data-comp-store="${r.sid}" data-comp-prod="${r.pid}">
      <span class="comp-rank">${i + 1}</span>
      <span class="comp-info">
        <span class="comp-prod">${esc(r.prodName)}</span>
        <span class="comp-store">${icon('store')} ${esc(r.storeName)}</span>
        <span class="comp-badges">
          <span class="badge ${r.isOpen ? 'b-open' : 'b-closed'}">${r.isOpen ? t.open : t.closed}</span>
          ${r.dist != null ? `<span class="badge b-dist">${icon('map-pin')} ${bdi(`${locIsReal() ? '' : '≈ '}${fmtDist(r.dist, curLang)}`)}</span>` : ''}
          ${!r.inStock ? `<span class="badge b-closed">${t.outStock}</span>` : ''}
        </span>
      </span>
      <span class="comp-price">
        ${r.hidePrice ? `<span style="font-size:11px;color:var(--muted);font-weight:700">${t.callPrice}</span>`
          : `<span class="main">${fmt(r.price)}</span>${r.offer ? `<br><span class="old">${fmt(r.originalPrice)}</span>` : ''}${S.compSort === 'total' && r.total != null ? `<br><span class="total">${t.totalCost}: ${fmt(r.total)}</span>` : ''}`}
      </span>
      <span class="comp-go">${icon('chevron-right')}</span>
    </button>`;
  }).join('');
}

/* ═══════════ BASKET ═══════════ */
export const isInBasket = name => S.basket.some(i => norm(i.name) === norm(name));
export const basketQty = name => S.basket.find(i => norm(i.name) === norm(name))?.qty || 0;
// Repair any already-saved duplicated lines (same normalized name) by merging.
export function dedupeBasket() {
  const seen = new Map();
  for (const i of S.basket) {
    const k = norm(i.name);
    if (seen.has(k)) seen.get(k).qty += i.qty || 1;
    else seen.set(k, { name: i.name, qty: i.qty || 1 });
  }
  const merged = [...seen.values()];
  if (merged.length !== S.basket.length) { S.basket = merged; saveBasket(); }
}
export function addToBasket(name) {
  dedupeBasket();
  const ex = S.basket.find(i => norm(i.name) === norm(name));
  if (ex) ex.qty += 1; else S.basket.push({ name, qty: 1 });
  saveBasket();
  return basketQty(name);
}
export function setBasketQty(name, qty) {
  dedupeBasket();
  const ix = S.basket.findIndex(i => norm(i.name) === norm(name));
  if (qty < 1) { if (ix >= 0) removeBasketItem(ix); return 0; }
  if (ix >= 0) S.basket[ix].qty = qty; else S.basket.push({ name, qty });
  saveBasket();
  return qty;
}
export function removeBasketItem(ix) {
  const [gone] = S.basket.splice(ix, 1);
  saveBasket();
  if (gone) toastAction(t.removedFromBasket(gone.name), t.undo, () => {
    S.basket.splice(Math.min(ix, S.basket.length), 0, gone);
    saveBasket();
  });
}
function basketSuggestions(q) {
  const names = new Set();
  for (const prods of Object.values(S.productsCache))
    for (const p of Object.values(prods))
      if (norm(p.name).includes(q) && !isInBasket(p.name)) names.add(p.name);
  return [...names].slice(0, 6);
}
function computeBasket() {
  if (!S.basket.length) return [];
  const rows = [];
  for (const [sid, prods] of Object.entries(S.productsCache)) {
    const store = S.stores[sid]; if (!store) continue;
    let sum = 0, missing = 0; const lines = [];
    for (const item of S.basket) {
      const match = Object.values(prods).find(p => norm(p.name) === norm(item.name) && p.in_stock && !p.hide_price);
      if (match) { const unit = effPrice(match); sum += unit * item.qty; lines.push({ name: item.name, qty: item.qty, unit, price: unit * item.qty }); }
      else { missing++; lines.push({ name: item.name, qty: item.qty, price: null }); }
    }
    if (lines.some(l => l.price != null)) rows.push({ sid, store, sum, missing, lines, dist: distTo(store) });
  }
  rows.sort((a, b) => a.missing - b.missing || a.sum - b.sum);
  return rows;
}
/* Split basket (round 12): assign every item to its cheapest store,
   capped at 3 stores (extra stores' items reassign to the cheapest
   chosen store carrying them). Travel per store = round-trip distance
   × per-km cost (Settings) — shown transparently. Compared against
   the best single-store total (items + its travel). */
export function computeSplitBasket() {
  if (!S.basket.length) return null;
  const priceAt = {}; // itemName -> {sid: unit}
  for (const [sid, prods] of Object.entries(S.productsCache)) {
    const store = S.stores[sid]; if (!store || store.suspended) continue;
    for (const item of S.basket) {
      const match = Object.values(prods).find(p => norm(p.name) === norm(item.name) && p.in_stock && !p.hide_price);
      if (match) { (priceAt[item.name] = priceAt[item.name] || {})[sid] = effPrice(match); }
    }
  }
  const items = S.basket.filter(i => priceAt[i.name]);
  if (!items.length) return null;
  // Greedy store set: start with each item's cheapest store; if >3,
  // keep the 3 stores covering the most items (cheapest tie-break).
  const cheapestSid = name => Object.entries(priceAt[name]).sort((a, b) => a[1] - b[1])[0][0];
  let chosen = [...new Set(items.map(i => cheapestSid(i.name)))];
  if (chosen.length > 3) {
    const cover = sid => items.filter(i => cheapestSid(i.name) === sid).length;
    chosen = chosen.sort((a, b) => cover(b) - cover(a)).slice(0, 3);
  }
  const groups = new Map();
  let itemsTotal = 0, missing = S.basket.length - items.length;
  for (const item of items) {
    const options = Object.entries(priceAt[item.name]).filter(([sid]) => chosen.includes(sid)).sort((a, b) => a[1] - b[1]);
    if (!options.length) { missing++; continue; }
    const [sid, unit] = options[0];
    if (!groups.has(sid)) groups.set(sid, { sid, store: S.stores[sid], lines: [], sum: 0, dist: distTo(S.stores[sid]) });
    const g = groups.get(sid);
    g.lines.push({ name: item.name, qty: item.qty, unit, price: unit * item.qty });
    g.sum += unit * item.qty;
    itemsTotal += unit * item.qty;
  }
  let travelTotal = 0;
  for (const g of groups.values()) { g.travel = travelCost(g.dist) || 0; travelTotal += g.travel; }
  return { groups: [...groups.values()], itemsTotal, travelTotal, total: itemsTotal + travelTotal, missing };
}
function splitBasketHTML(rows) {
  const split = computeSplitBasket();
  if (!split || split.groups.length < 2) return '';
  const single = rows.find(r => r.missing === 0) || rows[0];
  const singleTotal = single ? single.sum + (travelCost(single.dist) || 0) : null;
  const splitWins = singleTotal == null || split.total < singleTotal;
  const save = singleTotal != null && splitWins ? singleTotal - split.total : 0;
  return `<div class="split-card ${splitWins ? 'best' : ''}">
    <div class="basket-total-head"><span>${icon('split')}</span><span class="nm">${esc(t.splitTitle)} ${splitWins ? `<span class="badge b-open">${icon('trophy')} ${esc(t.splitBest)}</span>` : ''}</span><span class="basket-sum">${fmt(split.total)}</span></div>
    ${split.groups.map(g => `<div class="basket-lines"><b>${esc(g.store.name)}</b><br>${g.lines.map(l => `${bdi(l.name)} ${num(`×${l.qty}`)} — ${bdi(fmt(l.price))}`).join('<br>')}<br>${icon('route')} ${esc(t.splitTravel)}: ${bdi(fmt(g.travel))}${g.dist != null ? ` (${bdi(`${locIsReal() ? '' : '≈ '}${fmtDist(g.dist, curLang)}`)})` : ''}</div>`).join('')}
    <div class="split-totals">
      <span>${esc(t.splitItems)}: <b>${fmt(split.itemsTotal)}</b></span>
      <span>${esc(t.splitTravel)}: <b>${fmt(split.travelTotal)}</b></span>
      <span>${esc(t.splitTotal)}: <b>${fmt(split.total)}</b></span>
      ${singleTotal != null ? `<span>${esc(t.singleBest)}: <b>${fmt(singleTotal)}</b></span>` : ''}
      ${save > 0 ? `<span class="split-save">${esc(t.splitSave(fmt(save)))}</span>` : ''}
    </div>
    <div class="sheet-sub">${esc(t.splitNote)}</div>
  </div>`;
}
export function renderBasket() {
  dedupeBasket();
  const badge = $('basket-badge');
  const n = S.basket.reduce((a, i) => a + i.qty, 0);
  badge.hidden = !n; badge.textContent = n;
  $('basket-items').innerHTML = S.basket.length ? S.basket.map((i, ix) => `
    <div class="basket-item">
      <span class="nm">${esc(i.name)}</span>
      <span class="qty-ctrl" role="group" aria-label="${esc(t.qtyLbl)}">
        <button class="qty-btn" data-qty="${ix}:-1" aria-label="${esc(t.decrease)}" title="${esc(t.decrease)}">${icon('minus')}</button><b class="qty-n">${i.qty}</b><button class="qty-btn" data-qty="${ix}:1" aria-label="${esc(t.increase)}" title="${esc(t.increase)}">${icon('plus')}</button>
      </span>
      <button class="fav-remove" data-basket-rm="${ix}" aria-label="${esc(t.removeLbl)}" title="${esc(t.removeLbl)}">${icon('x')}</button>
    </div>`).join('') : `<div class="sheet-sub">${t.basketEmpty}</div>`;
  const rows = computeBasket();
  $('basket-results').innerHTML = !S.basket.length ? '' : rows.length ? splitBasketHTML(rows) + rows.map((r, i) => `
    <div class="basket-total-card ${i === 0 && r.missing === 0 ? 'best' : ''}">
      <div class="basket-total-head">
        <span>${icon('store')}</span>
        <span class="nm">${esc(r.store.name)} ${i === 0 && r.missing === 0 ? `<span class="badge b-open">${icon('trophy')} ${t.basketBest}</span>` : ''}</span>
        <span class="basket-sum">${fmt(r.sum)}</span>
      </div>
      <div class="basket-lines">
        ${r.lines.map(l => l.price != null ? `${bdi(l.name)} ${num(`×${l.qty}`)}${l.qty > 1 ? ` (${bdi(fmt(l.unit))})` : ''} — ${bdi(fmt(l.price))}` : `<span class="basket-missing">${bdi(l.name)} — ${t.basketMissing}</span>`).join('<br>')}
        ${r.missing ? `<br><span class="basket-missing">${t.basketPartial(r.missing)}</span>` : ''}
        ${r.dist != null ? `<br>${icon('map-pin')} ${bdi(`${locIsReal() ? '' : '≈ '}${fmtDist(r.dist, curLang)}`)}` : ''}
      </div>
      <button class="btn-soft" style="margin-top:9px" data-basket-open="${r.sid}">${t.viewOnMap} <span class="flip-rtl">${icon('chevron-right')}</span></button>
    </div>`).join('') : emptyState('basket', t.noResults, t.noResultsSub);
}

/* ═══════════ WATCHLIST ═══════════ */
export const isWatching = (sid, pid) => S.watchlist.some(w => w.storeId === sid && w.productId === pid);
export function toggleWatch(storeId, productId, p) {
  if (isWatching(storeId, productId)) {
    S.watchlist = S.watchlist.filter(w => !(w.storeId === storeId && w.productId === productId));
    saveWatchlist(); renderWatchlist();
    toast(t.watchTitle2 + ': ' + t.favRemoved, 3000);
    const wbtn = $('pd-watch'); if (wbtn) { wbtn.classList.remove('on'); wbtn.innerHTML = `${icon('bell')} ${t.watchPrice}`; }
    return;
  }
  const cur = effPrice(p);
  const targetStr = prompt(t.setTarget, String(cur));
  if (targetStr == null) return;
  const target = parseFloat(targetStr);
  if (isNaN(target) || target <= 0) return;
  S.watchlist.push({ storeId, productId, name: p.name, target, lastPrice: cur });
  saveWatchlist(); renderWatchlist();
  toast(t.watching, 3000);
  const btn = $('pd-watch'); if (btn) { btn.classList.add('on'); btn.innerHTML = `${icon('bell')} ${t.watching}`; }
}
export function checkWatchlist() {
  let hits = 0;
  for (const w of S.watchlist) {
    const p = S.productsCache[w.storeId]?.[w.productId];
    if (!p || p.hide_price) continue;
    const cur = effPrice(p);
    if (cur <= w.target) {
      hits++;
      if (w.lastPrice > w.target) toast(t.priceDropped(w.name, fmt(cur)), 4500);
    }
    w.lastPrice = cur;
  }
  saveWatchlist();
  const badge = $('account-badge');
  badge.hidden = !hits; badge.textContent = hits;
  $('menu-watch-n').textContent = hits ? `${hits}` : (S.watchlist.length || '');
  renderWatchlist();
}
export function renderWatchlist() {
  const el = $('watch-list'); if (!el) return;
  if (!S.watchlist.length) { el.innerHTML = emptyState('bell', t.watchEmpty, t.watchEmptySub); return; }
  el.innerHTML = S.watchlist.map((w, ix) => {
    const p = S.productsCache[w.storeId]?.[w.productId];
    const cur = p && !p.hide_price ? effPrice(p) : null;
    const hit = cur != null && cur <= w.target;
    return `<div class="watch-card ${hit ? 'hit' : ''}">
      <div class="watch-row">
        <span class="watch-name">${esc(w.name)}</span>
        <span class="watch-price">${cur != null ? fmt(cur) : '—'}</span>
        <button class="fav-remove" data-watch-rm="${ix}" aria-label="${esc(t.removeLbl)}" title="${esc(t.removeLbl)}">${icon('x')}</button>
      </div>
      <div class="watch-target">${t.watchTarget(fmt(w.target))} · ${esc(S.stores[w.storeId]?.name || '')} ${hit ? '· ' + t.watchHit : ''}</div>
    </div>`;
  }).join('');
}

/* ═══════════ EVENTS ═══════════ */
export function initCompareEvents() {
  $('btn-compare').addEventListener('click', () => openSheet('comp-sheet'));
  $('menu-compare').addEventListener('click', () => { closeSheet('account-sheet'); openSheet('comp-sheet'); });
  $('btn-basket').addEventListener('click', async () => { await ensureBasketProducts(); renderBasket(); openSheet('basket-sheet'); });
  $('menu-basket').addEventListener('click', async () => { closeSheet('account-sheet'); await ensureBasketProducts(); renderBasket(); openSheet('basket-sheet'); });
  $('menu-watch').addEventListener('click', () => { closeSheet('account-sheet'); renderWatchlist(); openSheet('watch-sheet'); });

  const onComp = debounce(v => searchPrices(v), 500);
  $('comp-search').addEventListener('input', e => onComp(e.target.value));
  $('comp-sort-seg').addEventListener('click', e => {
    const b = e.target.closest('[data-sort]'); if (!b) return;
    S.compSort = b.dataset.sort;
    $$('#comp-sort-seg .seg-btn').forEach(x => x.classList.toggle('active', x === b));
    renderCompResults();
  });
  $('btn-comp-share').addEventListener('click', () => {
    if (!S.compResults.length) return;
    const top = [...S.compResults].filter(r => !r.hidePrice).sort((a, b) => a.price - b.price).slice(0, 5);
    const lines = top.map((r, i) => `${i + 1}. ${r.storeName} — ${fmt(r.price)}${r.dist != null ? ` (${fmtDist(r.dist, curLang)})` : ''}`).join('\n');
    shareText('LanGo', t.shareCompText($('comp-search').value.trim(), lines));
  });
  document.addEventListener('click', e => {
    const cc = e.target.closest('[data-comp-store]');
    if (cc) { closeSheet('comp-sheet'); flyToStore(cc.dataset.compStore); setTimeout(() => openDrawer(cc.dataset.compStore), 700); }
    const q = e.target.closest('[data-qty]');
    if (q) { const [ix, d] = q.dataset.qty.split(':'); const i = S.basket[+ix]; if (i) { const nq = i.qty + +d; if (nq < 1) removeBasketItem(+ix); else { i.qty = nq; saveBasket(); } renderBasket(); } }
    const rm = e.target.closest('[data-basket-rm]');
    if (rm) { removeBasketItem(+rm.dataset.basketRm); renderBasket(); }
    const sug = e.target.closest('[data-suggest]');
    if (sug) { addToBasket(sug.dataset.suggest); $('basket-search').value = ''; $('basket-suggest').innerHTML = ''; renderBasket(); }
    const bo = e.target.closest('[data-basket-open]');
    if (bo) { closeSheet('basket-sheet'); flyToStore(bo.dataset.basketOpen); setTimeout(() => openDrawer(bo.dataset.basketOpen), 700); }
    const wr = e.target.closest('[data-watch-rm]');
    if (wr) { S.watchlist.splice(+wr.dataset.watchRm, 1); saveWatchlist(); renderWatchlist(); }
  });
  $('basket-search').addEventListener('input', debounce(async e => {
    const q = norm(e.target.value);
    if (q.length < 2) { $('basket-suggest').innerHTML = ''; return; }
    await ensureCompareProducts(e.target.value);
    const names = basketSuggestions(q);
    $('basket-suggest').innerHTML = names.map(n =>
      `<button class="basket-suggest-item" data-suggest="${esc(n)}"><span>${icon('plus')}</span><span style="flex:1">${esc(n)}</span></button>`).join('');
  }, 250));
  on('basket', renderBasket);
  on('watchlist', renderWatchlist);
  on('lang:changed', () => { renderBasket(); renderWatchlist(); renderCompResults(); });
}
