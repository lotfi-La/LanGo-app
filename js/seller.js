// LanGo v2 — seller area: auth, dashboard, store/product management, barcode, admin
import { S, emit, on, storeIsOpen, effPrice, hasOffer } from './state.js';
import { $, $$, esc, safeImg, toast, timeSince, compressToBase64, starsHTML } from './utils.js';
import { t, fmt, catLabel, curLang } from './i18n.js';
import { CAT_EMOJI, CATEGORY_IDS, DEMO, VIP_LIMIT } from './config.js';
import { Data } from './data.js';
import { openSheet, closeSheet, showScreen, setTab, bindSwitch, setBusy, emptyState, skeletonCards } from './ui.js';
import { initModalMap } from './map.js';
import { ensureProducts } from './stores.js';
import { openGroup } from './community.js';

let authMode = 'login';
let editingStoreId = null, editingProductId = null;
let statusMode = 'manual';
let modalLat = 0, modalLng = 0;
let pendingImgFile = null, pendingCoverFile = null;
let switches = {};
let sellerProducts = {};
let bulkMode = false;
const bulkSelected = new Set();

const fbErr = code => t.fbErr[code] || (curLang === 'ar' ? '❌ حدث خطأ غير معروف' : '❌ Unknown error');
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
function renderSellerStores(ids) {
  const el = $('my-stores-list');
  if (!ids.length) { el.innerHTML = emptyState('🏪', t.noStores, t.noStoresSub); $('inv-section').hidden = true; $('attention-box').hidden = true; return; }
  el.innerHTML = ids.map(id => {
    const s = S.stores[id]; if (!s) return '';
    return `<div class="store-sel ${id === S.selectedSellerStoreId ? 'on' : ''}" data-seller-store="${id}" role="button" tabindex="0">
      <span style="font-size:22px">🏪</span>
      <span style="flex:1;min-width:0">
        <span style="display:block;font-size:13.5px;font-weight:800">${esc(s.name)}</span>
        <span style="display:block;font-size:11px;color:var(--muted)">${t.manageProds}</span>
      </span>
      ${statusBadge(s)}
      <span class="acts">
        <button class="btn-icon-sm" data-edit-store="${id}" aria-label="Edit">✏️</button>
        <button class="btn-icon-sm del" data-del-store="${id}" aria-label="Delete">🗑️</button>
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
    renderInventory();
    renderAttention();
    renderSellerRatings();
    renderMentions();
    renderRequests();
    renderAnalytics();
  } catch {
    $('inv-list').innerHTML = emptyState('❌', t.loadErr, '', `<br><button class="btn-soft" onclick="document.querySelector('[data-seller-store=\\'${id}\\']')?.click()">${t.retryLoad}</button>`);
  }
}
function renderAttention() {
  const prods = Object.values(sellerProducts);
  const now = Date.now(), DAY = 86400000;
  const items = [];
  const out = prods.filter(p => !p.in_stock).length;
  const noImg = prods.filter(p => !p.image_url).length;
  const stale = prods.filter(p => (p.updated_at || 0) < now - 30 * DAY).length;
  if (out) items.push(`📦 ${t.attOutStock(out)}`);
  if (noImg) items.push(`📷 ${t.attNoImg(noImg)}`);
  if (stale) items.push(`🕒 ${t.attStale(stale)}`);
  const r = S.ratingsCache[S.selectedSellerStoreId];
  if (r && r.avg < 3.5 && r.count >= 2) items.push(`⭐ ${t.attLowRated}`);
  $('attention-box').hidden = false;
  $('attention-list').innerHTML = items.length ? items.map(i => `<div>${i}</div>`).join('') : `<div>${t.attNone}</div>`;
}
function renderInventory() {
  const prods = Object.entries(sellerProducts).map(([id, p]) => ({ id, ...p }));
  $('inv-sub').textContent = t.prodCount(prods.length);
  $('bulk-bar').hidden = !bulkMode;
  if (!prods.length) { $('inv-list').innerHTML = emptyState('📦', t.noProds, t.noProdsSub); return; }
  Data.getViews(S.selectedSellerStoreId).then(views => {
    $$('#inv-list [data-views]').forEach(el => {
      const n = views[el.dataset.views] || 0;
      el.textContent = n ? `👁 ${t.views(n)}` : '';
    });
  }).catch(() => {});
  $('inv-list').innerHTML = prods.map(p => {
    const img = safeImg(p.image_url);
    return `<div class="inv-item">
      ${bulkMode ? `<input type="checkbox" class="inv-check" data-bulk-check="${p.id}" ${bulkSelected.has(p.id) ? 'checked' : ''}>` : ''}
      <span class="inv-thumb">${img ? `<img src="${esc(img)}" alt="" onerror="this.remove()">` : (CAT_EMOJI[p.category] || '🏷️')}</span>
      <span style="flex:1;min-width:0">
        <span class="inv-name">${esc(p.name)}</span><br>
        <span class="inv-price">${p.hide_price ? t.callPrice : fmt(effPrice(p))}${hasOffer(p) ? ` <span class="prod-old">${fmt(p.price)}</span>` : ''}</span>
        <span class="inv-views" data-views="${p.id}"></span>
      </span>
      <input type="number" class="quick-price" data-quick="${p.id}" value="${p.hide_price ? '' : effPrice(p)}" ${p.hide_price ? 'disabled' : ''} aria-label="Price">
      <span class="avail-tag ${p.in_stock ? 'avail-yes' : 'avail-no'}">${p.in_stock ? t.inStock : t.outStock}</span>
      <button class="btn-icon-sm" data-edit-prod="${p.id}" aria-label="Edit">✏️</button>
      <button class="btn-icon-sm del" data-del-prod="${p.id}" aria-label="Delete">🗑️</button>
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
               <input class="f-input" style="margin:0;height:38px" data-reply-input="${uid}" placeholder="${esc(t.replyPlaceholder)}">
               <button class="btn-soft" data-reply="${uid}">${t.replyBtn}</button>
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
export function openStoreForm(editId = null, presetName = '') {
  editingStoreId = editId;
  $('store-form-title').textContent = editId ? t.editStoreTitle : t.addStoreTitle;
  $('s-cat').innerHTML = CATEGORY_IDS.filter(c => c !== 'all').map(c => `<option value="${c}">${CAT_EMOJI[c]} ${esc(catLabel(c))}</option>`).join('');
  pendingCoverFile = null; $('s-cover-file').value = '';
  const cp = $('cover-preview');
  if (editId) {
    const s = S.stores[editId] || {};
    $('s-name').value = s.name || ''; $('s-addr').value = s.location?.address_name || '';
    $('s-phone').value = s.phone || ''; $('s-wa').value = s.whatsapp || '';
    $('s-cat').value = s.category || 'food';
    setStatusMode(s.status_mode || 'manual');
    switches.open.set(!!s.is_open);
    $('s-open-time').value = s.opening_time || '08:00';
    $('s-close-time').value = s.closing_time || '22:00';
    switches.delivery.set(!!s.has_delivery); switches.cod.set(!!s.cod);
    modalLat = s.location?.lat || S.loc.lat; modalLng = s.location?.lng || S.loc.lng;
    const cover = safeImg(s.cover_image_url);
    if (cover) { cp.src = cover; cp.hidden = false; $('cover-hint').textContent = t.currentCover; }
    else { cp.hidden = true; cp.src = ''; $('cover-hint').textContent = t.tapCover; }
  } else {
    ['s-name', 's-addr', 's-phone', 's-wa'].forEach(id => $(id).value = '');
    if (presetName) $('s-name').value = presetName;
    $('s-cat').value = 'food';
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
  if (pendingCoverFile) {
    try { toast(t.uploadingImg, 5000); coverUrl = await compressToBase64(pendingCoverFile, 1000, 0.82); }
    catch (e) { toast(t.uploadFail); }
  }
  const data = {
    name, category: $('s-cat').value, status_mode: statusMode,
    is_open: statusMode === 'manual' ? switches.open.get() : statusMode === '24h' ? true
      : storeIsOpen({ status_mode: 'auto', opening_time: $('s-open-time').value, closing_time: $('s-close-time').value }),
    opening_time: $('s-open-time').value, closing_time: $('s-close-time').value,
    phone: $('s-phone').value.trim(), whatsapp: $('s-wa').value.trim(),
    has_delivery: switches.delivery.get(), cod: switches.cod.get(),
    cover_image_url: coverUrl,
    location: { address_name: $('s-addr').value.trim(), lat: modalLat, lng: modalLng },
    owner: S.user.uid, updated_at: Date.now(),
    product_names: editingStoreId ? (S.stores[editingStoreId]?.product_names || []) : []
  };
  if (!editingStoreId) data.created_at = Date.now();
  else data.created_at = S.stores[editingStoreId]?.created_at || Date.now();
  try {
    const sid = await Data.saveStore(data, editingStoreId);
    closeSheet('store-form-sheet');
    toast(editingStoreId ? t.storeUpdated : t.storeAdded);
    pendingCoverFile = null;
    if (!editingStoreId) setTimeout(() => selectSellerStore(sid), 350);
  } catch (e) { toast(t.saveErr + (e.code || e.message)); }
  finally { setBusy(btn, false); }
}
async function deleteStore(id) {
  const s = S.stores[id];
  if (s?.owner !== S.user?.uid && !isAdmin()) { toast(t.noPermEdit); return; }
  if (!confirm(t.delStoreConfirm(s?.name || ''))) return;
  try {
    await Data.deleteStore(id, s?.owner);
    toast(t.storeDeleted);
    if (S.selectedSellerStoreId === id) { S.selectedSellerStoreId = null; $('inv-section').hidden = true; $('attention-box').hidden = true; $('seller-ratings').hidden = true; }
  } catch (e) { toast(t.saveErr + e.message); }
}

/* ═══════════ PRODUCT FORM ═══════════ */
function resetProductForm() {
  pendingImgFile = null;
  $('p-cat').innerHTML = CATEGORY_IDS.filter(c => c !== 'all').map(c => `<option value="${c}">${CAT_EMOJI[c]} ${esc(catLabel(c))}</option>`).join('');
  ['p-name', 'p-price', 'p-offer', 'p-desc', 'p-img-url'].forEach(id => $(id).value = '');
  delete $('p-name').dataset.barcode;
  $('p-cat').value = 'food';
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
  const img = safeImg(p.image_url);
  if (img) { const pv = $('img-preview'); pv.src = img; pv.hidden = false; $('img-hint').textContent = t.uploadHint; }
  $('p-cat').value = p.category || 'food';
  switches.avail.set(!!p.in_stock); switches.hide.set(!!p.hide_price);
  $('p-price').disabled = !!p.hide_price; $('p-price').style.opacity = p.hide_price ? '.4' : '1';
  openSheet('product-form-sheet');
}
async function saveProduct() {
  const name = $('p-name').value.trim();
  const hidePrice = switches.hide.get();
  const price = parseFloat($('p-price').value);
  if (!name) { toast(t.errProd); return; }
  if (!hidePrice && (isNaN(price) || price <= 0)) { toast(t.errPriceZero); return; }
  const btn = $('btn-save-prod');
  setBusy(btn, true, t.saving);
  let imageUrl = $('p-img-url').value.trim() || null;
  if (editingProductId && !imageUrl) {
    const prev = sellerProducts[editingProductId];
    if (prev?.image_url && String(prev.image_url).startsWith('data:')) imageUrl = prev.image_url;
  }
  if (pendingImgFile) {
    try { toast(t.uploadingImg, 5000); imageUrl = await compressToBase64(pendingImgFile, 700, 0.8); toast(t.uploadOk); }
    catch { toast(t.uploadFail); }
  }
  const offer = parseFloat($('p-offer').value);
  const prev = editingProductId ? sellerProducts[editingProductId] : null;
  const data = {
    name, price: hidePrice ? 0 : price,
    offer_price: (!hidePrice && !isNaN(offer) && offer > 0 && offer < price) ? offer : null,
    image_url: imageUrl, description: $('p-desc').value.trim() || null,
    category: $('p-cat').value, in_stock: switches.avail.get(), hide_price: hidePrice,
    barcode: $('p-name').dataset.barcode || null, updated_at: Date.now()
  };
  data.created_at = prev?.created_at || Date.now();
  try {
    const { all } = await Data.saveProduct(S.selectedSellerStoreId, data, editingProductId, prev ? effPrice(prev) : null);
    sellerProducts = all;
    closeSheet('product-form-sheet');
    toast(editingProductId ? t.prodUpdated : t.prodAdded);
    renderInventory(); renderAttention();
    pendingImgFile = null;
    emit('products:changed');
  } catch (e) { toast(t.saveErr + (e.code || e.message)); }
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
  } catch (e) { toast(t.saveErr + e.message); }
}
async function quickPrice(prodId, input) {
  const p = sellerProducts[prodId]; if (!p) return;
  const v = parseFloat(input.value);
  if (isNaN(v) || v <= 0) { input.value = effPrice(p); return; }
  const data = { ...p, price: v, offer_price: (p.offer_price && p.offer_price < v) ? p.offer_price : null, updated_at: Date.now() };
  try {
    const { all } = await Data.saveProduct(S.selectedSellerStoreId, data, prodId, effPrice(p));
    sellerProducts = all; renderInventory(); renderAttention();
    toast(t.prodUpdated, 1500);
    emit('products:changed');
  } catch (e) { toast(t.saveErr + e.message); }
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
  const csv = '﻿' + rows.map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = `lango-${(S.stores[S.selectedSellerStoreId]?.name || 'store').replace(/\s+/g, '-')}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
  toast(t.exported);
}

/* ═══════════ BARCODE (lazy-loaded library) ═══════════ */
let scanner = null, scanning = false;
async function openScanner() {
  if (!S.selectedSellerStoreId) { toast(t.selectStore); return; }
  $('barcode-modal').hidden = false;
  $('manual-barcode').value = '';
  $('barcode-status').textContent = t.barcodeStatus;
  try {
    if (!window.Html5Qrcode) {
      await new Promise((res, rej) => {
        const sc = document.createElement('script');
        sc.src = 'vendor/html5-qrcode.min.js';
        sc.onload = res; sc.onerror = rej;
        document.head.appendChild(sc);
      });
    }
    startScanner();
  } catch { toast(t.camUnavailable); }
}
function startScanner() {
  if (scanner) { try { scanner.stop(); } catch { /* ignore */ } }
  scanner = new Html5Qrcode('barcode-reader');
  scanning = true;
  const F = Html5QrcodeSupportedFormats;
  scanner.start(
    { facingMode: 'environment' },
    { fps: 12, qrbox: { width: 260, height: 160 }, formatsToSupport: [F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E, F.CODE_128, F.CODE_39, F.QR_CODE], aspectRatio: 1.5 },
    async code => {
      if (!scanning) return;
      scanning = false;
      $('barcode-status').textContent = '✅ ' + code;
      await closeScanner();
      lookupBarcode(code);
    },
    () => { }
  ).catch(() => toast(t.camUnavailable));
}
async function closeScanner() {
  scanning = false;
  try { if (scanner) await scanner.stop(); } catch { /* ignore */ }
  scanner = null;
  $('barcode-modal').hidden = true;
}
async function lookupBarcode(code) {
  toast(`⏳ ${code}`, 5000);
  let name = '', image = '', brand = '', local = false;
  try {
    const d = await Data.barcodeLookup(code);
    if (d) { name = d.name || ''; image = d.image_url || ''; brand = d.brand || ''; local = true; }
  } catch { /* ignore */ }
  if (!local) {
    try {
      const res = await fetch(`https://world.openfoodfacts.org/api/v0/product/${code}.json`);
      const data = await res.json();
      if (data.status === 1 && data.product) {
        const p = data.product;
        name = p.product_name_ar || p.product_name_en || p.product_name || p.generic_name_ar || p.generic_name || '';
        brand = p.brands || '';
        image = (p.image_front_url || p.image_url || '').replace(/\.(200|small|thumb)\./g, '.400.');
      }
    } catch { /* ignore */ }
  }
  openProductForm();
  setTimeout(() => {
    const display = name && brand && !name.includes(brand) ? `${name} — ${brand}` : name;
    $('p-name').value = display;
    $('p-name').dataset.barcode = code;
    if (image) { $('p-img-url').value = image; const pv = $('img-preview'); pv.src = image; pv.hidden = false; }
    toast(display ? `✅ ${display}` : `⚠️ ${code}`, 3500);
    setTimeout(() => $('p-price').focus(), 350);
  }, 300);
}

/* ═══════════ ADMIN (real dashboard per spec: stats, suspend/ban, VIP, delete) ═══════════ */
async function openAdmin() {
  if (!isAdmin()) return;
  openSheet('admin-sheet');
  const list = $('admin-list');
  list.innerHTML = `<div class="spinner"></div>`;
  $('admin-stats').innerHTML = `<div class="spinner"></div>`;
  const sorted = Object.entries(S.stores).sort((a, b) => (b[1].created_at || 0) - (a[1].created_at || 0));
  $('admin-count').textContent = `${sorted.length}`;
  // platform stats
  try {
    const [allProds, allPosts] = await Promise.all([Data.getAllProducts(), Data.getAllPosts()]);
    const prodCount = Object.values(allProds).reduce((a, p) => a + Object.keys(p).length, 0);
    const ratingCount = Object.values(S.ratingsCache).reduce((a, r) => a + (r.count || 0), 0);
    const vipCount = sorted.filter(([, s]) => s.isVip || s.founder).length;
    const suspCount = sorted.filter(([, s]) => s.suspended).length;
    $('admin-stats').innerHTML = [
      [sorted.length, t.statStores], [prodCount, t.statProducts], [ratingCount, t.statRatings],
      [allPosts.length, t.statPosts], [`${vipCount}/${VIP_LIMIT}`, t.statVip], [suspCount, t.statSuspended]
    ].map(([n, l]) => `<div class="stat-box"><div class="n">${n}</div><div class="l">${l}</div></div>`).join('');
  } catch { $('admin-stats').innerHTML = ''; }
  list.innerHTML = sorted.length ? sorted.map(([id, s]) => `
    <div class="admin-row">
      <span class="info">
        <span class="nm">${esc(s.name)} ${s.isVip ? `<span class="vip-badge">${t.vipBadge}</span>` : ''}${s.founder ? `<span class="founder-badge">${t.founderBadge}</span>` : ''}${s.suspended ? `<span class="badge b-closed">${t.suspendedLbl}</span>` : ''}</span>
        <span class="mt" style="display:block">${esc(s.owner || '—')} · ${esc(s.location?.address_name || '')} · ${s.created_at ? new Date(s.created_at).toLocaleDateString(curLang === 'ar' ? 'ar-DZ' : 'en-GB') : ''}</span>
      </span>
      <span class="admin-acts">
        <button class="btn-admin-sm ${s.isVip ? 'on' : ''}" data-admin-vip="${id}">${t.vipBadge}</button>
        <button class="btn-admin-sm ${s.founder ? 'on' : ''}" data-admin-founder="${id}">${t.makeFounder}</button>
        <button class="btn-admin-sm ${s.suspended ? 'on' : 'danger'}" data-admin-suspend="${id}">${s.suspended ? t.unsuspend : t.suspend}</button>
        <button class="btn-del-sm" data-admin-del="${id}">🗑️</button>
      </span>
    </div>`).join('') : emptyState('🏪', t.noStores);
  try {
    const reports = await Data.getReports();
    $('admin-reports').innerHTML = reports.length ? reports.map(r => `
      <div class="admin-row">
        <span class="info">
          <span class="nm">${esc(t.reportLine(r.productName, r.storeName))}</span>
          <span class="mt" style="display:block">${fmt(r.price)} · ${timeSince(r.ts, curLang)}</span>
        </span>
        <button class="btn-del-sm" data-report-del="${r.id}">✕</button>
      </div>`).join('') : `<div class="sheet-sub">${t.noReports}</div>`;
  } catch { $('admin-reports').innerHTML = `<div class="sheet-sub">${t.noReports}</div>`; }
  try {
    const requests = await Data.getRequests();
    $('admin-requests').innerHTML = requests.length ? requests.map(r => `
      <div class="request-row">
        <span class="info"><b>${esc(r.product)}</b><br><span class="sheet-sub">${esc(r.city || '')}${r.note ? ' · ' + esc(r.note) : ''} · ${timeSince(r.ts, curLang)}</span></span>
        <button class="btn-del-sm" data-request-del="${r.id}">✕</button>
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
      <button class="mention-row" data-mention="${p.gid}:${p.id}">
        <span style="font-size:18px">💬</span>
        <span style="flex:1;min-width:0">
          <b style="font-size:12.5px">${esc(p.alias || t.guest)}</b>
          <span class="sheet-sub"> · ${timeSince(p.ts, curLang)}${p.stars ? ' · ' + '⭐'.repeat(p.stars) : ''}</span>
          <span style="display:block;font-size:12.5px;line-height:1.6">${esc((p.text || '').slice(0, 120))}</span>
        </span>
        <span class="menu-arrow">›</span>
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
        <span style="font-size:18px">🙋</span>
        <span class="info"><b style="font-size:13px">${esc(r.product)}</b><br>
        <span class="sheet-sub">${esc(r.city || '')}${r.note ? ' · ' + esc(r.note) : ''} · ${timeSince(r.ts, curLang)}</span></span>
      </div>`).join('') : `<div class="sheet-sub">${t.noRequests}</div>`;
  } catch { box.hidden = true; }
}
async function renderAnalytics() {
  const box = $('seller-analytics');
  try {
    const views = await Data.getViews(S.selectedSellerStoreId);
    const rows = Object.entries(sellerProducts)
      .map(([pid, p]) => ({ name: p.name, n: views[pid] || 0, price: effPrice(p) }))
      .sort((a, b) => b.n - a.n);
    const total = rows.reduce((a, r) => a + r.n, 0);
    const max = Math.max(1, rows[0]?.n || 0);
    box.hidden = false;
    $('analytics-body').innerHTML = `
      <div class="analytics-grid">
        <div class="stat-box"><div class="n">${total}</div><div class="l">${t.totalViews}</div></div>
        <div class="stat-box"><div class="n" style="font-size:14px">${rows[0] ? esc(rows[0].name.slice(0, 18)) : '—'}</div><div class="l">${t.topProduct}</div></div>
      </div>
      ${rows.slice(0, 6).map(r => `<div class="analytics-row"><span style="flex:0 0 110px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(r.name)}</span><span class="bar"><i style="width:${Math.round(r.n / max * 100)}%"></i></span><b>${r.n}</b></div>`).join('')}`;
  } catch { box.hidden = true; }
}
function printCatalog() {
  const s = S.stores[S.selectedSellerStoreId]; if (!s) return;
  const rows = Object.values(sellerProducts)
    .sort((a, b) => a.name.localeCompare(b.name, 'ar'))
    .map(p => `<tr><td>${esc(p.name)}</td><td>${esc(catLabel(p.category))}</td><td>${p.hide_price ? t.callPrice : fmt(effPrice(p))}${hasOffer(p) ? ` <s>${fmt(p.price)}</s>` : ''}</td><td>${p.in_stock ? t.inStock : t.outStock}</td></tr>`).join('');
  $('print-catalog').innerHTML = `
    <h1>🏪 ${esc(s.name)} ${s.isVip ? '★ VIP' : ''}</h1>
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
  $('btn-pass-eye').addEventListener('click', () => {
    const p = $('auth-pass');
    p.type = p.type === 'password' ? 'text' : 'password';
  });
  $('auth-pass').addEventListener('input', e => {
    if (authMode !== 'register') return;
    const s = passStrength(e.target.value);
    const meter = $('pass-meter');
    meter.style.setProperty('--w', `${Math.min(100, s * 20)}%`);
    meter.style.setProperty('--c', s <= 2 ? 'var(--red)' : s <= 3 ? 'var(--amber)' : 'var(--green)');
    $('pass-meter-lbl').textContent = e.target.value ? (s <= 2 ? t.passWeak : s <= 3 ? t.passMid : t.passStrong) : '';
  });
  $('btn-logout').addEventListener('click', async () => {
    try { await Data.signOut(); showScreen('customer'); } catch { toast(t.logoutErr); }
  });
  $('btn-add-store').addEventListener('click', () => openStoreForm(null));
  $('btn-save-store').addEventListener('click', saveStore);
  $('btn-add-prod').addEventListener('click', openProductForm);
  $('btn-save-prod').addEventListener('click', saveProduct);
  $('btn-scan').addEventListener('click', openScanner);
  $('btn-barcode-close').addEventListener('click', closeScanner);
  $('btn-manual-barcode').addEventListener('click', () => {
    const code = $('manual-barcode').value.trim();
    if (!code || code.length < 6) { toast(t.barcodeFull); return; }
    closeScanner().then(() => lookupBarcode(code));
  });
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
  $('btn-catalog').addEventListener('click', printCatalog);
  $('s-cover-file').addEventListener('change', e => {
    const f = e.target.files[0]; if (!f) return;
    pendingCoverFile = f;
    const r = new FileReader();
    r.onload = ev => { const img = $('cover-preview'); img.src = ev.target.result; img.hidden = false; $('cover-hint').textContent = f.name; };
    r.readAsDataURL(f);
  });
  $('p-img-file').addEventListener('change', e => {
    const f = e.target.files[0]; if (!f) return;
    pendingImgFile = f;
    const r = new FileReader();
    r.onload = ev => { const img = $('img-preview'); img.src = ev.target.result; img.hidden = false; $('img-hint').textContent = f.name; };
    r.readAsDataURL(f);
  });
  $('p-img-url').addEventListener('input', e => {
    const url = e.target.value.trim();
    const pv = $('img-preview');
    if (!url) { pv.hidden = true; return; }
    pendingImgFile = null; $('p-img-file').value = '';
    pv.onerror = () => { pv.onerror = null; pv.src = 'https://placehold.co/150?text=No+Image'; };
    pv.src = url; pv.hidden = false;
  });
  $('status-seg').addEventListener('click', e => {
    const b = e.target.closest('[data-mode]'); if (b) setStatusMode(b.dataset.mode);
  });
  document.addEventListener('click', async e => {
    const sel = e.target.closest('[data-seller-store]');
    if (sel && !e.target.closest('[data-edit-store]') && !e.target.closest('[data-del-store]')) selectSellerStore(sel.dataset.sellerStore);
    const es = e.target.closest('[data-edit-store]'); if (es) openStoreForm(es.dataset.editStore);
    const ds = e.target.closest('[data-del-store]'); if (ds) deleteStore(ds.dataset.delStore);
    const ep = e.target.closest('[data-edit-prod]'); if (ep) editProduct(S.selectedSellerStoreId, ep.dataset.editProd);
    const dp = e.target.closest('[data-del-prod]'); if (dp) deleteProduct(S.selectedSellerStoreId, dp.dataset.delProd);
    const bc = e.target.closest('[data-bulk-check]');
    if (bc) { bc.checked ? bulkSelected.add(bc.dataset.bulkCheck) : bulkSelected.delete(bc.dataset.bulkCheck); updateBulkCount(); }
    const rp = e.target.closest('[data-reply]');
    if (rp) {
      const input = document.querySelector(`[data-reply-input="${rp.dataset.reply}"]`);
      const txt = input?.value.trim(); if (!txt) return;
      await Data.replyRating(S.selectedSellerStoreId, rp.dataset.reply, txt);
      toast(t.replySent); renderSellerRatings();
    }
    const ad = e.target.closest('[data-admin-del]');
    if (ad) { await deleteStore(ad.dataset.adminDel); openAdmin(); }
    const rd = e.target.closest('[data-report-del]');
    if (rd) { await Data.deleteReport(rd.dataset.reportDel); openAdmin(); }
    const av = e.target.closest('[data-admin-vip]');
    if (av) { const s = S.stores[av.dataset.adminVip]; await Data.setStoreFlags(av.dataset.adminVip, { isVip: !s?.isVip }); openAdmin(); }
    const af = e.target.closest('[data-admin-founder]');
    if (af) { const s = S.stores[af.dataset.adminFounder]; await Data.setStoreFlags(af.dataset.adminFounder, { founder: !s?.founder }); openAdmin(); }
    const as2 = e.target.closest('[data-admin-suspend]');
    if (as2) {
      const s = S.stores[as2.dataset.adminSuspend];
      await Data.setStoreFlags(as2.dataset.adminSuspend, { suspended: !s?.suspended });
      toast(s?.suspended ? t.storeRestored : t.storeSuspended);
      openAdmin();
    }
    const rq = e.target.closest('[data-request-del]');
    if (rq) { await Data.deleteRequest(rq.dataset.requestDel); openAdmin(); }
    const mn = e.target.closest('[data-mention]');
    if (mn) { const [gid] = mn.dataset.mention.split(':'); setTab('community'); openGroup(gid); }
  });
  document.addEventListener('change', e => {
    const qp = e.target.closest('[data-quick]');
    if (qp) quickPrice(qp.dataset.quick, qp);
  });
  Data.onAuth(async user => {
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
  });
}
