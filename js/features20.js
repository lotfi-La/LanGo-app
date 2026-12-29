// LanGo v2 — Round 20 features (Lotfi's six approved ideas + referrals):
// server-backed price-watch alerts, scan-in-store → cheapest nearby,
// image search (AI identify → price search), store trust score,
// price heatmap, contributor points/badges, founder referral links,
// admin launch-reset. Trust + points are computed display-side from
// public/ledger data so no client can inflate its own score.
import { S, emit, on, storeIsOpen, effPrice, isPriced, isUnpriced, priceInBase, storeCurrency, tierOf, quotaMonth } from './state.js';
import { $, $$, esc, bdi, toast, debounce, fmtDist, timeSince, getUserId, geohashEncode, geohashCellBounds, normSearch } from './utils.js';
import { t, fmt, fmtCur, fmtApprox, toBase, catLabel, curLang, saveErrText } from './i18n.js';
import { CATEGORY_IDS, CAT_ICON, DEMO, AI_APPCHECK_SITE_KEY } from './config.js';
import { icon } from './icons.js';
import { Data, withTimeout, mapLimit } from './data.js';
import { openSheet, closeSheet, emptyState } from './ui.js';
import { distTo, locIsReal, flyToStore, getMap } from './map.js';
import { ensureStore, confirmStats, openDrawer } from './stores.js';
import { searchPrices } from './compare.js';
import { createScanner, lookupBarcode as lookupBarcodeMulti } from './barcode.js';
import { identifyFromImage } from './ai-extract.js';

/* ═══════════ STORE TRUST SCORE ═══════════
   0–100 from public signals only (ratings, price confirmations,
   price freshness, store age, verified-merchant status). Nothing
   here is writable by the store owner, so the score cannot be
   self-inflated; Sybil confirmations remain possible (audit F-15)
   but are capped at 25 points and need 3+ products for verified. */
export function trustScore(store, rating, confirms, now = Date.now()) {
  if (!store) return 0;
  const count = rating?.count || 0;
  const avg = rating?.avg || 0;
  const bayes = (avg * count + 3.8 * 5) / (count + 5); // prior 3.8★ ×5
  // No ratings yet = no evidence: a neutral-low 10, not the prior's 30.
  let score = count > 0 ? (bayes / 5) * 40 : 10;
  score += Math.min(confirms || 0, 20) / 20 * 25;
  // Freshness counts price activity only — a just-created store with
  // no price updates earns nothing here.
  const freshTs = store.lastPriceUpdateAt || null;
  if (freshTs) {
    const age = now - freshTs;
    score += age <= 7 * 86400000 ? 15 : age <= 30 * 86400000 ? 10 : age <= 90 * 86400000 ? 5 : 0;
  }
  if (store.created_at) {
    const age = now - store.created_at;
    score += age >= 180 * 86400000 ? 10 : age >= 30 * 86400000 ? 6 : age >= 7 * 86400000 ? 3 : 0;
  }
  if ((confirms || 0) >= 10) score += 10; // verified-merchant level confirmations
  if (store.verified_revoked) score = Math.min(score, 20);
  return Math.round(Math.max(0, Math.min(100, score)));
}
export const trustTier = score => score >= 75 ? 'excellent' : score >= 55 ? 'trusted' : score >= 35 ? 'good' : 'new';
export function trustFor(storeId) {
  const store = S.stores[storeId];
  if (!store) return null;
  const rating = S.ratingsCache[storeId] || { avg: 0, count: 0 };
  const confirms = confirmStats(storeId).total;
  const score = trustScore(store, rating, confirms);
  return { score, tier: trustTier(score), rating, confirms };
}
export function trustBadgeHTML(storeId, { full = false } = {}) {
  const tr = trustFor(storeId);
  if (!tr) return '';
  const label = { excellent: t.trustExcellent, trusted: t.trustTrusted, good: t.trustGood, new: t.trustNew }[tr.tier];
  return `<span class="badge b-trust trust-${esc(tr.tier)}" title="${esc(t.trustTip(tr.score))}">${icon('shield')} ${esc(label)}${full ? ` · ${tr.score}` : ''}</span>`;
}
export function trustDetailHTML(storeId) {
  const tr = trustFor(storeId);
  if (!tr) return '';
  const label = { excellent: t.trustExcellent, trusted: t.trustTrusted, good: t.trustGood, new: t.trustNew }[tr.tier];
  return `<div class="trust-box">
    <div class="trust-head"><span class="trust-score trust-${esc(tr.tier)}">${tr.score}</span>
      <span class="trust-meta"><b>${esc(t.trustTitle)} — ${esc(label)}</b>
      <span>${esc(t.trustBreakdown(tr.rating.count, tr.confirms))}</span></span></div>
    <div class="trust-bar"><span class="trust-fill trust-${esc(tr.tier)}" style="width:${esc(tr.score)}%"></span></div>
  </div>`;
}

/* ═══════════ CONTRIBUTOR POINTS & BADGES ═══════════
   Ledger entries are create-only and server-validated against the
   real action (rules). Totals/badges are computed here. Points have
   no monetary value; residual Sybil risk is documented (audit F-15). */
export const POINTS = { confirmations: 2, suggestions: 10, reviews: 3, reports: 5 };
export const BADGE_LEVELS = [
  { min: 400, key: 'ambassador' }, { min: 150, key: 'expert' },
  { min: 50, key: 'active' }, { min: 10, key: 'contributor' }
];
export function pointsTotal(ledger) {
  let total = 0;
  const counts = {};
  for (const [kind, entries] of Object.entries(ledger || {})) {
    const n = Object.keys(entries || {}).length;
    counts[kind] = n;
    total += n * (POINTS[kind] || 0);
  }
  return { total, counts };
}
export const badgeFor = total => BADGE_LEVELS.find(b => total >= b.min) || null;
export function badgeLabel(key) {
  return { ambassador: t.badgeAmbassador, expert: t.badgeExpert, active: t.badgeActive, contributor: t.badgeContributor }[key] || '';
}
export function contributorBadgeHTML(total) {
  const b = badgeFor(total || 0);
  return b ? `<span class="badge b-points" title="${esc(t.pointsTip(total))}">${icon('trophy')} ${esc(badgeLabel(b.key))}</span>` : '';
}
const pointsCache = new Map(); // uid -> total (public ledger read)
export async function pointsTotalFor(uid) {
  if (!uid) return 0;
  if (pointsCache.has(uid)) return pointsCache.get(uid);
  const ledger = await Data.getPoints(uid).catch(() => ({}));
  const { total } = pointsTotal(ledger);
  pointsCache.set(uid, total);
  return total;
}
async function claimAndToast(kind, eid, fields) {
  try {
    await Data.claimPoint(kind, eid, fields);
    pointsCache.delete(getUserId());
    toast(t.pointsEarned(POINTS[kind]), 2600);
    emit('points:changed');
    return true;
  } catch { return false; } // already claimed / not yet eligible — silent
}
export const claimConfirmationPoint = (sid, pid) => {
  const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  return claimAndToast('confirmations', `${sid}__${pid}__${day}`, { sid, pid, day });
};
export const claimReviewPoint = sid => claimAndToast('reviews', sid, {});
/* Suggestions/reports resolve asynchronously (merchant acts later):
   sweep unclaimed accepted ones whenever the account opens. */
export async function claimPendingPoints() {
  try {
    // Round 26: every read bounded — a hung transport resolves to
    // the empty fallback instead of pinning the account card.
    const [ledger, sugs, reps] = await Promise.all([
      withTimeout(Data.getMyPoints(), 8000).catch(() => ({})),
      withTimeout(Data.getMySuggestions(), 8000).catch(() => []),
      withTimeout(Data.getMyReports(), 8000).catch(() => [])
    ]);
    let earned = 0;
    for (const s of sugs) {
      if (s.status !== 'accepted' || ledger.suggestions?.[s.id]) continue;
      if (await Data.claimPoint('suggestions', s.id, {}).then(() => true).catch(() => false)) earned += POINTS.suggestions;
    }
    for (const r of reps) {
      if (r.status !== 'accepted' || ledger.reports?.[r.id]) continue;
      if (await Data.claimPoint('reports', r.id, {}).then(() => true).catch(() => false)) earned += POINTS.reports;
    }
    if (earned) {
      pointsCache.delete(getUserId());
      toast(t.pointsEarned(earned), 3200);
      emit('points:changed');
    }
    return earned;
  } catch { return 0; }
}
/* Round 26: the card paints synchronously (cached ledger, else
   the honest zero state) and refreshes behind a bound. Before, it
   awaited an unbounded SDK read before painting — on Lotfi's
   stalled transport the bordered empty card sat under the account
   header as a blank pill forever. The CSS :empty guard is the
   last-resort net; this paint is the fix. */
let lastLedger = null;
function paintPoints(box, ledger) {
  const { total, counts } = pointsTotal(ledger || {});
  const badge = badgeFor(total);
  const next = [...BADGE_LEVELS].reverse().find(b => total < b.min);
  box.innerHTML = `
    <div class="points-head"><span class="points-total">${icon('trophy')} ${total}</span>
      <span class="points-meta"><b>${esc(t.pointsTitle)}</b>
      <span>${badge ? esc(badgeLabel(badge.key)) : esc(t.pointsNone)}${next ? ` · ${esc(t.pointsNext(next.min - total, badgeLabel(next.key)))}` : ''}</span></span></div>
    <div class="points-grid">
      <span>${esc(t.pointsConfirmations)}<b>${counts.confirmations || 0} × ${POINTS.confirmations}</b></span>
      <span>${esc(t.pointsSuggestions)}<b>${counts.suggestions || 0} × ${POINTS.suggestions}</b></span>
      <span>${esc(t.pointsReviews)}<b>${counts.reviews || 0} × ${POINTS.reviews}</b></span>
      <span>${esc(t.pointsReports)}<b>${counts.reports || 0} × ${POINTS.reports}</b></span>
    </div>
    <div class="sheet-sub">${esc(t.pointsHint)}</div>`;
}
export async function renderPointsCard() {
  const box = $('points-card');
  if (!box) return;
  paintPoints(box, lastLedger || {});
  const ledger = await withTimeout(Data.getMyPoints(), 8000).catch(() => null);
  if (ledger) { lastLedger = ledger; paintPoints(box, ledger); }
}

/* ═══════════ SCAN IN STORE → CHEAPEST NEARBY ═══════════ */
let custScanner = null, custScanBusy = false, scanContextSid = null, custTorchOn = false;
export async function openCustomerScan(contextSid = null) {
  scanContextSid = contextSid || S.drawerStoreId || null;
  custScanBusy = false; custTorchOn = false;
  $('btn-bc-torch')?.classList.remove('torch-on');
  $('barcode-modal').hidden = false;
  $('manual-barcode').value = '';
  $('bc-result').hidden = true;
  $('barcode-status').textContent = t.scanCheapestHint;
  const { setExternalScanHandler } = await import('./seller.js').catch(() => ({}));
  setExternalScanHandler?.(code => handleCustomerCode(code));
  custScanner = createScanner({
    videoEl: $('barcode-video'),
    onResult: code => { handleCustomerCode(code); },
    onState: (st, detail) => {
      if (st === 'scanning') $('btn-bc-torch').hidden = !detail?.torch;
      else if (st === 'error') toast(t.camUnavailable);
    }
  });
}
export async function closeCustomerScan() {
  try { custScanner?.stop(); } catch { /* ignore */ }
  custScanner = null;
  const { setExternalScanHandler } = await import('./seller.js').catch(() => ({}));
  setExternalScanHandler?.(null);
  $('barcode-modal').hidden = true;
}
export async function handleCustomerCode(code) {
  if (custScanBusy) return;
  custScanBusy = true;
  try {
    $('barcode-status').textContent = t.bcFound(code);
    // Round 27: hard bound — the verdict (exists / not exists) must
    // always arrive; a stalled read resolves to the not-found card
    // with its search-by-name action instead of silence.
    const bound = (p, ms, fb) => Promise.race([p, new Promise(r => setTimeout(() => r(fb), ms))]);
    const [entries, idx] = await Promise.all([
      bound(Data.searchByBarcode(code).catch(() => []), 6000, []),
      // Round 30: local index first, then the Open*Facts libraries;
      // a library hit is cached into barcode_index for next time.
      bound(lookupBarcodeMulti(code, c => Data.barcodeLookup(c), (c, info) => Data.cacheBarcodeIndex(c, info)).catch(() => null), 6000, null)
    ]);
    await closeCustomerScan();
    await renderScanResults(code, entries, idx?.name || entries[0]?.name || '');
  } finally { custScanBusy = false; }
}
export async function renderScanResults(code, entries, name) {
  const box = $('scan-results');
  openSheet('scan-sheet');
  $('scan-title').textContent = name || code;
  $('scan-code').textContent = code;
  if (!entries.length) {
    box.innerHTML = emptyState('scan-barcode', t.scanNotFound, t.scanNotFoundSub)
      + `<button class="btn-primary full" id="scan-search-name">${icon('search')} ${esc(t.scanSearchName)}</button>`;
    $('scan-search-name')?.addEventListener('click', async () => {
      closeSheet('scan-sheet');
      openSheet('comp-sheet');
      $('comp-search').value = name || '';
      if (name) searchPrices(name);
    });
    return;
  }
  box.innerHTML = `<div class="spinner"></div>`;
  const offers = [];
  for (const e of entries) {
    const store = S.stores[e.storeId] || await ensureStore(e.storeId).catch(() => null);
    if (!store || store.suspended) continue;
    const dist = distTo(store);
    const priced = e.price != null && e.price > 0;
    offers.push({
      sid: e.storeId, pid: e.pid, store, dist,
      price: e.price, cur: e.currency || storeCurrency(store),
      base: priced ? toBase(e.price, e.currency || storeCurrency(store)) : null,
      isOpen: storeIsOpen(store)
    });
  }
  offers.sort((a, b) => (a.base ?? 1e12) - (b.base ?? 1e12));
  const radiusKm = S.filters.radius > 0 ? S.filters.radius : 10;
  const inRadius = offers.filter(o => o.base != null && (o.dist == null || o.dist <= radiusKm));
  const cheapest = inRadius[0] || offers.find(o => o.base != null) || null;
  const context = scanContextSid ? offers.find(o => o.sid === scanContextSid && o.base != null) : null;
  const refOffer = context || offers.filter(o => o.dist != null).sort((a, b) => a.dist - b.dist)[0] || null;
  let banner = '';
  if (cheapest && refOffer && cheapest.sid !== refOffer.sid && refOffer.base > cheapest.base) {
    banner = `<div class="scan-save">${icon('trophy')} ${esc(t.scanSave(fmt(refOffer.base - cheapest.base), cheapest.store.name, refOffer.store.name))}</div>`;
  } else if (cheapest && refOffer && cheapest.sid === refOffer.sid) {
    banner = `<div class="scan-save ok">${icon('check-circle')} ${esc(t.scanAlreadyCheapest(refOffer.store.name))}</div>`;
  }
  box.innerHTML = banner + offers.map(o => `
    <button class="comp-card ${esc(cheapest && o.sid === cheapest.sid && o.pid === cheapest.pid ? 'cheapest' : '')}" data-scan-store="${esc(o.sid)}" data-scan-prod="${esc(o.pid)}">
      <span class="comp-info">
        <span class="comp-store">${icon('store')} ${esc(o.store.name)} ${trustBadgeHTML(o.sid)}</span>
        <span class="comp-badges">
          <span class="badge ${esc(o.isOpen ? 'b-open' : 'b-closed')}">${o.isOpen ? t.open : t.closed}</span>
          ${o.dist != null ? `<span class="badge b-dist">${icon('map-pin')} ${bdi(`${locIsReal() ? '' : '≈ '}${fmtDist(o.dist, curLang)}`)}</span>` : ''}
          ${context && o.sid === context.sid ? `<span class="badge b-rate">${esc(t.scanHere)}</span>` : ''}
        </span>
      </span>
      <span class="comp-price">${o.base != null
        ? `<span class="main">${fmtCur(o.price, o.cur)}</span>${fmtApprox(o.price, o.cur) ? `<br><span class="comp-approx">${esc(fmtApprox(o.price, o.cur))}</span>` : ''}`
        : `<span class="chip-noprice">${esc(t.noPrice)}</span>`}</span>
      <span class="comp-go">${icon('chevron-right')}</span>
    </button>`).join('')
    + `<div class="sheet-sub">${esc(t.scanRadiusNote(radiusKm))}</div>`;
  box.querySelectorAll('[data-scan-store]').forEach(b => b.addEventListener('click', () => {
    closeSheet('scan-sheet');
    flyToStore(b.dataset.scanStore);
    setTimeout(() => openDrawer(b.dataset.scanStore), 700);
  }));
}

/* ═══════════ IMAGE SEARCH ═══════════ */
let imgSearchFile = null;
export function openImageSearch() {
  imgSearchFile = null;
  $('img-search-preview').hidden = true;
  $('img-search-go').disabled = true;
  $('img-search-status').textContent = '';
  openSheet('img-search-sheet');
}
async function runImageSearch() {
  if (!imgSearchFile) return;
  const btn = $('img-search-go'), status = $('img-search-status');
  btn.disabled = true;
  status.textContent = t.imgSearchWorking;
  try {
    const out = await identifyFromImage(imgSearchFile, {
      demo: DEMO, firebaseApp: Data.firebaseApp, appCheckSiteKey: AI_APPCHECK_SITE_KEY, lang: curLang
    });
    if (!out?.name) { status.textContent = t.imgSearchNone; return; }
    closeSheet('img-search-sheet');
    openSheet('comp-sheet');
    $('comp-search').value = out.name;
    toast(t.imgSearchFound(out.name), 3200);
    searchPrices(out.name);
  } catch (e) {
    status.textContent = saveErrText(e);
  } finally { btn.disabled = false; }
}

/* ═══════════ PRICE HEATMAP ═══════════ */
let heatLayer = null, heatActive = false, heatGen = 0, heatMode = 'category', heatTerm = '', heatCat = 'food'; // default category: toggling colours immediately (empty product term coloured nothing)
const HEAT_CELL = 6; // geohash precision ≈ 1.2km × 0.6km cells
function heatColor(ratio, alpha) {
  // green (cheap) → amber → red (expensive)
  const stops = [[46, 160, 67], [210, 180, 60], [235, 91, 56]];
  const x = Math.max(0, Math.min(1, ratio)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x)), f = x - i;
  const c = stops[i].map((v, j) => Math.round(v + (stops[i + 1][j] - v) * f));
  return alpha == null ? `rgb(${c[0]},${c[1]},${c[2]})` : `rgba(${c[0]},${c[1]},${c[2]},${alpha})`;
}
export function heatCells(entries, storesById) {
  const cells = new Map();
  for (const e of entries) {
    if (e.price == null || !(e.price > 0)) continue;
    const store = storesById[e.storeId];
    const gh = store?.geohash || (store?.location?.lat != null ? geohashEncode(store.location.lat, store.location.lng, 9) : null);
    if (!gh) continue;
    const cell = gh.slice(0, HEAT_CELL);
    const base = toBase(e.price, e.currency || 'DZD');
    if (base == null) continue;
    const c = cells.get(cell) || { cell, sum: 0, n: 0, min: Infinity, stores: new Set() };
    c.sum += base; c.n++; c.min = Math.min(c.min, base); c.stores.add(e.storeId);
    cells.set(cell, c);
  }
  return [...cells.values()].map(c => ({ ...c, avg: c.sum / c.n, stores: c.stores.size }));
}
export async function renderHeatmap() {
  const map = getMap();
  if (!map || !heatActive) return;
  const gen = ++heatGen; // stale async renders must never re-add after toggle-off
  const entries = heatMode === 'category' || !heatTerm
    ? await Data.searchByCategory(heatCat, 300).catch(() => [])
    : await Data.searchProductIndex(normSearch(heatTerm), 300).catch(() => []);
  const storeIds = [...new Set(entries.map(e => e.storeId))];
  await Promise.all(storeIds.filter(id => !S.stores[id]).slice(0, 120).map(id => ensureStore(id).catch(() => null)));
  if (!heatActive || gen !== heatGen) return;
  const cells = heatCells(entries, S.stores);
  if (heatLayer) { map.removeLayer(heatLayer); heatLayer = null; }
  const legend = $('heat-legend');
  if (!cells.length) {
    if (legend) { legend.hidden = false; legend.innerHTML = esc(t.heatNoData); }
    return;
  }
  const avgs = cells.map(c => c.avg);
  const lo = Math.min(...avgs), hi = Math.max(...avgs);
  heatLayer = L.layerGroup();
  for (const c of cells) {
    const b = geohashCellBounds(c.cell);
    if (!b) continue;
    const ratio = hi > lo ? (c.avg - lo) / (hi - lo) : 0.5;
    // Soft circular gradient blob (no hard-edged squares): radial fade to transparent.
    const size = 190;
    const blob = L.marker([(b.south + b.north) / 2, (b.west + b.east) / 2], {
      interactive: false, keyboard: false,
      icon: L.divIcon({ className: 'heat-blob-wrap', iconSize: [size, size], iconAnchor: [size / 2, size / 2],
        html: `<span class="heat-blob" style="background:radial-gradient(circle, ${heatColor(ratio, 0.62)} 0%, ${heatColor(ratio, 0.38)} 38%, ${heatColor(ratio, 0.14)} 62%, ${heatColor(ratio, 0)} 74%)"></span>` })
    });
    blob.addTo(heatLayer);
    const label = L.marker([(b.south + b.north) / 2, (b.west + b.east) / 2], {
      interactive: false,
      icon: L.divIcon({ className: 'heat-label-wrap', html: `<span class="heat-label">${esc(fmt(Math.round(c.avg)))}</span>`, iconSize: null })
    });
    label.addTo(heatLayer);
  }
  heatLayer.addTo(map);
  if (legend) {
    legend.hidden = false;
    legend.innerHTML = `<span class="heat-grad"></span><span>${esc(t.heatLegend(fmt(Math.round(lo)), fmt(Math.round(hi))))}</span>`;
  }
}
export function setHeatmap(onState) {
  heatActive = !!onState;
  const sw = $('heat-switch');
  if (sw) { sw.classList.toggle('on', heatActive); sw.setAttribute('aria-checked', String(heatActive)); }
  $('heat-controls').hidden = !heatActive;
  if (!heatActive) {
    heatGen++; // invalidate any in-flight render so it cannot resurrect the layer
    const map = getMap();
    if (map && heatLayer) { try { map.removeLayer(heatLayer); } catch { /* already gone */ } }
    heatLayer = null;
    document.querySelectorAll('.heat-blob-wrap, .heat-label-wrap').forEach(el => el.remove());
    const legend = $('heat-legend'); if (legend) legend.hidden = true;
    return;
  }
  renderHeatmap();
}
const debouncedHeat = debounce(() => { if (heatActive) renderHeatmap(); }, 600);

/* ═══════════ REFERRAL CARD (seller) ═══════════ */
export async function renderReferralCard() {
  const box = $('referral-card');
  const sid = S.selectedSellerStoreId;
  if (!box) return;
  if (!sid || !S.stores[sid] || S.stores[sid].testStore) { box.hidden = true; return; }
  box.hidden = false;
  const store = S.stores[sid];
  const link = `${location.origin}${location.pathname}?ref=${sid}`;
  const stats = await Data.getReferralStats(sid).catch(() => ({ total: 0, credited: 0 }));
  const bonus = S.user ? await Data.getAiBonus(S.user.uid, quotaMonth()).catch(() => 0) : 0;
  box.innerHTML = `
    <div class="sec-title">${icon('users')} ${esc(t.referralTitle)}</div>
    <div class="sheet-sub">${esc(t.referralHint)}</div>
    <div class="referral-link-row">
      <input class="f-input" id="referral-link" dir="ltr" readonly value="${esc(link)}">
      <button class="btn-soft" id="referral-copy">${icon('link')} ${esc(t.referralCopy)}</button>
      <button class="btn-soft" id="referral-share">${icon('share')} ${esc(t.referralShare)}</button>
    </div>
    <div class="sheet-sub">${esc(t.referralStats(stats.credited, stats.total))}${bonus ? ` · ${esc(t.referralBonusLbl(bonus))}` : ''}</div>`;
  $('referral-copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(link); toast(t.referralCopied); }
    catch { $('referral-link').select(); toast(t.referralCopied); }
  });
  $('referral-share').addEventListener('click', () => {
    const text = t.referralMsg(store.name, link);
    if (navigator.share) navigator.share({ title: 'LanGo', text }).catch(() => {});
    else window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
  });
}

/* ═══════════ ADMIN: REFERRALS + LAUNCH RESET ═══════════ */
export async function renderAdminReferrals() {
  const box = $('admin-referrals');
  if (!box) return;
  // Referrals are keyed by inviter store; walk loaded admin stores.
  // r34: bounded parallel (was one unbounded SDK read per store,
  // sequentially, with no loading state).
  box.innerHTML = '<div class="spinner"></div>';
  const rows = [];
  const sids = Object.keys(S.stores);
  let scanned = 0;
  await mapLimit(sids, 6, async sid => {
    const st = await Data.getReferralStats(sid).catch(() => null);
    for (const r of st?.list || []) rows.push({ inviterSid: sid, ...r });
    box.dataset.progress = `${++scanned}/${sids.length}`;
  });
  box.innerHTML = rows.length ? rows.map(r => `
    <div class="admin-row">
      <span class="info"><span class="nm">${esc(S.stores[r.inviterSid]?.name || r.inviterSid)} ← ${esc(S.stores[r.inviteeSid]?.name || r.inviteeSid)}</span>
      <span class="mt" style="display:block">${esc(t.referralStatus(r.status))} · ${r.ts ? new Date(r.ts).toLocaleDateString(curLang === 'ar' ? 'ar-DZ' : 'en-GB') : ''}</span></span>
      ${r.status !== 'revoked' ? `<span class="admin-acts"><button class="btn-admin-sm danger" data-revoke-ref="${esc(r.inviterSid)}:${esc(r.inviteeSid)}">${esc(t.referralRevoke)}</button></span>` : ''}
    </div>`).join('') : emptyState('users', t.referralNone);
  box.querySelectorAll('[data-revoke-ref]').forEach(b => b.addEventListener('click', async () => {
    if (b.disabled) return;
    const [inv, invitee] = b.dataset.revokeRef.split(':');
    b.disabled = true;
    try { await Data.revokeReferral(inv, invitee); b.closest('.admin-row')?.remove(); }
    catch (e) { b.disabled = false; toast(saveErrText(e)); }
  }));
}
export function renderAdminReset() {
  const box = $('admin-reset');
  if (!box) return;
  const testCount = Object.values(S.stores).filter(s => s.testStore).length;
  box.innerHTML = `
    <div class="sheet-sub">${esc(t.resetHint(testCount))}</div>
    <input class="f-input" id="reset-confirm" placeholder="${esc(t.resetTypeHint)}" autocomplete="off">
    <button class="btn-danger full" id="btn-reset-launch" disabled>${icon('alert-triangle')} ${esc(t.resetBtn)}</button>
    <div class="sheet-sub" id="reset-status"></div>`;
  const input = $('reset-confirm'), btn = $('btn-reset-launch');
  input.addEventListener('input', () => {
    btn.disabled = input.value.trim() !== 'RESET' && input.value.trim() !== 'إعادة تعيين';
  });
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    $('reset-status').textContent = t.resetRunning(0, 0);
    try {
      const res = await Data.resetLaunchData((n, total, phase, detail) => { $('reset-status').textContent = t.resetRunning(n, total, phase, detail); });
      const failNote = res.failed ? ` — ${res.failed} failed: ${(res.failedNames || []).join(', ')}` : '';
      $('reset-status').textContent = t.resetDone(res.storesDeleted, res.ranksReset) + failNote;
      toast(t.resetDone(res.storesDeleted, res.ranksReset) + failNote, res.failed ? 8000 : 5000);
      if (!res.failed) setTimeout(() => location.reload(), 1600);
      else btn.disabled = false;
    } catch (e) {
      $('reset-status').textContent = saveErrText(e);
      btn.disabled = false;
    }
  });
}

/* ═══════════ WIRING ═══════════ */
export function initFeatures20() {
  // Capture ?ref= at boot (survives until first store creation).
  try {
    const ref = new URLSearchParams(location.search).get('ref');
    if (ref && /^[\w-]{4,80}$/.test(ref)) localStorage.setItem('lango_ref', ref);
  } catch { /* ignore */ }
  $('btn-scan-cheapest')?.addEventListener('click', () => openCustomerScan());
  $('btn-img-search')?.addEventListener('click', openImageSearch);
  $('img-search-file')?.addEventListener('change', e => {
    imgSearchFile = e.target.files?.[0] || null;
    const prev = $('img-search-preview');
    if (imgSearchFile && prev) {
      prev.src = URL.createObjectURL(imgSearchFile);
      prev.hidden = false;
    }
    $('img-search-go').disabled = !imgSearchFile;
  });
  $('img-search-go')?.addEventListener('click', runImageSearch);
  $('btn-barcode-close')?.addEventListener('click', () => { if (custScanner) closeCustomerScan(); });
  // Round 27: the torch button was wired only to the seller scanner —
  // in the customer scan (Lotfi's screenshot) it did nothing at all.
  $('btn-bc-torch')?.addEventListener('click', async () => {
    if (!custScanner) return;
    const next = !custTorchOn;
    custTorchOn = next; $('btn-bc-torch').classList.toggle('torch-on', custTorchOn); // optimistic: instant
    custScanner.setTorch(next).then(ok => { if (!ok && custTorchOn === next) { custTorchOn = !next; $('btn-bc-torch').classList.toggle('torch-on', custTorchOn); toast(t.bcTorchFail ?? 'تعذّر تشغيل الإضاءة على هذا الجهاز'); } }).catch(() => {});
  });
  // Heatmap controls live in the layers popover.
  $('heat-switch')?.addEventListener('click', () => setHeatmap(!heatActive));
  $('heat-mode-seg')?.addEventListener('click', e => {
    const b = e.target.closest('[data-heat-mode]'); if (!b) return;
    heatMode = b.dataset.heatMode;
    $$('#heat-mode-seg .seg-btn').forEach(x => x.classList.toggle('active', x === b));
    $('heat-product-row').hidden = heatMode !== 'product';
    $('heat-cat-row').hidden = heatMode !== 'category';
    if (heatActive) renderHeatmap();
  });
  $('heat-term')?.addEventListener('input', debounce(e => { heatTerm = e.target.value.trim(); if (heatActive) renderHeatmap(); }, 500));
  const catRow = $('heat-cats');
  if (catRow) {
    catRow.innerHTML = CATEGORY_IDS.filter(c => c !== 'other' && c !== 'all').map(c =>
      `<button class="chip ${esc(c === heatCat ? 'on' : '')}" data-heat-cat="${esc(c)}">${icon(CAT_ICON[c] || 'tag')} ${esc(catLabel(c))}</button>`).join('');
    catRow.addEventListener('click', e => {
      const b = e.target.closest('[data-heat-cat]'); if (!b) return;
      heatCat = b.dataset.heatCat;
      catRow.querySelectorAll('.chip').forEach(x => x.classList.toggle('on', x === b));
      if (heatActive) renderHeatmap();
    });
  }
  on('map:moved', debouncedHeat);
  on('points:changed', renderPointsCard);
  on('admin:opened', () => { renderAdminReferrals(); renderAdminReset(); });
  on('seller:rendered', renderReferralCard);
  on('lang:changed', () => { renderPointsCard(); renderReferralCard(); });
  if (DEMO) window.__lango.features = {
    trustScore, trustTier, trustFor, pointsTotal, badgeFor, heatCells,
    setHeatmap, renderHeatmap, handleCustomerCode, renderScanResults,
    claimPendingPoints, renderPointsCard, renderReferralCard, renderAdminReset
  };
}
