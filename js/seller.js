// LanGo v2 — seller area: auth, dashboard, store/product management, barcode, admin
import { S, emit, on, storeIsOpen, effPrice, hasOffer, isPriced, isUnpriced, storeCurrency, priceInBase, storeThumb, prodThumb, tierOf, tierState, tierActive, tierUntil, hasFeature, merchantTier, aiQuotaFor, quotaMonth, quotaResetLabel } from './state.js';
import { $, $$, esc, safeImg, toast, timeSince, processImageFile, starsHTML, normSearch } from './utils.js';
import { sameProduct } from './match.js';
import { pickAndProcessImage } from './image-editor.js';
import { t, fmt, fmtCur, catLabel, subcatLabel, specLabel, curLang, saveErrText } from './i18n.js';
import { CAT_ICON, CATEGORY_IDS, SUBCATS, CAT_FIELDS, DEMO, VIP_LIMIT, FOUNDER_LIMIT, AI_APPCHECK_SITE_KEY, CURRENCIES, BASE_CURRENCY, ACCENT_PALETTE, PRICING, OFFER_INTERVAL_MS } from './config.js';
import { icon } from './icons.js';
import { createScanner, decodeImageFile, lookupBarcode as lookupBarcodeMulti, loadRecentScans, pushRecentScan } from './barcode.js';
import { parsePosFile, detectMapping, buildPreview, planImport, toProductData } from './pos-import.js';
import { extractFromImage, buildCorrectionRecord, fileToInlineData, validateImageUrl } from './ai-extract.js';
import { mountCityPicker, cityLabel } from './cities.js';
import { Data, withTimeout } from './data.js';
import { openSheet, closeSheet, showScreen, setTab, bindSwitch, setBusy, emptyState, skeletonCards } from './ui.js';
import { initModalMap } from './map.js';
import { ensureProducts, vipBadgesHTML } from './stores.js';
import { openGroup } from './community.js';

let authMode = 'login';
let editingStoreId = null, editingProductId = null;
let statusMode = 'manual';
let modalLat = 0, modalLng = 0;
let pendingImgData = null, pendingCoverData = null; // processed dataURLs (preview = exactly what will be saved)
/* External image-URL validation state (round 10): a pasted link is only
   accepted after a real load test (validateImageUrl). basePreview is the
   fallback preview from an upload or the product's existing image —
   an invalid URL restores it instead of showing a placeholder. */
let imgUrlState = { url: '', status: 'empty' }; // empty|checking|ok|invalid
let imgUrlToken = 0; // stale-validation guard
let basePreview = null; // {src, hint} | null
let storeCity = null; // {name, ar, lat, lng, cc, wilaya?} from the city picker
let switches = {};
let sellerProducts = {};
let staleOnly = false; // nudge jump: inventory filtered to >7-day prices
let unpricedOnly = false; // nudge jump: inventory filtered to unpriced products
let suggestionsCache = []; // customer price suggestions for the selected store
let nudgeToastShown = false;
let bulkMode = false;
const bulkSelected = new Set();

const fbErr = code => t.fbErr[code] || (curLang === 'ar' ? 'حدث خطأ غير معروف' : 'Unknown error');
/* TEMP i18n fallback (round 10): keys below are not in i18n.js yet —
   parent to add them (exact strings in the round-10 report):
   aiStageUploading, imgUrlInvalid, imgUrlChecking. Until then T()
   returns the built-in Arabic/English fallback. */
const T = (k, ar, en) => (typeof t?.[k] === 'string' && t[k]) ? t[k] : (curLang === 'ar' ? ar : en);
const showAuthErr = m => { const e = $('auth-err'); e.hidden = false; e.textContent = m; $('auth-ok').hidden = true; };
const showAuthOk = m => { const e = $('auth-ok'); e.hidden = false; e.textContent = m; $('auth-err').hidden = true; };
const isAdmin = () => !!S.isAdmin; // cached from RTDB admins/<uid> at sign-in (Data.isAdmin)

/* ═══════════ AUTH ═══════════ */
function setAuthMode(mode) {
  authMode = mode;
  const reg = mode === 'register';
  $('tab-login').classList.toggle('active', !reg);
  $('tab-register').classList.toggle('active', reg);
  $('confirm-wrap').hidden = !reg;
  $('register-fields').hidden = !reg;
  $('pass-meter').hidden = !reg;
  $('btn-forgot').hidden = reg;
  $('btn-login').querySelector('span').textContent = reg ? t.createAccount : t.loginBtn;
  $('auth-pass').autocomplete = reg ? 'new-password' : 'current-password';
  $('auth-err').hidden = true; $('auth-ok').hidden = true;
}
function passStrength(p) {
  let s = 0;
  if (p.length >= 6) s++; if (p.length >= 10) s++;
  if (/[A-Z]/.test(p) && /[a-z]/.test(p)) s++;
  if (/\d/.test(p)) s++; if (/[^A-Za-z0-9]/.test(p)) s++;
  return s;
}
async function doAuth(e) {
  e.preventDefault();
  const email = $('auth-email').value.trim(), pass = $('auth-pass').value;
  $('auth-err').hidden = true; $('auth-ok').hidden = true;
  if (!email || !pass) { showAuthErr(t.enterCreds); return; }
  if (authMode === 'register') {
    if (pass.length < 6) { showAuthErr(t.passLen); return; }
    if (pass !== $('auth-confirm').value) { showAuthErr(t.passMismatch); return; }
  }
  const btn = $('btn-login');
  setBusy(btn, true, t.loggingIn);
  try {
    if (authMode === 'login') {
      await Data.signIn(email, pass);
      showScreen('seller');
    } else {
      const profile = {};
      const owner = $('auth-owner').value.trim(), storeName = $('auth-store-name').value.trim(), phone = $('auth-phone').value.trim();
      if (owner) profile.owner_name = owner;
      if (storeName) profile.first_store_name = storeName;
      if (phone) profile.phone = phone;
      profile.created_at = Date.now();
      await Data.register(email, pass, profile);
      showAuthOk(t.accountCreated(email));
      setTimeout(() => { showScreen('seller'); if (storeName) openStoreForm(null, storeName); }, 1200);
    }
  } catch (err) { showAuthErr(fbErr(err.code)); }
  finally { setBusy(btn, false); }
}
async function forgotPassword() {
  const email = $('auth-email').value.trim();
  if (!email) { showAuthErr(t.resetNeedEmail); return; }
  try { await Data.resetPassword(email); showAuthOk(t.resetSent); }
  catch (err) { showAuthErr(fbErr(err.code)); }
}

/* ═══════════ SELLER STORES ═══════════ */
function statusBadge(s) {
  if (s.status_mode === '24h') return `<span class="badge b-24h">${t.h24}</span>`;
  return storeIsOpen(s) ? `<span class="badge b-open">${t.open}</span>` : `<span class="badge b-closed">${t.closed}</span>`;
}
let sellerStoresSeq = 0;
async function renderSellerStores(ids) {
  // Round 26: the server id list is truth. A store deleted elsewhere
  // (Admin trim) must vanish here too — the stale cache kept Mud
  // selected and its «تاجر مؤسس #6» banner alive (Lotfi live).
  const idSet = new Set(ids);
  for (const [id, s] of Object.entries(S.stores))
    if (S.user && s.owner === S.user.uid && !idSet.has(id)) { delete S.stores[id]; delete S.productsCache[id]; S.confirmedStores.delete(id); }
  if (S.selectedSellerStoreId && !idSet.has(S.selectedSellerStoreId)) {
    S.selectedSellerStoreId = null;
    $('inv-section').hidden = true; $('attention-box').hidden = true; $('seller-ratings').hidden = true;
    const tierBox = $('seller-tier'); if (tierBox) tierBox.hidden = true;
  }
  // Own stores may sit outside the loaded map regions (round 17):
  // fetch any missing ones by id before rendering.
  const missing = ids.filter(id => !S.stores[id]);
  if (missing.length) {
    const seq = ++sellerStoresSeq;
    await Promise.all(missing.map(async id => {
      const s = await Data.getStore(id).catch(() => null);
      if (s) { S.stores[id] = s; S.confirmedStores.add(id); }
    }));
    if (seq !== sellerStoresSeq) return;
  }
  const el = $('my-stores-list');
  if (!ids.length) { el.innerHTML = emptyState('store', t.noStores, t.noStoresSub); $('inv-section').hidden = true; $('attention-box').hidden = true; return; }
  el.innerHTML = ids.map(id => {
    const s = S.stores[id]; if (!s) return '';
    return `<div class="store-sel ${esc(id === S.selectedSellerStoreId ? 'on' : '')}" data-seller-store="${esc(id)}" role="button" tabindex="0">
      <span>${icon('store')}</span>
      <span style="flex:1;min-width:0">
        <span style="display:block;font-size:13.5px;font-weight:800">${esc(s.name)}</span>
        <span style="display:block;font-size:11px;color:var(--muted)">${t.manageProds}${s.branchOf ? ` · ${esc(t.branchOf)} ${esc(S.stores[s.branchOf]?.name || '')}` : ''}</span>
      </span>
      ${statusBadge(s)}
      <span class="acts">
        ${!s.branchOf ? `<button class="btn-icon-sm" data-add-branch="${esc(id)}" aria-label="${esc(t.addBranch)}" title="${esc(t.addBranch)}">${icon('split')}</button>` : ''}
        <button class="btn-icon-sm" data-store-qr="${esc(id)}" aria-label="${esc(t.storeQr)}" title="${esc(t.storeQr)}">${icon('qr')}</button>
        <button class="btn-icon-sm" data-edit-store="${esc(id)}" aria-label="${esc(t.editStore)}" title="${esc(t.editStore)}">${icon('pencil')}</button>
        <button class="btn-icon-sm del" data-del-store="${esc(id)}" aria-label="${esc(t.deleteStore)}" title="${esc(t.deleteStore)}">${icon('trash')}</button>
      </span>
    </div>`;
  }).join('');
}
async function selectSellerStore(id) {
  S.selectedSellerStoreId = id;
  Data.onSellerStores(S.user.uid, renderSellerStores);
  $('inv-section').hidden = false;
  $('inv-ttl').textContent = S.stores[id]?.name || '';
  $('inv-list').innerHTML = skeletonCards(2);
  try {
    sellerProducts = await ensureProducts(id, { force: true });
    staleOnly = false; unpricedOnly = false;
    renderInventory();
    renderAttention();
    renderSuggestions();
    renderPriceReports();
    renderSellerRatings();
    renderMentions();
    renderRequests();
    emit('seller:rendered'); // round 20: referral card
    renderTierCard();
    renderAnalytics();
    renderMarketReport();
    maybeOpenWizard();
    ownerMaintenance(id).catch(() => {});
  } catch {
    $('inv-list').innerHTML = emptyState('x-circle', t.loadErr, '', `<br><button class="btn-soft" data-retry-store="${esc(id)}">${t.retryLoad}</button>`);
  }
}
function renderAttention() {
  const prods = Object.values(sellerProducts);
  const now = Date.now(), DAY = 86400000;
  const items = [];
  const out = prods.filter(p => !p.in_stock).length;
  const noImg = prods.filter(p => !p.image_url).length;
  const stale = prods.filter(p => (p.updated_at || 0) < now - 30 * DAY).length;
  // Update nudge (round 12): ≥5 prices older than 7 days → banner with
  // one-tap jump to the stale items; toast once per login session.
  const stale7 = prods.filter(p => (p.updated_at || p.created_at || 0) < now - 7 * DAY).length;
  if (stale7 >= 5) {
    items.push(`${icon('clock')} ${esc(t.nudgeStale(stale7))} <button class="btn-soft sm" data-nudge-stale>${esc(t.nudgeGo)}</button>`);
    if (!nudgeToastShown) { nudgeToastShown = true; toast(t.nudgeStale(stale7), 4500); }
  }
  const unpriced = prods.filter(isUnpriced).length;
  if (unpriced) items.push(`${icon('tag')} ${esc(t.nudgeUnpriced(unpriced))} <button class="btn-soft sm" data-nudge-unpriced>${esc(t.nudgePriceNow)}</button>`);
  if (out) items.push(`${icon('package')} ${t.attOutStock(out)}`);
  if (noImg) items.push(`${icon('camera')} ${t.attNoImg(noImg)}`);
  if (stale) items.push(`${icon('clock')} ${t.attStale(stale)}`);
  const r = S.ratingsCache[S.selectedSellerStoreId];
  if (r && r.avg < 3.5 && r.count >= 2) items.push(`${icon('star')} ${t.attLowRated}`);
  $('attention-box').hidden = false;
  $('attention-list').innerHTML = items.length ? items.map(i => `<div>${i}</div>`).join('') : `<div>${t.attNone}</div>`;
}
/* Customer price suggestions (round 19): merchant adopts (sets the
   real price, suggestion clears) or dismisses. Suggestions never
   enter comparison until adopted. */
async function renderSuggestions() {
  let box = $('seller-suggestions');
  if (!box) {
    box = document.createElement('section');
    box.id = 'seller-suggestions'; box.className = 'card';
    $('attention-box').insertAdjacentElement('afterend', box);
  }
  try {
    suggestionsCache = await Data.getSuggestionsForStore(S.selectedSellerStoreId);
  } catch { suggestionsCache = []; }
  const store = S.stores[S.selectedSellerStoreId];
  const cur = storeCurrency(store);
  box.hidden = false;
  box.innerHTML = `<div class="sec-title">${icon('tag')} ${esc(t.suggestionsTitle)} <span class="num" dir="ltr">(${suggestionsCache.length})</span></div>` +
    (suggestionsCache.length ? suggestionsCache.map(sg => `<div class="admin-row">
      <span class="info"><span class="nm">${esc(sellerProducts[sg.pid]?.name || '')}</span>
      <span class="mt" style="display:block">${esc(t.suggestedPrice(fmtCur(sg.price, cur)))} · ${timeSince(sg.ts, curLang)}</span></span>
      <span class="admin-acts">
        <button class="btn-admin-sm on" data-sug-adopt="${esc(sg.id)}">${esc(t.adoptSuggestion)}</button>
        <button class="btn-admin-sm" data-sug-dismiss="${esc(sg.id)}">${esc(t.dismissSuggestion)}</button>
      </span>
    </div>`).join('') : `<div class="sheet-sub">${esc(t.noSuggestions)}</div>`);
  renderInventory();
}
async function togglePin(prodId) {
  const store = S.stores[S.selectedSellerStoreId];
  const p = sellerProducts[prodId]; if (!p) return;
  const tier = tierActive(store) ? tierOf(store) : null;
  const limit = tier === 'founder' ? 3 : tier === 'vip' ? 1 : 0;
  const pinnedCount = Object.values(sellerProducts).filter(x => x.pinned).length;
  if (!p.pinned && pinnedCount >= limit) { toast(t.pinLimit(limit), 4000); return; }
  try {
    const { all } = await Data.saveProduct(S.selectedSellerStoreId, { ...p, pinned: !p.pinned, updated_at: Date.now() }, prodId, effPrice(p));
    sellerProducts = all;
    renderInventory();
    emit('products:changed');
  } catch (e) { toast(saveErrText(e)); }
}
/* Merchant price reports (round 12 report loop): open reports for the
   selected store with one-tap accept-correction / dismiss. */
async function renderPriceReports() {
  let box = $('seller-price-reports');
  if (!box) {
    box = document.createElement('section');
    box.id = 'seller-price-reports'; box.className = 'card';
    $('attention-box').insertAdjacentElement('afterend', box);
  }
  try {
    const reports = (await Data.getStoreReports(S.selectedSellerStoreId)).filter(r => (r.status || 'open') === 'open');
    box.hidden = false;
    box.innerHTML = `<div class="sec-title">${icon('flag')} ${esc(t.reportsTitle)} <span class="num" dir="ltr">(${reports.length})</span></div>` +
      (reports.length ? reports.map(r => `<div class="admin-row">
        <span class="info"><span class="nm">${esc(r.productName || '')}</span>
        <span class="mt" style="display:block">${esc(t.reportFromBuyer)} · ${fmt(r.price)}${r.correctPrice ? ` · ${esc(t.buyerSuggests(fmt(r.correctPrice)))}` : ''} · ${timeSince(r.ts, curLang)}</span></span>
        <span class="admin-acts">
          ${r.correctPrice ? `<button class="btn-admin-sm on" data-report-accept="${esc(r.id)}">${esc(t.acceptCorrection)}</button>` : ''}
          <button class="btn-admin-sm" data-report-dismiss="${esc(r.id)}">${esc(t.dismissReport)}</button>
        </span></div>`).join('') : `<div class="sheet-sub">${esc(t.noReports)}</div>`);
  } catch { box.hidden = true; }
}
/* Store QR (round 12): lazy-load the vendored MIT qrcode-generator;
   the code links to the #store/<id> deep link. */
let qrLibPromise = null;
function loadQrLib() {
  if (window.qrcode) return Promise.resolve();
  if (!qrLibPromise) qrLibPromise = new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'vendor/qrcode.js'; s.onload = res; s.onerror = rej;
    document.head.appendChild(s);
  });
  return qrLibPromise;
}
async function openStoreQR(storeId) {
  const s = S.stores[storeId]; if (!s) return;
  $('qr-store-name').textContent = s.name;
  $('qr-box').innerHTML = `<div class="spinner"></div>`;
  openSheet('store-qr-sheet');
  try {
    await loadQrLib();
    const url = `${location.origin}${location.pathname}#store/${storeId}`;
    const qr = window.qrcode(0, 'M');
    qr.addData(url); qr.make();
    $('qr-box').innerHTML = qr.createSvgTag({ cellSize: 6, margin: 8, scalable: true });
  } catch { $('qr-box').innerHTML = emptyState('qr', t.loadErr); }
}
function printStoreQR() {
  // Reuse the catalog print path: only #print-catalog shows on paper.
  $('print-catalog').innerHTML = `<div class="qr-print">${$('qr-print-card').innerHTML}</div>`;
  window.print();
}
function renderInventory() {
  let prods = Object.entries(sellerProducts).map(([id, p]) => ({ id, ...p }));
  const store = S.stores[S.selectedSellerStoreId];
  const cur = storeCurrency(store);
  if (unpricedOnly) prods = prods.filter(isUnpriced);
  if (staleOnly) {
    const cutoff = Date.now() - 7 * 86400000;
    prods = prods.filter(p => (p.updated_at || p.created_at || 0) < cutoff);
  }
  $('inv-sub').textContent = t.prodCount(prods.length);
  $('bulk-bar').hidden = !bulkMode;
  if (!prods.length) { $('inv-list').innerHTML = emptyState('package', t.noProds, t.noProdsSub); return; }
  if (hasFeature(store, 'analytics-basic')) {
    Data.getViews(S.selectedSellerStoreId).then(views => {
      $$('#inv-list [data-views]').forEach(el => {
        const n = views[el.dataset.views] || 0;
        el.innerHTML = n ? `${icon('eye')} ${esc(t.views(n))}` : '';
      });
    }).catch(() => {});
  }
  /* Two-row card (round 10, defects 11/12): the name owns a full-width
     row so it can never paint under the price input or widen the page;
     controls live on their own wrapping row below. All classes and
     data-* hooks (data-quick / data-edit-prod / data-del-prod /
     data-bulk-check / data-views) are unchanged for the delegated
     handlers. The amount+currency pair sits in a <bdi> so «2.400 د.ج»
     stays one bidi-isolated, unbreakable unit. */
  const sugByPid = {};
  for (const sg of suggestionsCache) (sugByPid[sg.pid] = sugByPid[sg.pid] || []).push(sg);
  $('inv-list').innerHTML = prods.map(p => {
    const img = prodThumb(p);
    return `<div class="inv-item">
      <div class="inv-top">
        ${bulkMode ? `<input type="checkbox" class="inv-check" data-bulk-check="${esc(p.id)}" ${bulkSelected.has(p.id) ? 'checked' : ''}>` : ''}
        <span class="inv-thumb">${img ? `<img src="${esc(img)}" alt="">` : icon(CAT_ICON[p.category] || 'tag')}</span>
        <span class="inv-name">${esc(p.name)}</span>
      </div>
      <div class="inv-meta">
        <span class="avail-tag ${esc(p.in_stock ? 'avail-yes' : 'avail-no')}">${p.in_stock ? t.inStock : t.outStock}</span>
        <input type="number" class="quick-price" data-quick="${esc(p.id)}" value="${esc(isPriced(p) ? effPrice(p) : '')}" ${p.hide_price ? 'disabled' : ''} placeholder="${esc(t.noPrice)}" aria-label="${esc(t.colPrice)}">
        <span class="inv-price"><bdi class="inv-amt">${p.hide_price ? t.callPrice : isUnpriced(p) ? t.noPrice : fmtCur(effPrice(p), cur)}</bdi>${hasOffer(p) ? `<span class="prod-old"><bdi>${fmtCur(p.price, cur)}</bdi></span>` : ''}</span>
        <span class="inv-views" data-views="${esc(p.id)}"></span>
        <span class="inv-acts">
          <button class="btn-icon-sm ${esc(p.pinned ? 'on' : '')}" data-pin-prod="${esc(p.id)}" aria-label="${esc(p.pinned ? t.unpinProduct : t.pinProduct)}" title="${esc(p.pinned ? t.unpinProduct : t.pinProduct)}">${icon('pin')}</button>
          <button class="btn-icon-sm" data-edit-prod="${esc(p.id)}" aria-label="${esc(t.editProduct)}" title="${esc(t.editProduct)}">${icon('pencil')}</button>
          <button class="btn-icon-sm del" data-del-prod="${esc(p.id)}" aria-label="${esc(t.deleteProduct)}" title="${esc(t.deleteProduct)}">${icon('trash')}</button>
        </span>
      </div>
      ${(sugByPid[p.id] || []).map(sg => `<div class="sug-row"><span class="sug-chip">${icon('tag')} ${esc(t.suggestedPrice(fmtCur(sg.price, cur)))}</span><button class="btn-soft sm" data-sug-adopt="${esc(sg.id)}">${esc(t.adoptSuggestion)}</button><button class="btn-soft sm" data-sug-dismiss="${esc(sg.id)}">${esc(t.dismissSuggestion)}</button></div>`).join('')}
    </div>`;
  }).join('');
  updateBulkCount();
}
function updateBulkCount() {
  $('bulk-count').textContent = bulkSelected.size ? `${bulkSelected.size}` : '';
}
async function renderSellerRatings() {
  const box = $('seller-ratings');
  try {
    const ratings = await Data.getRatings(S.selectedSellerStoreId);
    const entries = Object.entries(ratings).sort((a, b) => b[1].ts - a[1].ts);
    if (!entries.length) { box.hidden = true; return; }
    box.hidden = false;
    $('seller-ratings-list').innerHTML = entries.slice(0, 8).map(([uid, r]) => `
      <div class="rating-item" style="margin-bottom:9px">
        <div>${starsHTML(r.stars, 12)}</div>
        ${r.comment ? `<div class="cm">${esc(r.comment)}</div>` : ''}
        <div class="tm">${timeSince(r.ts, curLang)}</div>
        ${r.seller_reply ? `<div class="seller-reply"><b>${t.replyLbl}:</b> ${esc(r.seller_reply)}</div>`
          : `<div style="display:flex;gap:7px;margin-top:8px">
               <input class="f-input" style="margin:0;height:38px" data-reply-input="${esc(uid)}" placeholder="${esc(t.replyPlaceholder)}">
               <button class="btn-soft" data-reply="${esc(uid)}">${t.replyBtn}</button>
             </div>`}
      </div>`).join('');
  } catch { box.hidden = true; }
}

/* ═══════════ STORE FORM ═══════════ */
function setStatusMode(mode) {
  statusMode = mode;
  $$('#status-seg .seg-btn').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
  $('manual-open-row').style.display = mode === 'manual' ? 'flex' : 'none';
  $('auto-time-row').hidden = mode !== 'auto';
}
/* ── taxonomy helpers: subcategory selects + category-aware spec fields ── */
function fillSubcat(selectId, cat, current = '') {
  const sel = $(selectId); if (!sel) return;
  const subs = SUBCATS[cat] || [];
  sel.innerHTML = `<option value="">${esc(t.subcatNone)}</option>` + subs.map(sc =>
    `<option value="${esc(sc)}" ${sc === current ? 'selected' : ''}>${esc(subcatLabel(sc))}</option>`).join('');
  sel.disabled = !subs.length;
}
function renderSpecs(cat, specs = {}) {
  const host = $('p-specs'); if (!host) return;
  const fields = CAT_FIELDS[cat] || [];
  host.innerHTML = fields.length ? `<div class="f-section">${esc(t.specsLbl)}</div>` + fields.map(f => `
    <label class="f-label">${esc(specLabel(f))}</label>
    <input class="f-input" data-spec="${esc(f)}" type="text" value="${esc(specs[f] || '')}">`).join('') : '';
}
function readSpecs() {
  const specs = {};
  $$('#p-specs [data-spec]').forEach(el => { const v = el.value.trim(); if (v) specs[el.dataset.spec] = v; });
  return specs;
}
function syncStoreCatUI(cat, subcat = '', custom = '') {
  fillSubcat('s-subcat', cat, subcat);
  const c = $('s-cat-custom');
  c.hidden = cat !== 'other';
  c.placeholder = t.catCustomPh;
  c.value = custom || '';
}

let pendingBranchOf = null;
export function openStoreForm(editId = null, presetName = '', branchOf = null) {
  editingStoreId = editId;
  pendingBranchOf = branchOf;
  // Currency choices (round 19).
  $('s-currency').innerHTML = Object.keys(CURRENCIES).map(c => `<option value="${esc(c)}">${c}</option>`).join('');
  // Founder accent palette (round 19).
  const accentRow = $('s-accent-row');
  const editingStore = editId ? S.stores[editId] : null;
  const canAccent = tierOf(editingStore) === 'founder' || tierOf(S.stores[branchOf]) === 'founder';
  accentRow.hidden = !canAccent;
  accentRow.innerHTML = ACCENT_PALETTE.map(c => `<button type="button" class="accent-dot ${esc(editingStore?.accent === c ? 'on' : '')}" data-accent="${esc(c)}" style="background:${esc(c)}" aria-label="${esc(c)}"></button>`).join('');
  accentRow.querySelectorAll('[data-accent]').forEach(b => b.addEventListener('click', () => {
    accentRow.querySelectorAll('[data-accent]').forEach(x => x.classList.toggle('on', x === b));
    accentRow.dataset.value = b.dataset.accent;
  }));
  accentRow.dataset.value = editingStore?.accent || '';
  storeCity = null; $('s-city-chosen').textContent = '';
  mountCityPicker($('s-city-picker'), {
    gps: S.loc?.lat ? { lat: S.loc.lat, lng: S.loc.lng } : null,
    onPick: c => {
      storeCity = c;
      const { main, sub } = cityLabel(c);
      $('s-city-chosen').textContent = t.cityChosen(main + (sub ? ` · ${sub}` : ''));
      if (c.lat != null && c.lng != null) {
        modalLat = c.lat; modalLng = c.lng;
        initModalMap(modalLat, modalLng, (lat, lng) => { modalLat = lat; modalLng = lng; });
      }
    }
  });
  $('store-form-title').textContent = editId ? t.editStoreTitle : t.addStoreTitle;
  $('s-cat').innerHTML = CATEGORY_IDS.filter(c => c !== 'all').map(c => `<option value="${esc(c)}">${esc(catLabel(c))}</option>`).join('');
  pendingCoverData = null; $('s-cover-file').value = '';
  const cp = $('cover-preview');
  if (editId) {
    const s = S.stores[editId] || {};
    $('s-name').value = s.name || ''; $('s-addr').value = s.location?.address_name || '';
    $('s-phone').value = s.phone || ''; $('s-wa').value = s.whatsapp || '';
    $('s-cat').value = s.category || 'general';
    $('s-currency').value = storeCurrency(s);
    syncStoreCatUI($('s-cat').value, s.subcategory || '', s.category_custom || '');
    setStatusMode(s.status_mode || 'manual');
    switches.open.set(!!s.is_open);
    $('s-open-time').value = s.opening_time || '08:00';
    $('s-close-time').value = s.closing_time || '22:00';
    switches.delivery.set(!!s.has_delivery); switches.cod.set(!!s.cod);
    modalLat = s.location?.lat || S.loc.lat; modalLng = s.location?.lng || S.loc.lng;
    const cover = storeThumb(s);
    if (cover) { cp.src = cover; cp.hidden = false; $('cover-hint').textContent = t.currentCover; }
    else { cp.hidden = true; cp.src = ''; $('cover-hint').textContent = t.tapCover; }
  } else {
    ['s-name', 's-addr', 's-phone', 's-wa'].forEach(id => $(id).value = '');
    if (presetName) $('s-name').value = presetName;
    $('s-cat').value = 'general';
    syncStoreCatUI('general');
    setStatusMode('auto'); // audit idea §3.5: hours-based status by default
    switches.open.set(true);
    $('s-open-time').value = '08:00'; $('s-close-time').value = '22:00';
    switches.delivery.set(false); switches.cod.set(false);
    modalLat = S.loc.lat; modalLng = S.loc.lng;
    cp.hidden = true; cp.src = ''; $('cover-hint').textContent = t.tapCover;
  }
  openSheet('store-form-sheet');
  initModalMap(modalLat, modalLng, (lat, lng) => { modalLat = lat; modalLng = lng; });
}
async function saveStore() {
  const name = $('s-name').value.trim();
  if (!name) { toast(t.errStore); return; }
  if (editingStoreId && S.stores[editingStoreId]?.owner !== S.user?.uid) { toast(t.noPermEdit); return; }
  const btn = $('btn-save-store');
  setBusy(btn, true, t.saving);
  let coverUrl = editingStoreId ? S.stores[editingStoreId]?.cover_image_url || null : null;
  if (pendingCoverData) coverUrl = pendingCoverData;
  const photoCarry = editingStoreId && !pendingCoverData
    ? { photoThumb: S.stores[editingStoreId]?.photoThumb ?? null, photoRef: S.stores[editingStoreId]?.photoRef ?? null } : {};
  const data = {
    name, category: $('s-cat').value,
    currency: $('s-currency').value || BASE_CURRENCY,
    accent: $('s-accent-row').dataset.value || (editingStoreId ? S.stores[editingStoreId]?.accent || null : null),
    branchOf: editingStoreId ? (S.stores[editingStoreId]?.branchOf || null) : pendingBranchOf,
    subcategory: $('s-subcat').value || null,
    category_custom: $('s-cat').value === 'other' ? ($('s-cat-custom').value.trim() || null) : null,
    status_mode: statusMode,
    is_open: statusMode === 'manual' ? switches.open.get() : statusMode === '24h' ? true
      : storeIsOpen({ status_mode: 'auto', opening_time: $('s-open-time').value, closing_time: $('s-close-time').value }),
    opening_time: $('s-open-time').value, closing_time: $('s-close-time').value,
    phone: $('s-phone').value.trim(), whatsapp: $('s-wa').value.trim(),
    has_delivery: switches.delivery.get(), cod: switches.cod.get(),
    cover_image_url: coverUrl, ...photoCarry,
    location: { address_name: $('s-addr').value.trim(), lat: modalLat, lng: modalLng,
      city: storeCity ? (curLang === 'ar' && storeCity.ar ? storeCity.ar : storeCity.name) : (editingStoreId ? S.stores[editingStoreId]?.location?.city || null : null),
      country: storeCity?.cc || (editingStoreId ? S.stores[editingStoreId]?.location?.country || 'DZ' : 'DZ'),
      wilaya: storeCity?.wilaya || (editingStoreId ? S.stores[editingStoreId]?.location?.wilaya || null : null) },
    owner: S.user.uid, updated_at: Date.now(),
    product_names: editingStoreId ? (S.stores[editingStoreId]?.product_names || []) : []
  };
  if (!editingStoreId) data.created_at = Date.now();
  else data.created_at = S.stores[editingStoreId]?.created_at || Date.now();
  try {
    const sid = await Data.saveStore(data, editingStoreId);
    S.stores[sid] = { ...(S.stores[sid] || {}), ...data }; // instant local merge; store:saved refetches canonical
    emit('store:saved', { sid });
    closeSheet('store-form-sheet');
    toast(editingStoreId ? t.storeUpdated : t.storeAdded);
    pendingCoverData = null;
    if (!editingStoreId) setTimeout(() => selectSellerStore(sid), 350);
  } catch (e) { toast(saveErrText(e)); }
  finally { setBusy(btn, false); }
}
async function deleteStore(id) {
  const s = S.stores[id];
  if (s?.owner !== S.user?.uid && !isAdmin()) { toast(t.noPermEdit); return false; }
  if (!confirm(t.delStoreConfirm(s?.name || ''))) return false;
  try {
    // Round 26: satellite cleanup failures no longer masquerade as
    // a failed deletion — the store is gone, store:deleted always
    // fires (caches evict), and partial cleanup is reported as such.
    const res = await Data.deleteStore(id, s?.owner);
    emit('store:deleted', id);
    if (res?.failures?.length) toast(t.storeDeletedPartial(res.failures.length), 5000);
    else toast(t.storeDeleted);
    if (S.selectedSellerStoreId === id) { S.selectedSellerStoreId = null; $('inv-section').hidden = true; $('attention-box').hidden = true; $('seller-ratings').hidden = true; }
    return true;
  } catch (e) { toast(saveErrText(e)); return false; }
}

/* ═══════════ PRODUCT FORM ═══════════ */
/* ── external image URL: load-test before accepting (round 10) ── */
function setImgUrlStatus(status) {
  const el = $('p-img-url-err'); if (!el) return;
  if (status === 'checking') {
    el.hidden = false; el.style.color = 'var(--muted)';
    el.textContent = T('imgUrlChecking', 'جارٍ التحقق من الصورة…', 'Checking the image…');
  } else if (status === 'invalid') {
    el.hidden = false; el.style.color = 'var(--red)';
    el.textContent = T('imgUrlInvalid', 'هذا الرابط لا يقود إلى صورة مباشرة — ارفع الصورة من جهازك', 'This link does not lead to a direct image — upload the image from your device');
  } else { el.hidden = true; el.textContent = ''; }
}
function restoreBasePreview() {
  const pv = $('img-preview');
  if (basePreview) { pv.onerror = null; pv.src = basePreview.src; pv.hidden = false; $('img-hint').textContent = basePreview.hint; }
  else { pv.onerror = null; pv.hidden = true; pv.src = ''; $('img-hint').textContent = t.uploadHint; }
}
/** Validate the external URL field value: only a URL that actually loads
 *  as an image becomes the product image (real natural dimensions, no
 *  invented KB size). On failure the previous preview is restored and
 *  the URL is marked invalid so save falls back to the uploaded /
 *  previous image. Returns the resulting imgUrlState. */
async function applyExternalImageUrl(rawUrl) {
  const url = String(rawUrl || '').trim();
  const token = ++imgUrlToken;
  if (!url) { imgUrlState = { url: '', status: 'empty' }; setImgUrlStatus('empty'); restoreBasePreview(); return imgUrlState; }
  imgUrlState = { url, status: 'checking' }; setImgUrlStatus('checking');
  const res = await validateImageUrl(url);
  if (token !== imgUrlToken) return imgUrlState; // superseded by newer input
  if (res.ok) {
    imgUrlState = { url, status: 'ok', width: res.width, height: res.height };
    pendingImgData = null; $('p-img-file').value = '';
    const pv = $('img-preview');
    pv.onerror = () => { // loaded in the test but fails in preview: treat as invalid
      if (imgUrlState.url !== url || imgUrlState.status !== 'ok') return;
      imgUrlState = { url, status: 'invalid' }; setImgUrlStatus('invalid'); restoreBasePreview();
    };
    pv.src = url; pv.hidden = false;
    $('img-hint').textContent = `${res.width}×${res.height}`;
    setImgUrlStatus('ok');
  } else {
    imgUrlState = { url, status: 'invalid', reason: res.reason };
    setImgUrlStatus('invalid');
    restoreBasePreview(); // clears any fake dimension hint, keeps previous image
  }
  return imgUrlState;
}
function resetProductForm() {
  pendingImgData = null;
  imgUrlToken++; imgUrlState = { url: '', status: 'empty' }; basePreview = null; setImgUrlStatus('empty');
  $('p-cat').innerHTML = CATEGORY_IDS.filter(c => c !== 'all').map(c => `<option value="${esc(c)}">${esc(catLabel(c))}</option>`).join('');
  ['p-name', 'p-price', 'p-offer', 'p-desc', 'p-img-url'].forEach(id => $(id).value = '');
  delete $('p-name').dataset.barcode;
  $('p-cat').value = S.stores[S.selectedSellerStoreId]?.category || 'general';
  fillSubcat('p-subcat', $('p-cat').value);
  renderSpecs($('p-cat').value);
  switches.avail.set(true); switches.hide.set(false);
  $('p-price').disabled = false; $('p-price').style.opacity = '1';
  $('p-img-file').value = '';
  $('img-preview').hidden = true; $('img-preview').src = '';
  $('img-hint').textContent = t.uploadHint;
}
export function openProductForm() {
  if (!S.selectedSellerStoreId) { toast(t.selectStore); return; }
  editingProductId = null;
  $('product-form-title').textContent = t.addProdTitle;
  resetProductForm();
  openSheet('product-form-sheet');
}
async function editProduct(storeId, prodId) {
  if (S.stores[storeId]?.owner !== S.user?.uid) { toast(t.noPermEdit); return; }
  S.selectedSellerStoreId = storeId; editingProductId = prodId;
  $('product-form-title').textContent = t.editProdTitle;
  resetProductForm();
  const p = (await ensureProducts(storeId))[prodId] || {};
  $('p-name').value = p.name || ''; $('p-price').value = p.price || '';
  $('p-offer').value = p.offer_price || ''; $('p-desc').value = p.description || '';
  $('p-img-url').value = p.image_url && !String(p.image_url).startsWith('data:') ? p.image_url : '';
  if (p.barcode) $('p-name').dataset.barcode = p.barcode;
  const img = prodThumb(p);
  if (img) {
    basePreview = { src: img, hint: t.uploadHint };
    restoreBasePreview();
    // Existing external URL: load-test it so state/dimensions are real.
    if (!String(p.image_url).startsWith('data:')) applyExternalImageUrl(p.image_url);
  }
  $('p-cat').value = p.category || 'general';
  fillSubcat('p-subcat', $('p-cat').value, p.subcategory || '');
  renderSpecs($('p-cat').value, p.specs || {});
  switches.avail.set(!!p.in_stock); switches.hide.set(!!p.hide_price);
  $('p-price').disabled = !!p.hide_price; $('p-price').style.opacity = p.hide_price ? '.4' : '1';
  openSheet('product-form-sheet');
}
async function saveProduct() {
  const name = $('p-name').value.trim();
  const hidePrice = switches.hide.get();
  const price = parseFloat($('p-price').value);
  if (!name) { toast(t.errProd); return; }
  // Price-optional policy (round 19): saving never blocks on price.
  const priced = !hidePrice && !isNaN(price) && price > 0;
  const btn = $('btn-save-prod');
  setBusy(btn, true, t.saving);
  // External URL is accepted only after a successful load test. A
  // still-checking URL is awaited; an invalid one is dropped (previous
  // uploaded/existing image wins) and the seller is told why.
  const urlField = $('p-img-url').value.trim();
  try {
  if (urlField && (imgUrlState.status === 'checking' || imgUrlState.url !== urlField)) await Promise.race([applyExternalImageUrl(urlField), new Promise(r => setTimeout(r, 6000))]);
  let imageUrl = null;
  if (urlField && imgUrlState.status === 'ok' && imgUrlState.url === urlField) imageUrl = urlField;
  else if (urlField) {
    toast(T('imgUrlInvalid', 'هذا الرابط لا يقود إلى صورة مباشرة — ارفع الصورة من جهازك', 'This link does not lead to a direct image — upload the image from your device'));
    imageUrl = basePreview?.src || null;
  }
  if (editingProductId && !imageUrl) {
    const prev = sellerProducts[editingProductId];
    if (prev?.image_url && String(prev.image_url).startsWith('data:')) imageUrl = prev.image_url;
    // Split-photo products: carry the stored trio through the edit.
    if (prev?.image_ref) { imageUrl = null; }
  }
  if (pendingImgData) imageUrl = pendingImgData;
  const offer = parseFloat($('p-offer').value);
  const prev = editingProductId ? sellerProducts[editingProductId] : null;
  const data = {
    name, price: hidePrice ? 0 : (priced ? price : null),
    offer_price: (priced && !isNaN(offer) && offer > 0 && offer < price) ? offer : null,
    image_url: imageUrl, description: $('p-desc').value.trim() || null,
    category: $('p-cat').value, subcategory: $('p-subcat').value || null, specs: readSpecs(),
    in_stock: switches.avail.get(), hide_price: hidePrice,
    barcode: $('p-name').dataset.barcode || null, updated_at: Date.now(),
    pinned: prev?.pinned || false
  };
  if (prev?.image_ref && !pendingImgData && !urlField) { data.image_thumb = prev.image_thumb ?? null; data.image_ref = prev.image_ref; }
  data.created_at = prev?.created_at || Date.now();
    const res = await Data.saveProduct(S.selectedSellerStoreId, data, editingProductId, prev ? effPrice(prev) : null);
    sellerProducts = res.all;
    closeSheet('product-form-sheet');
    // A barcode save teaches LanGo's index: the next scan finds it locally.
    toast(data.barcode && !editingProductId ? t.bcSavedNext : editingProductId ? t.prodUpdated : t.prodAdded);
    if (data.offer_price) {
      if (res.offerFeatured) toast(t.offerFeaturedNote, 3500);
      else if (res.nextOfferAt) toast(t.offerNextAt(new Date(res.nextOfferAt).toLocaleDateString(curLang === 'ar' ? 'ar-DZ' : 'en-GB')), 4500);
    }
    renderInventory(); renderAttention(); renderSuggestions();
    pendingImgData = null;
    emit('products:changed');
  } catch (e) { toast(saveErrText(e)); }
  finally { setBusy(btn, false); }
}
async function deleteProduct(storeId, prodId) {
  if (S.stores[storeId]?.owner !== S.user?.uid) { toast(t.noPermEdit); return; }
  if (!confirm(t.delProdConfirm)) return;
  try {
    sellerProducts = await Data.deleteProduct(storeId, prodId);
    toast(t.deleted);
    renderInventory(); renderAttention();
    emit('products:changed');
  } catch (e) { toast(saveErrText(e)); }
}
async function quickPrice(prodId, input) {
  const p = sellerProducts[prodId]; if (!p) return;
  const raw = input.value.trim();
  const v = parseFloat(raw);
  // Empty field = remove the price (product becomes unpriced).
  const data = raw === ''
    ? { ...p, price: null, offer_price: null, hide_price: false, updated_at: Date.now() }
    : { ...p, price: v, offer_price: (p.offer_price && p.offer_price < v) ? p.offer_price : null, hide_price: false, updated_at: Date.now() };
  if (raw !== '' && (isNaN(v) || v <= 0)) { input.value = isPriced(p) ? effPrice(p) : ''; return; }
  try {
    const { all } = await Data.saveProduct(S.selectedSellerStoreId, data, prodId, effPrice(p));
    sellerProducts = all; renderInventory(); renderAttention();
    toast(t.prodUpdated, 3000);
    emit('products:changed');
  } catch (e) { toast(saveErrText(e)); }
}
async function applyBulk(pctMode) {
  if (!bulkSelected.size) { toast(t.bulkSelect); return; }
  const pct = parseFloat($('bulk-pct').value);
  if (pctMode && (isNaN(pct) || pct === 0)) { toast(t.bulkSelect); return; }
  for (const pid of bulkSelected) {
    const p = sellerProducts[pid]; if (!p) continue;
    const data = { ...p, updated_at: Date.now() };
    if (pctMode) {
      if (!p.hide_price && p.price > 0) {
        data.price = Math.max(1, Math.round(p.price * (1 + pct / 100)));
        if (data.offer_price && data.offer_price >= data.price) data.offer_price = null;
      }
    } else data.in_stock = !p.in_stock;
    const { all } = await Data.saveProduct(S.selectedSellerStoreId, data, pid, effPrice(p));
    sellerProducts = all;
  }
  bulkSelected.clear();
  renderInventory(); renderAttention();
  toast(t.bulkApplied);
  emit('products:changed');
}
function exportCSV() {
  const rows = [['name', 'price', 'offer_price', 'category', 'in_stock', 'barcode', 'updated_at']];
  for (const p of Object.values(sellerProducts))
    rows.push([p.name, p.price, p.offer_price ?? '', p.category, p.in_stock ? 1 : 0, p.barcode ?? '', new Date(p.updated_at || 0).toISOString()]);
  // CSV formula-injection guard: cells starting with = + - @ (or tab/CR)
  // are prefixed with an apostrophe so Excel/Sheets never execute them.
  const csvCell = c => { const s = String(c); return `"${(/^[=+\-@\t\r]/.test(s) ? "'" + s : s).replace(/"/g, '""')}"`; };
  const csv = '﻿' + rows.map(r => r.map(csvCell).join(',')).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = `lango-${(S.stores[S.selectedSellerStoreId]?.name || 'store').replace(/\s+/g, '-')}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
  toast(t.exported);
}

/* ═══════════ BARCODE (ZXing engine + multi-source lookup) ═══════════ */
let scanner = null, torchOn = false;
const SRC_LABEL = () => ({ local: t.bcSourceLocal, openfoodfacts: t.bcSourceOff, openproductsfacts: t.bcSourceOpf, openbeautyfacts: t.bcSourceObf, openpetfoodfacts: t.bcSourceOpff, upcitemdb: t.bcSourceUpc, productguru: t.bcSourcePg, openlibrary: t.bcSourceOl, musicbrainz: t.bcSourceMb, wikidata: t.bcSourceWd, googlebooks: t.bcSourceGb });
function renderRecentScans() {
  const el = $('bc-recent'); if (!el) return;
  const rec = loadRecentScans();
  el.innerHTML = rec.length ? `<div class="rc-title">${t.bcRecent}</div>` + rec.slice(0, 4).map(r =>
    `<button data-recent="${esc(r.code)}"><span class="rc-name">${esc(r.name || r.code)}</span>${r.name ? `<span class="rc-code">${esc(r.code)}</span>` : ''}</button>`).join('') : '';
}
async function openScanner() {
  if (!S.selectedSellerStoreId) { toast(t.selectStore); return; }
  scanBusy = false; scanHandledCode = '';
  $('barcode-modal').hidden = false;
  $('manual-barcode').value = '';
  $('bc-result').hidden = true;
  $('barcode-status').textContent = t.bcScanning;
  renderRecentScans();
  scanner = createScanner({
    videoEl: $('barcode-video'),
    onResult: code => { handleScannedCode(code); },
    onState: (st, detail) => {
      if (st === 'scanning') {
        $('barcode-status').textContent = t.bcScanning;
        $('btn-bc-torch').hidden = !detail?.torch;
      } else if (st === 'error') toast(t.camUnavailable);
    }
  });
}
async function closeScanner() {
  try { scanner?.stop(); } catch { /* ignore */ }
  scanner = null; torchOn = false;
  $('barcode-modal').hidden = true;
}
/* Single-shot result state (round 17): one decode → one lookup → a
   result card with explicit actions. The camera holds the code (see
   barcode.js); «مسح آخر» resumes. A busy/handled guard makes double
   handling impossible even if an event slips through. */
let scanBusy = false, scanHandledCode = '';
function resumeScanning() {
  scanHandledCode = '';
  $('bc-result').hidden = true;
  $('barcode-status').textContent = t.bcScanning;
  scanner?.resume();
}
/* Round 20: customer scan-cheapest reuses this modal; when an
   external handler is registered, scanned/manual/photo codes route
   to it instead of the seller add-product flow. */
let externalScanHandler = null;
export function setExternalScanHandler(fn) { externalScanHandler = fn || null; }
async function handleScannedCode(code, { force = false } = {}) {
  if (externalScanHandler) { await externalScanHandler(code); return; }
  if (scanBusy) return;
  if (!force && code === scanHandledCode) return;
  scanBusy = true;
  scanHandledCode = code;
  $('barcode-status').textContent = t.bcFound(code);
  const res = $('bc-result');
  res.hidden = false;
  res.innerHTML = `<span class="spinner" style="width:16px;height:16px;border-width:2.5px;margin:0;vertical-align:-3px"></span> ${esc(t.bcSearching)}`;
  let out;
  try { out = await lookupBarcodeMulti(code, c => Data.barcodeLookup(c), (c, info) => Data.cacheBarcodeIndex(c, info)); }
  catch { out = { found: false, code }; }
  pushRecentScan({ code, name: out?.name || '' });
  renderRecentScans();
  scanBusy = false;
  if (out?.found) {
    const img = safeImg(out.image_url);
    res.innerHTML = `
      <div class="bc-found-row">
        ${img ? `<img class="bc-found-img" src="${esc(img)}" alt="">` : `<span class="bc-found-ico">${icon('package')}</span>`}
        <span class="bc-found-txt"><b>${esc(out.name || code)}</b>
        <span class="src">${esc(SRC_LABEL()[out.source] || '')} · <span class="num" dir="ltr">${esc(code)}</span></span></span>
      </div>
      ${img ? '' : `<div class="bc-hint-line">${esc(t.bcNoImageHint)}</div>`}
      <div class="bc-actions">
        <button class="btn-primary small" id="bc-use">${icon('plus')} ${esc(t.bcUseProduct)}</button>
        <button class="btn-soft small" id="bc-again">${icon('scan-barcode')} ${esc(t.bcScanAnother)}</button>
      </div>`;
    $('bc-use').addEventListener('click', () => { closeScanner(); openProductFormWithBarcode(code, out); });
    $('bc-again').addEventListener('click', resumeScanning);
  } else {
    res.innerHTML = `
      <div class="bc-notfound">${icon('alert-triangle')} ${esc(t.bcNotFound(code))}</div>
      <div class="bc-code-big num" dir="ltr">${esc(code)}</div>
      <div class="bc-hint-line">${esc(t.bcNotFoundHint)}</div>
      <div class="bc-actions">
        <button class="btn-primary small" id="bc-add-manual">${icon('plus')} ${esc(t.bcAddManual)}</button>
        <button class="btn-soft small" id="bc-again">${icon('scan-barcode')} ${esc(t.bcScanAnother)}</button>
      </div>`;
    $('bc-add-manual').addEventListener('click', () => { closeScanner(); openProductFormWithBarcode(code, null); });
    $('bc-again').addEventListener('click', resumeScanning);
  }
}
function openProductFormWithBarcode(code, info) {
  openProductForm();
  setTimeout(() => {
    const name = info?.name || '';
    const display = name && info?.brand && !name.includes(info.brand) ? `${name} — ${info.brand}` : name;
    $('p-name').value = display;
    $('p-name').dataset.barcode = code;
    if (info?.categoryGuess) { $('p-cat').value = info.categoryGuess; fillSubcat('p-subcat', info.categoryGuess); renderSpecs(info.categoryGuess); }
    if (info?.image_url) { $('p-img-url').value = info.image_url; applyExternalImageUrl(info.image_url); }
    else {
      // No database photo: invite the merchant's own — on save it
      // becomes the barcode_index reference image for everyone.
      const hint = $('p-img-url-err');
      if (hint) { hint.hidden = false; hint.style.color = 'var(--muted)'; hint.textContent = t.bcNoImageHint; }
    }
    setTimeout(() => $(display ? 'p-price' : 'p-name').focus(), 350);
  }, 300);
}

/* ═══════════ POS IMPORT ═══════════ */
let importState = null; // {headers, rows, mapping, preview, mode}
async function ensureXlsxParser() {
  if (window.readXlsxFile) return;
  await new Promise((res, rej) => {
    const sc = document.createElement('script');
    sc.src = 'vendor/read-excel-file.min.js';
    sc.onload = res; sc.onerror = rej;
    document.head.appendChild(sc);
  }).catch(() => {});
}
function existingByBarcode() {
  const m = new Map();
  for (const [pid, p] of Object.entries(sellerProducts)) if (p.barcode) m.set(String(p.barcode), pid);
  return m;
}
function openImport() {
  if (!S.selectedSellerStoreId) { toast(t.selectStore); return; }
  importState = null;
  $('import-step2').hidden = true;
  $('import-file-name').textContent = '';
  openSheet('import-sheet');
}
async function onImportFile(file) {
  if (!file) return;
  $('import-file-name').textContent = file.name;
  try {
    await ensureXlsxParser();
    const { headers, rows } = await parsePosFile(file);
    const mapping = detectMapping(headers);
    importState = { headers, rows, mapping, mode: 'update' };
    renderImportMapping();
    $('import-step2').hidden = false;
    refreshImportPreview();
  } catch { toast(t.importErrFile); }
}
const MAP_FIELDS = ['barcode', 'name', 'price', 'offerPrice', 'category', 'quantity'];
function renderImportMapping() {
  const { headers, mapping } = importState;
  const lbl = { barcode: t.colBarcode, name: t.colName, price: t.colPrice, offerPrice: t.colOffer, category: t.colCategory, quantity: t.colQty };
  $('import-mapping').innerHTML = MAP_FIELDS.map(f => `
    <div class="map-row"><label>${lbl[f]}</label>
      <select data-map="${esc(f)}">
        <option value="-1">${t.colNone}</option>
        ${headers.map((h, i) => `<option value="${esc(i)}" ${mapping[f] === i ? 'selected' : ''}>${esc(h)}</option>`).join('')}
      </select>
    </div>`).join('');
  $$('#import-mapping [data-map]').forEach(sel => sel.addEventListener('change', () => {
    const v = +sel.value;
    importState.mapping[sel.dataset.map] = v >= 0 ? v : null;
    refreshImportPreview();
  }));
}
function refreshImportPreview() {
  const { rows, mapping, mode } = importState;
  const preview = buildPreview(rows, mapping, existingByBarcode());
  importState.preview = preview;
  const plan = planImport(preview, mode);
  importState.plan = plan;
  $('import-stats').textContent = t.importStats(preview.stats.ok + preview.stats.warn, preview.stats.warn, preview.stats.error, preview.stats.duplicates);
  const rowsHtml = preview.items.slice(0, 60).map(it => `
    <tr class="row-${esc(it.status)}">
      <td>${esc(it.name || '—')}${it.issues.length ? `<span class="issue">${esc(it.issues.map(x => t.issues?.[x] || x).join(' · '))}</span>` : ''}</td>
      <td class="num-cell">${it.barcode ? esc(it.barcode) : '—'}</td>
      <td class="num-cell">${it.price != null ? esc(fmt(it.price)) : '—'}</td>
      <td>${esc(catLabel(it.category))}</td>
      <td>${it.existingId ? icon('refresh-cw') : icon('plus')}</td>
    </tr>`).join('');
  $('import-table').innerHTML = `<tr><th>${t.colName}</th><th>${t.colBarcode}</th><th>${t.colPrice}</th><th>${t.colCategory}</th><th></th></tr>` + rowsHtml;
  const n = plan.creates.length + plan.updates.length;
  const btn = $('btn-import-do');
  btn.textContent = t.importDo(n);
  // Tier import limits (round 19): free 50 rows, VIP 500, founder unlimited.
  const store = S.stores[S.selectedSellerStoreId];
  const tier = tierActive(store) ? tierOf(store) : null;
  const limit = tier === 'founder' ? Infinity : tier === 'vip' ? 500 : 50;
  const overLimit = preview.stats.total > limit;
  btn.disabled = n === 0 || mapping.name == null || mapping.price == null || overLimit;
  if (mapping.name == null || mapping.price == null) $('import-stats').textContent = t.importNeedMap;
  else if (overLimit) $('import-stats').textContent = t.importLimit(limit);
}
async function doImport() {
  const plan = importState?.plan; if (!plan) return;
  const btn = $('btn-import-do');
  setBusy(btn, true, t.saving);
  let created = 0, updated = 0;
  try {
    for (const it of plan.creates) {
      const data = { ...toProductData(it), created_at: Date.now(), updated_at: Date.now() };
      const { all } = await Data.saveProduct(S.selectedSellerStoreId, data, null, null);
      sellerProducts = all; created++;
    }
    for (const it of plan.updates) {
      const prev = sellerProducts[it.existingId] || {};
      const data = { ...prev, ...toProductData(it), created_at: prev.created_at || Date.now(), updated_at: Date.now() };
      const { all } = await Data.saveProduct(S.selectedSellerStoreId, data, it.existingId, effPrice(prev));
      sellerProducts = all; updated++;
    }
    closeSheet('import-sheet');
    toast(t.importDone(created, updated, plan.skipped.length));
    renderInventory(); renderAttention();
    emit('products:changed');
    maybeWizardDone();
  } catch (e) { toast(saveErrText(e)); }
  finally { setBusy(btn, false); }
}
function downloadImportSample() {
  const csv = '\uFEFFCode-barres;Nom;Prix;Catégorie;Quantité\n6194002800011;حليب كانديا 1ل;130;Produits alimentaires;24\n3017620422003;Nutella 400g;1150;Produits alimentaires;12\n';
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = 'lango-import-sample.csv';
  a.click();
  URL.revokeObjectURL(a.href);
}

/* ═══════════ RAPID SCAN (laser keyboard-wedge) ═══════════ */
let rapidCount = 0, rapidBusy = false;
let lastRapid = { code: '', at: 0 }; // identical code+Enter within 2s = one entry (round 17)
function beep(ok = true) {
  try {
    const ctx = beep._ctx || (beep._ctx = new (window.AudioContext || window.webkitAudioContext)());
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = ok ? 880 : 220; o.type = 'sine';
    g.gain.value = 0.08; o.connect(g); g.connect(ctx.destination);
    o.start(); o.stop(ctx.currentTime + (ok ? 0.09 : 0.18));
  } catch { /* no audio */ }
  navigator.vibrate?.(ok ? 30 : [40, 40, 40]);
}
function openRapid() {
  if (!S.selectedSellerStoreId) { toast(t.selectStore); return; }
  rapidCount = 0;
  lastRapid = { code: '', at: 0 };
  $('rapid-input').value = '';
  $('rapid-input').placeholder = t.rapidPlaceholder;
  $('rapid-log').innerHTML = '';
  $('rapid-pending').innerHTML = '';
  $('rapid-count').textContent = t.rapidCount(0);
  openSheet('rapid-sheet');
  setTimeout(() => $('rapid-input').focus(), 350);
}
function rapidLog(html) {
  const el = document.createElement('div');
  el.className = 'rapid-item'; el.innerHTML = html;
  $('rapid-log').prepend(el);
  rapidCount++;
  $('rapid-count').textContent = t.rapidCount(rapidCount);
}
async function onRapidCode(code) {
  if (!code) return;
  const now = Date.now();
  if (code === lastRapid.code && now - lastRapid.at < 2000) {
    // Laser re-read of the same code: one entry only, with a subtle
    // «تمت إضافته» note (no double count, no second lookup).
    lastRapid.at = now;
    const note = $('rapid-count');
    if (note) { note.textContent = `${t.rapidDup} · ${t.rapidCount(rapidCount)}`; setTimeout(() => { note.textContent = t.rapidCount(rapidCount); }, 1600); }
    beep(true);
    return;
  }
  if (rapidBusy) return;
  lastRapid = { code, at: now };
  rapidBusy = true;
  try {
    const existingId = existingByBarcode().get(code);
    if (existingId) {
      const p = sellerProducts[existingId];
      rapidLog(`<span>${icon('refresh-cw')}</span><span class="grow">${esc(p.name)}</span><span>${esc(fmt(effPrice(p)))}</span>`);
      beep(true);
      return;
    }
    let info = null;
    try { info = await lookupBarcodeMulti(code, c => Data.barcodeLookup(c), (c, info) => Data.cacheBarcodeIndex(c, info)); } catch { /* offline */ }
    pushRecentScan({ code, name: info?.name || '' });
    const name = info?.found ? (info.brand && info.name && !info.name.includes(info.brand) ? `${info.name} — ${info.brand}` : info.name) : '';
    $('rapid-pending').innerHTML = `
      <div class="rapid-pending-card">
        <b>${esc(t.rapidUnknown(code))}</b>
        <div class="row">
          <input id="rapid-name" placeholder="${esc(t.colName)}" value="${esc(name)}">
          <input id="rapid-price" type="number" min="0" placeholder="${esc(t.colPrice)}">
          <button class="btn-primary small" id="rapid-save">${t.rapidSave}</button>
        </div>
      </div>`;
    beep(false);
    $('rapid-save').addEventListener('click', async () => {
      const nm = $('rapid-name').value.trim();
      const pr = parseFloat($('rapid-price').value);
      if (!nm || isNaN(pr) || pr < 0) return;
      const data = { name: nm, price: pr, offer_price: null, image_url: info?.image_url || null, description: null,
        category: info?.categoryGuess || 'general', in_stock: true, hide_price: pr === 0, barcode: code,
        created_at: Date.now(), updated_at: Date.now() };
      const { all } = await Data.saveProduct(S.selectedSellerStoreId, data, null, null);
      sellerProducts = all;
      $('rapid-pending').innerHTML = '';
      rapidLog(`<span>${icon('check-circle')}</span><span class="grow">${esc(nm)}</span><span>${esc(fmt(pr))}</span>`);
      beep(true);
      renderInventory(); renderAttention();
      emit('products:changed');
      $('rapid-input').focus();
    });
    $('rapid-price').focus();
  } finally { rapidBusy = false; }
}

/* ═══════════ AI SHELF EXTRACTION ═══════════ */
let aiRows = [], aiOriginals = [];
async function aiQuotaState() {
  if (DEMO || !S.user) return { quota: Infinity, used: 0, left: Infinity, bonus: 0 };
  // Round 26: tier derives from MY existing stores only — counting
  // every loaded store let a deleted store's founder tier (or a
  // stranger's) inflate the quota and banner.
  const mine = Object.fromEntries(Object.entries(S.stores).filter(([, s]) => s.owner === S.user.uid));
  const quota = aiQuotaFor(mine);
  const month = quotaMonth();
  const [used, bonus] = await Promise.all([
    Data.getAiUsage(S.user.uid, month).catch(() => 0),
    Data.getAiBonus(S.user.uid, month).catch(() => 0) // referral +10s (round 20)
  ]);
  return { quota, used, bonus, left: Math.max(0, quota + bonus - used) };
}
async function openAi() {
  if (!S.selectedSellerStoreId) { toast(t.selectStore); return; }
  aiRows = []; aiOriginals = [];
  $('ai-step2').hidden = true; $('ai-working').hidden = true; $('ai-preview').hidden = true;
  openSheet('ai-sheet');
  const el = $('ai-quota-line');
  if (el) {
    const { left } = await aiQuotaState();
    el.textContent = left === Infinity ? '' : t.aiQuotaLeft(left);
  }
}
let aiLastFile = null;
/* Staged AI progress (round 10): 'preparing' while the photo is
   processed/shrunk, 'reading' while the model works. Text swaps on the
   existing #ai-working label — no animation dependency. */
function setAiStage(stage) {
  const lbl = $('ai-working')?.querySelector('.sheet-sub'); if (!lbl) return;
  lbl.textContent = stage === 'preparing'
    ? T('aiStageUploading', 'جارٍ رفع الصورة…', 'Uploading photo…')
    : t.aiWorking; // 'reading' and 'retrying' share the reading label
}
/* Quota countdown (round 12): all models hit 429 — show the wait and
   auto-retry; closing the sheet cancels the wait. */
function setAiQuotaWait(sec) {
  const lbl = $('ai-working')?.querySelector('.sheet-sub'); if (!lbl) return;
  lbl.textContent = typeof t.aiQuotaWait === 'function' ? t.aiQuotaWait(sec) : t.aiErrQuota;
}
async function onAiFile(file) {
  if (!file) return;
  aiLastFile = file;
  $('ai-error').hidden = true;
  const pv = $('ai-preview');
  $('ai-working').hidden = false; $('ai-step2').hidden = true;
  try {
    // Monthly AI quota (round 19): counted when an attempt reaches a
    // model. Demo mode is unlimited (mock extraction).
    const { left } = await aiQuotaState();
    if (left <= 0) {
      $('ai-working').hidden = true;
      toast(t.aiQuotaOut(quotaResetLabel(curLang)), 6000);
      return;
    }
    setAiStage('preparing');
    // Preview shows the exact processed image the AI will see (≤1280px).
    const inline = await fileToInlineData(file);
    if (!DEMO && S.user) Data.bumpAiUsage(S.user.uid, quotaMonth()).catch(() => {});
    pv.src = `data:${inline.mimeType};base64,${inline.data}`; pv.hidden = false;
    const out = await extractFromImage(file, { demo: DEMO, firebaseApp: Data.firebaseApp, appCheckSiteKey: AI_APPCHECK_SITE_KEY, lang: curLang, inlineData: inline, onStage: setAiStage, onQuotaWait: setAiQuotaWait, isCancelled: () => !$('ai-sheet')?.classList.contains('open') });
    const rows = Array.isArray(out) ? out : (out?.rows || []);
    aiOriginals = rows.map(r => ({ ...r }));
    aiRows = rows.map(r => ({ ...r }));
    if (!aiRows.length) { toast(t.aiNoRows); return; }
    renderAiTable();
    $('ai-step2').hidden = false;
  } catch (e) {
    console.error('[LanGo AI]', e?.code || 'AI_UNKNOWN', e);
    const byCode = {
      AI_NOT_CONFIGURED: t.aiErrNotConfigured, AI_APPCHECK: t.aiErrAppCheck,
      AI_PERMISSION: t.aiErrPermission, AI_REGION: t.aiErrRegion,
      AI_QUOTA: t.aiErrQuota, AI_MODEL: t.aiErrModel, AI_NETWORK: t.aiErrNetwork,
      AI_PARSE: t.aiErrParse, AI_UNAVAILABLE: t.aiErrGeneric
    };
    $('ai-error-msg').textContent = byCode[e?.code] || e?.userMessage || t.aiErrGeneric;
    const det = $('ai-error-detail');
    if (det) {
      // The detail line must ALWAYS render on failure: stage + SDK code +
      // HTTP status + message, so live failures are diagnosable on sight.
      const detailText = e?.detail || `${e?.stage ? `stage=${e.stage} ` : ''}[${e?.code || 'AI_UNKNOWN'}] ${e?.message || String(e || '')}`.trim();
      det.textContent = `${t.aiErrDetails}: ${detailText}`;
      det.hidden = false;
    }
    $('ai-error').hidden = false;
  } finally { $('ai-working').hidden = true; }
}
function renderAiTable() {
  $('ai-table').innerHTML = `<tr><th>${t.colName}</th><th>${t.colPrice}</th><th>${t.colCategory}</th><th>${t.colBarcode}</th><th></th></tr>` +
    aiRows.map((r, i) => `
    <tr>
      <td><input data-ai="name" data-i="${esc(i)}" value="${esc(r.name || '')}"></td>
      <td class="num-cell"><input data-ai="price" data-i="${esc(i)}" type="number" min="0" value="${esc(r.price ?? '')}">${r.priceVisible === false ? `<span class="ai-chip">${esc(t.aiPriceNotVisible)}</span>` : ''}</td>
      <td><select data-ai="category" data-i="${esc(i)}">${CATEGORY_IDS.map(c => `<option value="${esc(c)}" ${r.category === c ? 'selected' : ''}>${esc(catLabel(c))}</option>`).join('')}</select></td>
      <td class="num-cell"><input data-ai="barcode" data-i="${esc(i)}" value="${esc(r.barcode || '')}"></td>
      <td class="del-cell"><button class="btn-icon-sm del" data-ai-del="${esc(i)}" aria-label="${esc(t.delRow)}" title="${esc(t.delRow)}">${icon('trash')}</button></td>
    </tr>`).join('');
  $$('#ai-table [data-ai]').forEach(el => el.addEventListener('input', () => {
    const i = +el.dataset.i;
    aiRows[i][el.dataset.ai] = el.dataset.ai === 'price' ? parseFloat(el.value) : el.value;
    // Merchant typed a real price: the «سعر غير ظاهر» chip no longer applies.
    if (el.dataset.ai === 'price' && parseFloat(el.value) > 0) el.closest('td')?.querySelector('.ai-chip')?.remove();
    paintAiSave();
  }));
  $$('#ai-table [data-ai-del]').forEach(b => b.addEventListener('click', () => {
    aiRows.splice(+b.dataset.aiDel, 1); aiOriginals.splice(+b.dataset.aiDel, 1);
    renderAiTable();
  }));
  paintAiSave();
}
function paintAiSave() {
  const n = aiRows.filter(r => String(r.name || '').trim() && r.price > 0).length;
  const btn = $('btn-ai-save');
  btn.textContent = t.aiSaveAll(n);
  btn.disabled = n === 0;
}
async function saveAiRows() {
  const btn = $('btn-ai-save');
  setBusy(btn, true, t.saving);
  let saved = 0;
  try {
    for (let i = 0; i < aiRows.length; i++) {
      const r = aiRows[i];
      const name = String(r.name || '').trim();
      const price = parseFloat(r.price);
      if (!name || isNaN(price) || price <= 0) continue;
      const barcode = String(r.barcode || '').replace(/\D/g, '') || null;
      const existingId = barcode ? existingByBarcode().get(barcode) : null;
      const prev = existingId ? sellerProducts[existingId] : null;
      const data = { ...(prev || {}), name, price, offer_price: prev?.offer_price && prev.offer_price < price ? prev.offer_price : null,
        image_url: prev?.image_url || null, description: prev?.description || null,
        category: CATEGORY_IDS.includes(r.category) ? r.category : 'general',
        in_stock: true, hide_price: false, barcode, created_at: prev?.created_at || Date.now(), updated_at: Date.now() };
      const { all } = await Data.saveProduct(S.selectedSellerStoreId, data, existingId, prev ? effPrice(prev) : null);
      sellerProducts = all; saved++;
      const rec = buildCorrectionRecord(aiOriginals[i] || {}, r, S.selectedSellerStoreId);
      if (rec.changed.length) Data.saveAiCorrection(rec).catch(() => {});
    }
    closeSheet('ai-sheet');
    toast(t.aiSaved(saved));
    renderInventory(); renderAttention();
    emit('products:changed');
    maybeWizardDone();
  } catch (e) { toast(saveErrText(e)); }
  finally { setBusy(btn, false); }
}

/* ═══════════ FIRST-LOGIN WIZARD ═══════════ */
const wizardSeenKey = () => `lango_wizard_seen_${S.user?.uid || ''}`;
function maybeOpenWizard() {
  if (!S.user || !S.selectedSellerStoreId) return;
  if (localStorage.getItem(wizardSeenKey())) return;
  if (Object.keys(sellerProducts).length > 0) { localStorage.setItem(wizardSeenKey(), '1'); return; }
  openWizard(true);
}
function openWizard(first = false) {
  if (!S.selectedSellerStoreId) { toast(t.selectStore); return; }
  $('wiz-head').textContent = first ? t.wizWelcome : t.wizTitle;
  $('wiz-sub').textContent = t.wizSub;
  openSheet('wizard-sheet');
}
function maybeWizardDone() {
  localStorage.setItem(wizardSeenKey(), '1');
}

/* ═══════════ ADMIN (real dashboard per spec: stats, suspend/ban, VIP, delete) ═══════════
   Round 17: the admin list loads stores in bounded key-pages (100 per
   query) instead of relying on a whole-tree client copy; product count
   comes from paginated product_index counting. */
let adminCursor = null, adminStores = {};
/* Owner UIDs are 28 chars — in the narrow admin meta line they wrapped
   per-character (Lotfi live defect, round 20). Show a truncated LTR
   form; the full UID stays in the title tooltip. */
const shortUid = uid => !uid ? '—' : (uid.length > 10 ? uid.slice(0, 8) + '…' : uid);
/* Rank review (round 19 security): flags duplicate ranks, ranks
   above the counter, and ranks without a matching claim — the
   squatting/forgery tripwire for Founder seats. */
async function renderRankReview(storesSorted) {
  const box = $('admin-ranks'); if (!box) return;
  const claims = await Data.getRankClaims().catch(() => ({}));
  const counter = await Data.getStoreCounter().catch(() => 0);
  const byRank = new Map();
  for (const [id, s] of storesSorted) if (s.tierRank) {
    if (!byRank.has(s.tierRank)) byRank.set(s.tierRank, []);
    byRank.get(s.tierRank).push(id);
  }
  const rows = storesSorted.filter(([, s]) => s.tierRank).sort((a, b) => a[1].tierRank - b[1].tierRank).map(([id, s]) => {
    const flags = [];
    if (byRank.get(s.tierRank).length > 1) flags.push(t.rankDup);
    const claim = claims[s.tierRank];
    // Admin-granted ranks (e.g. manual VIP) sit above the counter with
    // a valid claim — only flag over-counter ranks lacking one.
    if (s.tierRank > counter && (!claim || claim.sid !== id)) flags.push(t.rankOverCounter);
    if (!claim || claim.sid !== id) flags.push(t.rankNoClaim);
    return `<div class="admin-row">
      <span class="info"><span class="nm"><span class="num" dir="ltr">#${esc(s.tierRank)}</span> ${esc(s.name)} ${vipBadgesHTML(s)}</span>
      <span class="mt" style="display:block"><span class="admin-uid" title="${esc(s.owner || '')}">${esc(shortUid(s.owner))}</span> · ${s.created_at ? new Date(s.created_at).toLocaleDateString(curLang === 'ar' ? 'ar-DZ' : 'en-GB') : ''}${flags.length ? ` · <b class="rank-flag">${esc(flags.join(' · '))}</b>` : ''}</span></span>
    </div>`;
  });
  box.innerHTML = rows.length ? rows.join('') : emptyState('crown', t.noStores);
}
async function openAdmin() {
  if (!isAdmin()) return;
  openSheet('admin-sheet');
  const list = $('admin-list');
  list.innerHTML = `<div class="spinner"></div>`;
  $('admin-stats').innerHTML = `<div class="spinner"></div>`;
  adminStores = {};
  adminCursor = null;
  // Round 27: sections load in parallel and each is bounded — one
  // stalled read can no longer pin the whole Admin sheet on a spinner.
  loadAdminPage().catch(() => {
    list.innerHTML = `<div class="sheet-sub">${esc(t.loadError ?? 'تعذّر التحميل')}</div><button class="btn-soft full" id="admin-retry">${esc(t.retry ?? 'إعادة المحاولة')}</button>`;
    $('admin-retry')?.addEventListener('click', openAdmin);
  });
  Data.getContactEmail().then(email => { const i = $('admin-contact-email'); if (i && email) i.value = email; }).catch(() => {});
  renderAdminReports().catch(() => {});
  emit('admin:opened'); // round 20: referrals + launch reset sections
}
/* r34: admin actions update local state and re-render from cache.
   r33 re-ran openAdmin() after every click — refetching stores,
   stats, reports, requests, ranks and referrals — with no busy
   state and unhandled rejections, so a slow action looked dead. */
async function adminAction(btn, fn) {
  if (!btn || btn.disabled) return;
  const orig = btn.innerHTML;
  btn.disabled = true; btn.innerHTML = '<span class="spinner" style="width:14px;height:14px;border-width:2px;margin:0"></span>';
  try { await fn(); }
  catch (e) { toast(saveErrText(e)); }
  finally { if (btn.isConnected) { btn.disabled = false; btn.innerHTML = orig; } }
}
function refreshAdminLocal() { renderAdminList(); renderAdminStats().catch(() => {}); }
async function loadAdminPage() {
  const more = $('admin-more'); if (more) { more.disabled = true; }
  const page = await Data.getStoresPage(adminCursor, 100).catch(() => ({ stores: {}, done: true }));
  Object.assign(adminStores, page.stores);
  Object.assign(S.stores, page.stores); // admin actions read S.stores
  adminCursor = page.done ? null : page.lastKey;
  renderAdminList();
  renderAdminStats().catch(() => {});
  renderRankReview(Object.entries(adminStores)).catch(e => console.error('[LanGo ranks]', e));
}
function renderAdminList() {
  const sorted = Object.entries(adminStores).sort((a, b) => (b[1].created_at || 0) - (a[1].created_at || 0));
  $('admin-count').textContent = `${sorted.length}${adminCursor ? '+' : ''}`;
  const list = $('admin-list');
  list.innerHTML = (sorted.length ? sorted.map(([id, s]) => {
    const tier = tierOf(s);
    return `
    <div class="admin-row">
      <span class="info">
        <span class="nm">${esc(s.name)} ${vipBadgesHTML(s)}${s.tierRank ? ` <span class="num" dir="ltr">#${s.tierRank}</span>` : ''}${s.testStore ? ` <span class="badge b-closed">${esc(t.testStoreLbl)}</span>` : ''}${s.paid ? ` <span class="badge b-open">${esc(t.paidLbl)}</span>` : ''}${s.suspended ? `<span class="badge b-closed">${t.suspendedLbl}</span>` : ''}</span>
        <span class="mt" style="display:block"><span class="admin-uid" title="${esc(s.owner || '')}">${esc(shortUid(s.owner))}</span> · ${esc(s.location?.address_name || '')} · ${s.created_at ? new Date(s.created_at).toLocaleDateString(curLang === 'ar' ? 'ar-DZ' : 'en-GB') : ''}</span>
      </span>
      <span class="admin-acts">
        <button class="btn-admin-sm ${esc(tier === 'founder' ? 'on' : '')}" data-admin-tier="${esc(id)}:founder">${esc(t.tierGrantFounder)}</button>
        <button class="btn-admin-sm ${esc(tier === 'vip' ? 'on' : '')}" data-admin-tier="${esc(id)}:vip">${esc(t.tierGrantVip)}</button>
        <button class="btn-admin-sm ${esc(!tier ? 'on' : '')}" data-admin-tier="${esc(id)}:none">${esc(t.tierGrantNone)}</button>
        <button class="btn-admin-sm ${esc(s.testStore ? 'on' : '')}" data-admin-test="${esc(id)}">${esc(t.testStoreLbl)}</button>
        <button class="btn-admin-sm ${esc(s.paid ? 'on' : '')}" data-admin-paid="${esc(id)}">${esc(t.markPaid)}</button>
        <button class="btn-admin-sm ${esc(s.suspended ? 'on' : 'danger')}" data-admin-suspend="${esc(id)}">${s.suspended ? t.unsuspend : t.suspend}</button>
        <button class="btn-admin-sm ${esc(s.verified_revoked ? 'on' : '')}" data-admin-verified="${esc(id)}">${s.verified_revoked ? t.restoreVerified : t.revokeVerified}</button>
        <button class="btn-del-sm" data-admin-del="${esc(id)}" aria-label="${esc(t.deleteStore)}" title="${esc(t.deleteStore)}">${icon('trash')}</button>
      </span>
    </div>`;
  }).join('') : emptyState('store', t.noStores))
    + (adminCursor ? `<button class="btn-soft full" id="admin-more">${t.loadMore ?? (curLang === 'ar' ? 'تحميل المزيد' : 'Load more')}</button>` : '');
  $('admin-more')?.addEventListener('click', loadAdminPage);
}
async function renderAdminStats() {
  const sorted = Object.values(adminStores);
  try {
    const [{ count: prodCount, capped }, allPosts, counter] = await Promise.all([Data.countProductIndex(), Data.getAllPosts(), Data.getStoreCounter().catch(() => 0)]);
    const ratingCount = Object.values(S.ratingsCache).reduce((a, r) => a + (r.count || 0), 0);
    const founderCount = sorted.filter(s => tierOf(s) === 'founder').length;
    const vipCount = sorted.filter(s => tierOf(s) === 'vip').length;
    const suspCount = sorted.filter(s => s.suspended).length;
    $('admin-stats').innerHTML = [
      [`${sorted.length}${adminCursor ? '+' : ''}`, t.statStores], [`${prodCount}${capped ? '+' : ''}`, t.statProducts], [ratingCount, t.statRatings],
      [allPosts.length, t.statPosts], [`${founderCount}/${FOUNDER_LIMIT}`, t.founderBadge], [`${vipCount}/${VIP_LIMIT}`, t.statVip],
      [counter, t.adminCounter], [suspCount, t.statSuspended]
    ].map(([n, l]) => `<div class="stat-box"><div class="n">${n}</div><div class="l">${l}</div></div>`).join('');
  } catch { $('admin-stats').innerHTML = ''; }
}
async function renderAdminReports() {
  const [reportsResult, requestsResult] = await Promise.allSettled([Data.getReports(), Data.getRequests()]);
  try {
    const reports = reportsResult.status === 'fulfilled' ? reportsResult.value : (() => { throw reportsResult.reason; })();
    // Priority support (round 19): founder stores first, then VIP.
    reports.sort((a, b) => tierRankOrder(S.stores[a.storeId] || adminStores[a.storeId]) - tierRankOrder(S.stores[b.storeId] || adminStores[b.storeId]) || (b.ts || 0) - (a.ts || 0));
    $('admin-reports').innerHTML = reports.length ? reports.map(r => `
      <div class="admin-row">
        <span class="info">
          <span class="nm">${esc(t.reportLine(r.productName, r.storeName))} ${vipBadgesHTML(S.stores[r.storeId] || adminStores[r.storeId] || {})}</span>
          <span class="mt" style="display:block">${fmt(r.price)} · ${timeSince(r.ts, curLang)}</span>
        </span>
        <button class="btn-del-sm" data-report-del="${esc(r.id)}" aria-label="${esc(t.deleteReport)}" title="${esc(t.deleteReport)}">${icon('x')}</button>
      </div>`).join('') : `<div class="sheet-sub">${t.noReports}</div>`;
  } catch { $('admin-reports').innerHTML = `<div class="sheet-sub">${t.noReports}</div>`; }
  try {
    const requests = requestsResult.status === 'fulfilled' ? requestsResult.value : (() => { throw requestsResult.reason; })();
    $('admin-requests').innerHTML = requests.length ? requests.map(r => `
      <div class="request-row">
        <span class="info"><b>${esc(r.product)}</b><br><span class="sheet-sub">${esc(r.city || '')}${r.note ? ' · ' + esc(r.note) : ''} · ${timeSince(r.ts, curLang)}</span></span>
        <button class="btn-del-sm" data-request-del="${esc(r.id)}" aria-label="${esc(t.deleteRequest)}" title="${esc(t.deleteRequest)}">${icon('x')}</button>
      </div>`).join('') : `<div class="sheet-sub">${t.noRequests}</div>`;
  } catch { $('admin-requests').innerHTML = `<div class="sheet-sub">${t.noRequests}</div>`; }
}

/* ═══════════ MERCHANT MENTIONS / REQUESTS / ANALYTICS / CATALOG ═══════════ */
async function renderMentions() {
  const box = $('seller-mentions');
  try {
    const posts = await Data.getAllPosts();
    const mine = posts.filter(p => p.storeId === S.selectedSellerStoreId);
    box.hidden = false;
    $('seller-mentions-list').innerHTML = mine.length ? mine.slice(0, 6).map(p => `
      <button class="mention-row" data-mention="${esc(p.gid)}:${esc(p.id)}">
        <span>${icon('message-circle')}</span>
        <span style="flex:1;min-width:0">
          <b style="font-size:12.5px">${esc(p.alias || t.guest)}</b>
          <span class="sheet-sub"> · ${timeSince(p.ts, curLang)}${p.stars ? ' · ' + icon('star-filled').repeat(p.stars) : ''}</span>
          <span style="display:block;font-size:12.5px;line-height:1.6">${esc((p.text || '').slice(0, 120))}</span>
        </span>
        <span class="menu-arrow">${icon('chevron-right')}</span>
      </button>`).join('') : `<div class="sheet-sub">${t.noMentions}</div>`;
  } catch { box.hidden = true; }
}
async function renderRequests() {
  const box = $('seller-requests');
  try {
    const requests = await Data.getRequests();
    box.hidden = false;
    $('seller-requests-list').innerHTML = requests.length ? requests.slice(0, 8).map(r => `
      <div class="request-row">
        <span>${icon('hand')}</span>
        <span class="info"><b style="font-size:13px">${esc(r.product)}</b><br>
        <span class="sheet-sub">${esc(r.city || '')}${r.note ? ' · ' + esc(r.note) : ''} · ${timeSince(r.ts, curLang)}</span></span>
      </div>`).join('') : `<div class="sheet-sub">${t.noRequests}</div>`;
  } catch { box.hidden = true; }
}
/* Owner-side maintenance (round 19): backfill own store's geohash/
   photos when missing; auto-renew the tier while active (free). */
async function ownerMaintenance(sid) {
  const s = S.stores[sid];
  if (!s || s.owner !== S.user?.uid) return;
  const needsBackfill = !s.geohash || (typeof s.cover_image_url === 'string' && s.cover_image_url.startsWith('data:'));
  if (needsBackfill) {
    await Data.backfillStore(sid, s).catch(() => {});
    const fresh = await Data.getStore(sid).catch(() => null);
    if (fresh) { S.stores[sid] = fresh; emit('stores:changed'); }
  }
  const tier = tierOf(S.stores[sid]);
  if (tier && tierState(S.stores[sid]) === 'active' && tierUntil(S.stores[sid]) - Date.now() < 30 * 86400000) {
    await Data.renewTier(sid).catch(() => {});
    const fresh = await Data.getStore(sid).catch(() => null);
    if (fresh) { S.stores[sid] = fresh; renderTierCard(); }
  }
}
/* Tier + pricing card (round 19): status, renewal date (shown from
   30 days before expiry), launch pricing, AI quota remaining. */
async function renderTierCard() {
  let box = $('seller-tier');
  if (!box) {
    box = document.createElement('section');
    box.id = 'seller-tier'; box.className = 'card';
    $('seller-analytics').insertAdjacentElement('beforebegin', box);
  }
  const s = S.stores[S.selectedSellerStoreId];
  if (!s) { box.hidden = true; return; }
  box.hidden = false;
  const tier = tierOf(s), state = tierState(s);
  const until = tierUntil(s);
  const untilLbl = until ? new Date(until).toLocaleDateString(curLang === 'ar' ? 'ar-DZ' : 'en-GB') : '';
  const renewalSoon = tier && until && until - Date.now() < 30 * 86400000;
  // Round 26: paint synchronously from the store record; the AI
  // quota line fills afterwards behind a bound. The old order
  // awaited two SDK reads before painting anything — on a stalled
  // transport the tier card sat empty (same hang class as the
  // account points pill).
  box.innerHTML = `<div class="sec-title">${icon('crown')} ${esc(t.adminTiers)} ${vipBadgesHTML(s)}</div>
    ${s.tierRank ? `<div class="sheet-sub"><b>${esc(t.storeNumber(s.tierRank))}</b>${s.tierRank <= 100 ? ` — ${esc(t.storeNumberEarly)}` : ''}</div>` : ''}
    ${tier ? `<div class="sheet-sub">${esc(tier === 'founder' ? t.tierFounderUntil(untilLbl) : t.tierVipUntil(untilLbl))}</div>
    ${state === 'frozen' ? `<div class="sheet-sub tier-frozen-note">${esc(t.tierFrozenNote)}</div>` : ''}
    ${renewalSoon ? `<div class="sheet-sub"><b>${esc(t.renewalDue(untilLbl))}</b> · ${esc(t.tierRenewalPrice(tier === 'founder' ? PRICING.founderRenewalYear : PRICING.vipYear))} · ${esc(t.paySoon)}</div>` : ''}`
    : `<div class="sheet-sub">${esc(t.tierNoneNote)}</div>`}
    <div id="tier-quota-line"></div>
    <div class="pricing-box">
      <div class="f-section">${esc(t.pricingTitle)}</div>
      <div class="sheet-sub">${esc(t.pricingFounder)}</div>
      <div class="sheet-sub">${esc(t.pricingVip)}</div>
      <div class="sheet-sub">${esc(t.pricingAi)} · ${esc(t.paySoon)}</div>
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:9px">
      <button class="btn-soft" id="btn-notify-followers">${icon('bell')} ${esc(t.notifyFollowers)}</button>
      ${tierActive(s) ? `<button class="btn-soft" id="btn-qr-poster">${icon('qr')} ${esc(t.qrPoster)}</button>` : ''}
    </div>`;
  $('btn-notify-followers')?.addEventListener('click', notifyFollowersFlow);
  $('btn-qr-poster')?.addEventListener('click', printQrPoster);
  if (!DEMO && S.user) {
    const quota = aiQuotaFor({ [S.selectedSellerStoreId]: s });
    const month = quotaMonth();
    const selId = S.selectedSellerStoreId;
    Promise.all([
      withTimeout(Data.getAiUsage(S.user.uid, month), 3000).catch(() => 0),
      withTimeout(Data.getAiBonus(S.user.uid, month), 3000).catch(() => 0)
    ]).then(([used, bonus]) => {
      if (S.selectedSellerStoreId !== selId) return; // selection moved on
      const slot = $('tier-quota-line');
      if (slot) slot.innerHTML = `<div class="sheet-sub">${icon('sparkles')} ${esc(t.aiQuotaLeft(Math.max(0, quota + bonus - used)))}${bonus ? ` · ${esc(t.referralBonusLbl(bonus))}` : ''}</div>`;
    }).catch(() => {});
  }
}
async function notifyFollowersFlow() {
  const s = S.stores[S.selectedSellerStoreId];
  if (!s) return;
  const tier = tierOf(s);
  if (!tier || !tierActive(s)) { toast(t.analyticsLocked, 4000); return; }
  const interval = OFFER_INTERVAL_MS[tier];
  const last = s.lastNotifyAt || 0;
  if (Date.now() - last < interval) {
    toast(t.notifyTooSoon(new Date(last + interval).toLocaleDateString(curLang === 'ar' ? 'ar-DZ' : 'en-GB')), 4500);
    return;
  }
  const text = prompt(t.notifyFollowers);
  if (!text?.trim()) return;
  try {
    const n = await Data.notifyFollowers(S.selectedSellerStoreId, text.trim());
    toast(t.notifySent(n));
  } catch (e) { toast(saveErrText(e)); }
}
/* QR poster (round 19, founders+VIP): printable A5 via the catalog
   print path. */
async function printQrPoster() {
  const s = S.stores[S.selectedSellerStoreId]; if (!s) return;
  try {
    await loadQrLib();
    const url = `${location.origin}${location.pathname}#store/${S.selectedSellerStoreId}`;
    const qr = window.qrcode(0, 'M');
    qr.addData(url); qr.make();
    $('print-catalog').innerHTML = `<div class="qr-poster">
      <div class="qr-poster-name">${esc(s.name)}</div>
      ${s.tierRank ? `<div class="qr-poster-num">${esc(t.storeNumber(s.tierRank))}</div>` : ''}
      ${tierOf(s) === 'founder' ? `<div class="qr-poster-badge">${esc(t.founderBadge)}</div>` : ''}
      <div class="qr-poster-code">${qr.createSvgTag({ cellSize: 8, margin: 8, scalable: true })}</div>
      <div class="qr-poster-tag">${esc(t.posterTagline)}</div>
      <div class="qr-poster-foot">LanGo — ${esc(t.slogan)}</div>
    </div>`;
    window.print();
  } catch { toast(t.loadErr); }
}
/* Monthly market report (round 19): founders full (averages +
   cheapest/median per shared product + 30-day trend), VIP averages
   only. Computed from loaded same-city stores + bounded
   price_history reads. */
async function renderMarketReport() {
  let box = $('seller-market');
  if (!box) {
    box = document.createElement('section');
    box.id = 'seller-market'; box.className = 'card';
    $('seller-analytics').insertAdjacentElement('afterend', box);
  }
  const s = S.stores[S.selectedSellerStoreId];
  if (!s || !hasFeature(s, 'analytics-basic')) { box.hidden = true; return; }
  box.hidden = false;
  const full = hasFeature(s, 'analytics-full');
  const city = s.location?.city || '';
  const peers = Object.entries(S.stores).filter(([id, o]) => id !== S.selectedSellerStoreId && !o.suspended && (o.location?.city || '') === city);
  const peerProds = [];
  for (const [sid] of peers.slice(0, 20)) {
    const prods = await ensureProducts(sid).catch(() => ({}));
    for (const p of Object.values(prods)) if (isPriced(p)) peerProds.push({ sid, p });
  }
  if (!peerProds.length) {
    box.innerHTML = `<div class="sec-title">${icon('chart')} ${esc(t.marketReport)}</div><div class="sheet-sub">${esc(t.marketNoData)}</div>`;
    return;
  }
  const catPrices = peerProds.filter(x => x.p.category === s.category).map(x => priceInBase(x.p, S.stores[x.sid]));
  const avg = catPrices.length ? Math.round(catPrices.reduce((a, b) => a + b, 0) / catPrices.length) : null;
  const sorted = [...catPrices].sort((a, b) => a - b);
  const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : null;
  const mineEntries = Object.entries(sellerProducts).filter(([, p]) => isPriced(p));
  const shared = mineEntries.map(([, p]) => {
    const others = peerProds.filter(x => sameProduct(p.name, x.p.name)).map(x => priceInBase(x.p, S.stores[x.sid]));
    if (!others.length) return null;
    const os = [...others].sort((a, b) => a - b);
    return { name: p.name, mine: priceInBase(p, s), cheapest: os[0], median: os[Math.floor(os.length / 2)] };
  }).filter(Boolean).slice(0, 8);
  let trendHTML = '';
  if (full && mineEntries.length) {
    const [pid0, p0] = mineEntries[0];
    const hist = await Data.getPriceHistory(S.selectedSellerStoreId, pid0).catch(() => []);
    const pts = hist.filter(h => h.ts >= Date.now() - 30 * 86400000);
    if (pts.length >= 2) {
      const pct = Math.round((pts[pts.length - 1].price - pts[0].price) / pts[0].price * 100);
      trendHTML = `<div class="sheet-sub">${esc(t.marketTrend30)}: ${esc(p0.name)} ${pct >= 0 ? '+' : ''}${pct}%</div>`;
    }
  }
  box.innerHTML = `<div class="sec-title">${icon('chart')} ${esc(t.marketReport)}</div>
    <div class="sheet-sub">${esc(t.marketReportSub)}</div>
    <div class="analytics-grid">
      <div class="stat-box"><div class="n">${avg != null ? fmt(avg) : '—'}</div><div class="l">${esc(t.marketAvg)}</div></div>
      <div class="stat-box"><div class="n">${median != null ? fmt(median) : '—'}</div><div class="l">${esc(t.marketMedian)}</div></div>
    </div>
    ${shared.map(r => `<div class="analytics-row"><span style="flex:0 0 110px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(r.name)}</span><span>${esc(t.marketMine)}: <b>${fmt(r.mine)}</b></span><span>${esc(t.marketCheapest)}: <b>${fmt(r.cheapest)}</b></span><span>${esc(t.marketMedian)}: <b>${fmt(r.median)}</b></span></div>`).join('')}
    ${trendHTML}`;
}
async function renderAnalytics() {
  const box = $('seller-analytics');
  const s = S.stores[S.selectedSellerStoreId];
  // Tier gating (round 19): founders full (views + calls/WhatsApp +
  // top products), VIP basic (views only), others locked.
  if (!hasFeature(s, 'analytics-basic')) {
    box.hidden = false;
    $('analytics-body').innerHTML = `<div class="sheet-sub">${icon('lock')} ${esc(t.analyticsLocked)}</div>`;
    return;
  }
  try {
    const views = await Data.getViews(S.selectedSellerStoreId);
    const rows = Object.entries(sellerProducts)
      .map(([pid, p]) => ({ name: p.name, n: views[pid] || 0, price: effPrice(p) }))
      .sort((a, b) => b.n - a.n);
    const total = rows.reduce((a, r) => a + r.n, 0);
    const max = Math.max(1, rows[0]?.n || 0);
    const full = hasFeature(s, 'analytics-full');
    let statsHTML = '';
    if (full) {
      const stats = await Data.getStoreStats(S.selectedSellerStoreId).catch(() => ({}));
      statsHTML = `<div class="stat-box"><div class="n">${stats.calls || 0}</div><div class="l">${esc(t.statCalls)}</div></div>
        <div class="stat-box"><div class="n">${stats.whatsapp || 0}</div><div class="l">${esc(t.statWhatsapp)}</div></div>`;
    }
    box.hidden = false;
    $('analytics-body').innerHTML = `
      <div class="analytics-grid">
        <div class="stat-box"><div class="n">${total}</div><div class="l">${t.totalViews}</div></div>
        ${full ? `<div class="stat-box"><div class="n" style="font-size:14px">${rows[0] ? esc(rows[0].name.slice(0, 18)) : '—'}</div><div class="l">${t.topProduct}</div></div>` : ''}
        ${statsHTML}
      </div>
      ${full ? rows.slice(0, 6).map(r => `<div class="analytics-row"><span style="flex:0 0 110px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(r.name)}</span><span class="bar"><i style="width:${esc(Math.round(r.n / max * 100))}%"></i></span><b>${r.n}</b></div>`).join('')
        : `<div class="sheet-sub">${esc(t.analyticsBasicNote)}</div>`}`;
  } catch { box.hidden = true; }
}
function printCatalog() {
  const s = S.stores[S.selectedSellerStoreId]; if (!s) return;
  const rows = Object.values(sellerProducts)
    .sort((a, b) => a.name.localeCompare(b.name, 'ar'))
    .map(p => `<tr><td>${esc(p.name)}</td><td>${esc(catLabel(p.category))}</td><td>${p.hide_price ? t.callPrice : fmt(effPrice(p))}${hasOffer(p) ? ` <s>${fmt(p.price)}</s>` : ''}</td><td>${p.in_stock ? t.inStock : t.outStock}</td></tr>`).join('');
  $('print-catalog').innerHTML = `
    <h1>${icon('store')} ${esc(s.name)} ${s.isVip ? `${icon('crown')} VIP` : ''}</h1>
    <div class="cat-sub">${t.catalogTitle} · ${esc(s.location?.address_name || '')} · ${esc(s.phone || '')} · ${new Date().toLocaleDateString(curLang === 'ar' ? 'ar-DZ' : 'en-GB')}</div>
    <table><thead><tr><th>${t.reqProductName.replace(' *', '')}</th><th>${t.groupCategory}</th><th>${t.totalCost}</th><th>${t.inStock}</th></tr></thead><tbody>${rows}</tbody></table>
    <div class="cat-foot">LanGo · ${t.aboutText}</div>`;
  window.print();
}

/* ═══════════ EVENTS ═══════════ */
export function initSellerEvents() {
  switches = {
    open: bindSwitch($('s-open'), true),
    delivery: bindSwitch($('s-delivery'), false),
    cod: bindSwitch($('s-cod'), false),
    avail: bindSwitch($('p-avail'), true),
    hide: bindSwitch($('p-hide'), false, v => { $('p-price').disabled = v; $('p-price').style.opacity = v ? '.4' : '1'; })
  };
  $('btn-seller-login').addEventListener('click', () => showScreen(S.user ? 'seller' : 'auth'));
  $('menu-seller').addEventListener('click', () => { closeSheet('account-sheet'); showScreen(S.user ? 'seller' : 'auth'); });
  $('btn-auth-back').addEventListener('click', () => showScreen('customer'));
  $('tab-login').addEventListener('click', () => setAuthMode('login'));
  $('tab-register').addEventListener('click', () => setAuthMode('register'));
  $('auth-form').addEventListener('submit', doAuth);
  $('btn-forgot').addEventListener('click', forgotPassword);
  // Password eye toggles (login + register confirm): each button toggles
  // its own field; label follows current visibility + UI language.
  [['btn-pass-eye', 'auth-pass'], ['btn-confirm-eye', 'auth-confirm']].forEach(([btnId, inputId]) => {
    $(btnId)?.addEventListener('click', e => {
      const p = $(inputId); if (!p) return;
      p.type = p.type === 'password' ? 'text' : 'password';
      const show = p.type === 'text';
      e.currentTarget.innerHTML = icon(show ? 'eye-off' : 'eye');
      e.currentTarget.setAttribute('aria-label', show ? t.hidePassword : t.showPassword);
      e.currentTarget.title = show ? t.hidePassword : t.showPassword;
      e.currentTarget.dataset.i18nAria = show ? 'hidePassword' : 'showPassword';
      e.currentTarget.dataset.i18nTitle = show ? 'hidePassword' : 'showPassword';
    });
  });
  $('auth-pass').addEventListener('input', e => {
    if (authMode !== 'register') return;
    const s = passStrength(e.target.value);
    const meter = $('pass-meter');
    meter.style.setProperty('--w', String(Math.min(1, s / 5)));
    meter.style.setProperty('--c', s <= 2 ? 'var(--red)' : s <= 3 ? 'var(--amber)' : 'var(--green)');
    $('pass-meter-lbl').textContent = e.target.value ? (s <= 2 ? t.passWeak : s <= 3 ? t.passMid : t.passStrong) : '';
  });
  $('btn-logout').addEventListener('click', async () => {
    try { await Data.signOut(); showScreen('customer'); } catch { toast(t.logoutErr); }
  });
  $('btn-add-store').addEventListener('click', () => openStoreForm(null));
  $('btn-save-store').addEventListener('click', saveStore);
  $('btn-add-prod').addEventListener('click', openProductForm);
  $('s-cat').addEventListener('change', e => syncStoreCatUI(e.target.value));
  $('p-cat').addEventListener('change', e => { fillSubcat('p-subcat', e.target.value); renderSpecs(e.target.value); });
  $('btn-save-prod').addEventListener('click', saveProduct);
  $('btn-scan').addEventListener('click', openScanner);
  $('btn-barcode-close').addEventListener('click', closeScanner);
  $('btn-manual-barcode').addEventListener('click', () => {
    const code = $('manual-barcode').value.trim();
    if (!code || code.length < 6) { toast(t.barcodeFull); return; }
    handleScannedCode(code, { force: true }); // explicit user action always re-runs
  });
  $('manual-barcode').addEventListener('keydown', e => { if (e.key === 'Enter') $('btn-manual-barcode').click(); });
  $('btn-bc-torch').addEventListener('click', async () => {
    if (!scanner) return; // customer scan wires its own torch (features20)
    const next = !torchOn;
    torchOn = next; $('btn-bc-torch').classList.toggle('torch-on', torchOn); // optimistic: instant
    scanner.setTorch(next).then(ok => { if (!ok && torchOn === next) { torchOn = !next; $('btn-bc-torch').classList.toggle('torch-on', torchOn); toast(t.bcTorchFail ?? 'تعذّر تشغيل الإضاءة على هذا الجهاز'); } }).catch(() => {});
  });
  $('bc-photo-input').addEventListener('change', async e => {
    const f = e.target.files?.[0]; if (!f) return;
    const out = await decodeImageFile(f).catch(() => null);
    if (out?.code) handleScannedCode(out.code, { force: true });
    else toast(t.bcNotFound(''));
    e.target.value = '';
  });
  $('bc-recent').addEventListener('click', e => {
    const b = e.target.closest('[data-recent]'); if (b) handleScannedCode(b.dataset.recent, { force: true });
  });
  /* import / rapid / AI / wizard */
  $('btn-import').addEventListener('click', openImport);
  $('import-file-input').addEventListener('change', e => { onImportFile(e.target.files?.[0]); e.target.value = ''; });
  $('btn-import-sample').addEventListener('click', downloadImportSample);
  $('btn-import-do').addEventListener('click', doImport);
  $('import-mode-seg').addEventListener('click', e => {
    const b = e.target.closest('[data-imode]'); if (!b || !importState) return;
    importState.mode = b.dataset.imode;
    $$('#import-mode-seg .seg-btn').forEach(x => x.classList.toggle('active', x === b));
    refreshImportPreview();
  });
  $('btn-rapid').addEventListener('click', openRapid);
  $('rapid-input').addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    const code = e.target.value.replace(/\D/g, '');
    e.target.value = '';
    if (code.length >= 6) onRapidCode(code);
  });
  $('rapid-sheet').addEventListener('click', e => {
    if (!e.target.closest('input,button,select')) $('rapid-input').focus();
  });
  $('btn-ai-photo').addEventListener('click', openAi);
  $('ai-file-input').addEventListener('change', e => { onAiFile(e.target.files?.[0]); e.target.value = ''; });
  $('btn-ai-retry').addEventListener('click', () => { if (aiLastFile) onAiFile(aiLastFile); });
  $('btn-ai-save').addEventListener('click', saveAiRows);
  $('wiz-import').addEventListener('click', () => { closeSheet('wizard-sheet'); openImport(); });
  $('wiz-rapid').addEventListener('click', () => { closeSheet('wizard-sheet'); openRapid(); });
  $('wiz-ai').addEventListener('click', () => { closeSheet('wizard-sheet'); openAi(); });
  $('wiz-manual').addEventListener('click', () => { closeSheet('wizard-sheet'); maybeWizardDone(); openProductForm(); });
  $('wiz-skip').addEventListener('click', () => { maybeWizardDone(); closeSheet('wizard-sheet'); });
  on('wizard:open', () => openWizard(false));
  $('btn-bulk').addEventListener('click', () => { bulkMode = !bulkMode; bulkSelected.clear(); renderInventory(); });
  $('bulk-all').addEventListener('change', e => {
    bulkSelected.clear();
    if (e.target.checked) Object.keys(sellerProducts).forEach(id => bulkSelected.add(id));
    renderInventory();
  });
  $('btn-bulk-apply').addEventListener('click', () => applyBulk(true));
  $('btn-bulk-stock').addEventListener('click', () => applyBulk(false));
  $('btn-export').addEventListener('click', exportCSV);
  $('btn-admin').addEventListener('click', openAdmin);
  // Round 26: the account sheet carries its own Admin entry (the
  // merchant-area button alone was undiscoverable — Lotfi live).
  on('admin:open', () => { if (isAdmin()) openAdmin(); });
  $('btn-catalog').addEventListener('click', printCatalog);
  $('qr-print')?.addEventListener('click', printStoreQR);
  $('btn-admin-contact-save')?.addEventListener('click', async e => {
    const email = $('admin-contact-email')?.value.trim() || '';
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { toast(t.loadError ?? 'تعذّر الحفظ'); return; }
    await adminAction(e.currentTarget, async () => { await Data.setContactEmail(email); toast(t.contactEmailSaved); });
  });
  $('btn-admin-backfill')?.addEventListener('click', async () => {
    const btn = $('btn-admin-backfill');
    const status = $('admin-backfill-status');
    // r34: button label AND status line both carry live phase counts
    // (r33 button stayed «جارٍ الإكمال… 0» for the whole run).
    const showProgress = (n, total, phase, detail) => {
      const text = t.backfillRunning(n, total, phase, detail);
      if (status) status.textContent = text;
      btn.innerHTML = `<span class="spinner" style="width:17px;height:17px;border-width:2.5px;margin:0"></span> ${esc(text)}`;
    };
    setBusy(btn, true, t.backfillRunning(0, 0, 'purge'));
    try {
      const totals = await Data.backfillAllStores(showProgress);
      await Data.migrateGroupMembers((n, total) => showProgress(n, total, 'groups'))
        .catch(e => toast(saveErrText(e), 5000));
      const changed = totals.geo + totals.photos + totals.currencies + totals.ranks + (totals.offers || 0);
      toast(changed ? t.backfillDone(totals.geo, totals.photos, totals.currencies, totals.ranks, totals.offers || 0) : t.backfillNone, 5000);
      if (totals.purged) toast(t.backfillPurged(totals.purged), 5000);
      if (totals.purgeError) toast(t.backfillPurgeFailed ? t.backfillPurgeFailed(totals.purgeError) : totals.purgeError, 7000);
      // Round 26: failures are named, never a bare count.
      if (totals.failed) toast(`${t.backfillFailed(totals.failed)}${totals.failedNames?.length ? `: ${(totals.failedDetails?.length ? totals.failedDetails : totals.failedNames).join('، ')}` : ''}`, 7000);
      if (status) status.textContent = t.backfillRunning(totals.stores, totals.stores, 'done');
      refreshAdminLocal(); renderAdminReports().catch(() => {});
    } catch (e) { toast(saveErrText(e)); }
    finally { setBusy(btn, false); }
  });
  $('s-cover-file').addEventListener('change', async e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    try {
      const out = await pickAndProcessImage(f, { aspect: '16:9', founder: tierOf(S.stores[editingStoreId]) === 'founder' });
      if (!out) return; // cancelled in the editor
      pendingCoverData = out.dataUrl;
      const img = $('cover-preview'); img.src = out.dataUrl; img.hidden = false;
      $('cover-hint').textContent = `${out.width}×${out.height} · ${Math.round(out.bytes / 1024)} KB`;
    } catch { toast(t.uploadFail); }
  });
  $('p-img-file').addEventListener('change', async e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    try {
      const out = await pickAndProcessImage(f, { aspect: '1:1', founder: tierOf(S.stores[S.selectedSellerStoreId]) === 'founder' });
      if (!out) return; // cancelled in the editor
      pendingImgData = out.dataUrl;
      // Uploaded image wins: clear any external-URL state (round 10).
      imgUrlToken++; imgUrlState = { url: '', status: 'empty' }; $('p-img-url').value = ''; setImgUrlStatus('empty');
      basePreview = { src: out.dataUrl, hint: `${out.width}×${out.height} · ${Math.round(out.bytes / 1024)} KB` };
      restoreBasePreview();
    } catch { toast(t.uploadFail); }
  });
  // Inline status/error line under the URL field (created here; the
  // sheet markup has no dedicated element for it).
  if (!$('p-img-url-err')) {
    const d = document.createElement('div');
    d.id = 'p-img-url-err'; d.hidden = true;
    d.style.cssText = 'font-size:12px;line-height:1.6;margin:-2px 0 8px';
    $('p-img-url').insertAdjacentElement('afterend', d);
  }
  let imgUrlDebounce = null;
  $('p-img-url').addEventListener('input', e => {
    clearTimeout(imgUrlDebounce);
    const url = e.target.value;
    imgUrlDebounce = setTimeout(() => applyExternalImageUrl(url), 400);
  });
  $('p-img-url').addEventListener('change', e => { // paste-then-leave: validate at once
    clearTimeout(imgUrlDebounce);
    applyExternalImageUrl(e.target.value);
  });
  $('status-seg').addEventListener('click', e => {
    const b = e.target.closest('[data-mode]'); if (b) setStatusMode(b.dataset.mode);
  });
  document.addEventListener('click', async e => {
    const retry = e.target.closest('[data-retry-store]');
    if (retry) selectSellerStore(retry.dataset.retryStore);
    const sel = e.target.closest('[data-seller-store]');
    if (sel && !e.target.closest('[data-edit-store]') && !e.target.closest('[data-del-store]') && !e.target.closest('[data-store-qr]') && !e.target.closest('[data-add-branch]')) selectSellerStore(sel.dataset.sellerStore);
    const sq = e.target.closest('[data-store-qr]'); if (sq) openStoreQR(sq.dataset.storeQr);
    const ns = e.target.closest('[data-nudge-stale]');
    if (ns) { staleOnly = true; unpricedOnly = false; renderInventory(); $('inv-section')?.scrollIntoView({ behavior: 'smooth' }); }
    const ra = e.target.closest('[data-report-accept]');
    if (ra) {
      const reports = await Data.getStoreReports(S.selectedSellerStoreId);
      const r = reports.find(x => x.id === ra.dataset.reportAccept);
      const p = sellerProducts[r?.productId];
      if (r && p && r.correctPrice) {
        await Data.saveProduct(S.selectedSellerStoreId, { ...p, price: r.correctPrice, offer_price: null, updated_at: Date.now() }, r.productId, effPrice(p));
        sellerProducts[r.productId] = { ...p, price: r.correctPrice, offer_price: null, updated_at: Date.now() };
        await Data.resolveReport(r.id, 'accepted');
        toast(t.correctionApplied);
        renderInventory(); renderAttention(); renderPriceReports();
      }
    }
    const rd2 = e.target.closest('[data-report-dismiss]');
    if (rd2) { await Data.resolveReport(rd2.dataset.reportDismiss, 'dismissed'); toast(t.reportDismissed); renderPriceReports(); }
    const avd = e.target.closest('[data-admin-verified]');
    if (avd) await adminAction(avd, async () => { const id = avd.dataset.adminVerified; const s = S.stores[id]; const next = !s?.verified_revoked; await Data.setStoreFlags(id, { verified_revoked: next }); if (s) s.verified_revoked = next; if (adminStores[id]) adminStores[id].verified_revoked = next; emit('store:flags', id); if (next) toast(t.verifiedRevoked); refreshAdminLocal(); });
    const es = e.target.closest('[data-edit-store]'); if (es) openStoreForm(es.dataset.editStore);
    const ds = e.target.closest('[data-del-store]'); if (ds) deleteStore(ds.dataset.delStore);
    const ep = e.target.closest('[data-edit-prod]'); if (ep) editProduct(S.selectedSellerStoreId, ep.dataset.editProd);
    const dp = e.target.closest('[data-del-prod]'); if (dp) deleteProduct(S.selectedSellerStoreId, dp.dataset.delProd);
    const bc = e.target.closest('[data-bulk-check]');
    if (bc) { bc.checked ? bulkSelected.add(bc.dataset.bulkCheck) : bulkSelected.delete(bc.dataset.bulkCheck); updateBulkCount(); }
    const rp = e.target.closest('[data-reply]');
    if (rp) {
      const input = document.querySelector(`[data-reply-input="${CSS.escape(rp.dataset.reply)}"]`);
      const txt = input?.value.trim(); if (!txt) return;
      await Data.replyRating(S.selectedSellerStoreId, rp.dataset.reply, txt);
      toast(t.replySent); renderSellerRatings();
    }
    const ad = e.target.closest('[data-admin-del]');
    if (ad) await adminAction(ad, async () => { const id = ad.dataset.adminDel; if (await deleteStore(id)) { delete adminStores[id]; delete S.stores[id]; refreshAdminLocal(); } });
    const rd = e.target.closest('[data-report-del]');
    if (rd) await adminAction(rd, async () => { await Data.deleteReport(rd.dataset.reportDel); rd.closest('.admin-row')?.remove(); });
    const at = e.target.closest('[data-admin-tier]');
    if (at) await adminAction(at, async () => {
      const [sid, tier] = at.dataset.adminTier.split(':');
      await Data.setTier(sid, tier === 'none' ? null : tier);
      const fresh = await Data.getStore(sid).catch(() => null);
      if (fresh) { S.stores[sid] = fresh; adminStores[sid] = fresh; }
      emit('store:flags', sid); refreshAdminLocal();
    });
    const ats = e.target.closest('[data-admin-test]');
    if (ats) await adminAction(ats, async () => {
      const id = ats.dataset.adminTest; const s = S.stores[id]; const next = !s?.testStore;
      await Data.setStoreFlags(id, { testStore: next });
      if (s) s.testStore = next; if (adminStores[id]) adminStores[id].testStore = next;
      emit('store:flags', id); refreshAdminLocal();
    });
    const ap = e.target.closest('[data-admin-paid]');
    if (ap) await adminAction(ap, async () => {
      const id = ap.dataset.adminPaid; const s = S.stores[id]; const tier = tierOf(s);
      const patch = { paid: true };
      if (tier) patch.tierUntil = Math.max(Date.now(), tierUntil(s)) + (tier === 'founder' ? 2 * 365 * 86400000 : 365 * 86400000);
      await Data.setStoreFlags(id, patch);
      if (s) Object.assign(s, patch); if (adminStores[id]) Object.assign(adminStores[id], patch);
      emit('store:flags', id); refreshAdminLocal();
    });
    const nu = e.target.closest('[data-nudge-unpriced]');
    if (nu) { unpricedOnly = true; staleOnly = false; renderInventory(); $('inv-list')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
    const pin = e.target.closest('[data-pin-prod]');
    if (pin) togglePin(pin.dataset.pinProd);
    const sa = e.target.closest('[data-sug-adopt]');
    if (sa) {
      try {
        const res = await Data.confirmSuggestion(sa.dataset.sugAdopt);
        if (res?.all) sellerProducts = res.all;
        toast(t.suggestionAdopted);
        renderSuggestions(); renderAttention();
        emit('products:changed');
      } catch (err) { toast(saveErrText(err)); }
    }
    const sd = e.target.closest('[data-sug-dismiss]');
    if (sd) {
      try { await Data.dismissSuggestion(sd.dataset.sugDismiss); toast(t.suggestionDismissed); renderSuggestions(); }
      catch (err) { toast(saveErrText(err)); }
    }
    const br = e.target.closest('[data-add-branch]');
    if (br) { openStoreForm(null, '', br.dataset.addBranch); toast(t.branchNote, 3500); }
    const as2 = e.target.closest('[data-admin-suspend]');
    if (as2) await adminAction(as2, async () => {
      const id = as2.dataset.adminSuspend; const s = S.stores[id]; const next = !s?.suspended;
      await Data.setStoreFlags(id, { suspended: next });
      if (s) s.suspended = next; if (adminStores[id]) adminStores[id].suspended = next;
      emit('store:flags', id);
      toast(next ? t.storeSuspended : t.storeRestored);
      refreshAdminLocal();
    });
    const rq = e.target.closest('[data-request-del]');
    if (rq) await adminAction(rq, async () => { await Data.deleteRequest(rq.dataset.requestDel); rq.closest('.request-row')?.remove(); });
    const mn = e.target.closest('[data-mention]');
    if (mn) { const [gid] = mn.dataset.mention.split(':'); setTab('community'); openGroup(gid); }
  });
  document.addEventListener('change', e => {
    const qp = e.target.closest('[data-quick]');
    if (qp) quickPrice(qp.dataset.quick, qp);
  });
  Data.onAuth(async user => {
    // Anonymous community sessions are not seller accounts — keep S.user null
    // so seller UI never dereferences a null email.
    if (user?.isAnonymous) { S.user = null; S.isAdmin = false; $('btn-admin').hidden = true; emit('auth:changed'); return; }
    S.user = user;
    S.isAdmin = false;
    $('btn-admin').hidden = true;
    if (user) {
      $('seller-email').textContent = user.email + (DEMO ? ` · ${t.demoMode}` : '');
      Data.onSellerStores(user.uid, ids => {
        renderSellerStores(ids);
        if (ids.length && !S.selectedSellerStoreId) selectSellerStore(ids[0]);
      });
      emit('auth:changed');
      // Admin = RTDB admins/<uid> === true (console-managed; no email in repo).
      const uid = user.uid;
      const admin = await Data.isAdmin(uid).catch(() => false);
      if (S.user?.uid !== uid) return; // signed out / switched meanwhile
      S.isAdmin = admin;
      $('btn-admin').hidden = !admin;
      emit('auth:changed'); // re-render account + community moderation gates
    } else emit('auth:changed');
  });
  on('lang:changed', () => {
    setAuthMode(authMode);
    if (S.user) Data.onSellerStores(S.user.uid, renderSellerStores);
    if (S.selectedSellerStoreId) { renderInventory(); renderAttention(); renderSellerRatings(); }
    // r13: closed-sheet leftovers must not keep Arabic accessible names
    if (aiRows.length) renderAiTable();
    const ri = $('rapid-input'); if (ri) ri.placeholder = t.rapidPlaceholder;
  });
  if (DEMO) window.__lango.seller = { renderTierCard, renderSellerStores, selectSellerStore, deleteStore };
}
