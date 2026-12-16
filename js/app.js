// LanGo v2 — app boot: splash, theme, tabs, onboarding+legal disclaimer,
// ratings modal, settings, location help, product requests, PWA, offline handling.
import { S, emit, on } from './state.js';
import { $, $$, esc, toast, netToast, timeSince, getUserId, getAlias, starsHTML } from './utils.js';
import { t, setLang, curLang } from './i18n.js';
import { CITIES, DEMO } from './config.js';
import { Data, saveToCache, loadFromCache, clearCache } from './data.js';
import { initSheets, openSheet, closeSheet, showScreen, setTab, buildStars, setBusy, emptyState, bindSwitch } from './ui.js';
import { initMap, initMapEvents, requestLocation, setManualCity, fitStores, renderPins, getMap, updateLocUI } from './map.js';
import { initStoreEvents, renderStoreList, renderCatRow, renderOffers, loadAllProducts, loadRatingsSummaries, renderFavorites } from './stores.js';
import { initCompareEvents, renderBasket, renderWatchlist } from './compare.js';
import { initCommunityEvents, renderGroups, badgesFor } from './community.js';
import { initSellerEvents } from './seller.js';

/* ── theme ── */
function applyTheme(mode) {
  const dark = mode === 'dark' || (mode === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  $$('#theme-seg .seg-btn').forEach(b => b.classList.toggle('active', b.dataset.theme === mode));
}
function initTheme() {
  const mode = localStorage.getItem('lango_theme') || 'auto';
  applyTheme(mode);
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if ((localStorage.getItem('lango_theme') || 'auto') === 'auto') applyTheme('auto');
  });
  $('theme-seg').addEventListener('click', e => {
    const b = e.target.closest('[data-theme]'); if (!b) return;
    localStorage.setItem('lango_theme', b.dataset.theme);
    applyTheme(b.dataset.theme);
  });
}

/* ── onboarding + legal disclaimer (spec: disclaimer at first visit, mandatory checkbox) ── */
function initOnboarding() {
  if (localStorage.getItem('lango_welcomed_v2')) return;
  const overlay = $('ob-overlay');
  overlay.hidden = false;
  const go = step => $$('.ob-step').forEach(s => s.classList.toggle('active', +s.dataset.step === step));
  $('dis-check').addEventListener('change', e => { $('btn-dis-next').disabled = !e.target.checked; });
  $('btn-dis-next').addEventListener('click', () => go(1));
  overlay.addEventListener('click', e => {
    if (e.target.closest('[data-ob-next]')) {
      const cur = +overlay.querySelector('.ob-step.active').dataset.step;
      go(Math.min(3, cur + 1));
    }
    if (e.target.closest('[data-ob-skip]') || e.target.closest('[data-ob-finish]')) {
      localStorage.setItem('lango_welcomed_v2', '1');
      overlay.hidden = true;
      requestLocation(true);
    }
  });
}

/* ── ratings modal ── */
let ratingStars = null, ratingStoreId = null;
async function openRating(storeId) {
  ratingStoreId = storeId;
  const store = S.stores[storeId];
  $('rating-title').textContent = `${t.selectRating} — ${store?.name || ''}`;
  $('rating-comment').value = '';
  $('rating-label').textContent = '';
  ratingStars.set(0);
  openSheet('rating-sheet');
  const wrap = $('ratings-list-wrap');
  try {
    const ratings = await Data.getRatings(storeId);
    const uid = getUserId();
    const mine = ratings[uid];
    if (mine) { ratingStars.set(mine.stars); $('rating-comment').value = mine.comment || ''; $('rating-label').textContent = t.ratingLabels[mine.stars] || ''; }
    const entries = Object.entries(ratings).sort((a, b) => b[1].ts - a[1].ts);
    if (entries.length) {
      wrap.hidden = false;
      $('ratings-list').innerHTML = entries.map(([, r]) => `
        <div class="rating-item">
          <div>${starsHTML(r.stars, 12)}</div>
          ${r.comment ? `<div class="cm">${esc(r.comment)}</div>` : ''}
          <div class="tm">${timeSince(r.ts, curLang)}</div>
          ${r.seller_reply ? `<div class="seller-reply"><b>${t.replyLbl}:</b> ${esc(r.seller_reply)}</div>` : ''}
        </div>`).join('');
    } else wrap.hidden = true;
  } catch { wrap.hidden = true; }
}
async function submitRating() {
  const stars = ratingStars.get();
  if (!stars) { toast(t.selectRating); return; }
  const btn = $('btn-submit-rating');
  setBusy(btn, true, t.saving);
  try {
    await Data.setRating(ratingStoreId, getUserId(), { stars, comment: $('rating-comment').value.trim(), ts: Date.now() });
    closeSheet('rating-sheet');
    toast(t.ratingThanks);
    loadRatingsSummaries().then(renderStoreList);
  } catch (e) { toast(t.saveErr + (e.message || '')); }
  finally { setBusy(btn, false); }
}

/* ── settings ── */
function renderSettings() {
  const el = $('set-loc-state'); if (!el) return;
  el.textContent = S.loc.state === 'granted' ? `📍 ${t.locGranted}`
    : S.loc.state === 'manual' ? `📍 ${t.locManualCity(S.loc.label)}`
    : (S.loc.state === 'denied' || S.loc.state === 'unavailable') ? `📍 ${t.locDeniedState}`
    : `📍 ${t.locApproxState}`;
  const sw = $('set-offer-alerts');
  if (sw) { const onv = localStorage.getItem('lango_offer_alerts') !== '0'; sw.classList.toggle('on', onv); sw.setAttribute('aria-checked', String(onv)); }
}

/* ── account sheet ── */
async function renderAccount() {
  const el = $('account-user');
  let badges = '';
  try {
    const posts = await Data.getAllPosts();
    const b = badgesFor(getUserId(), posts);
    badges = b.length ? `<div style="margin-top:5px">${b.map(x => `<span class="user-badge">${esc(x)}</span>`).join(' ')}</div>` : '';
  } catch { /* ignore */ }
  el.innerHTML = S.user
    ? `<span class="post-avatar">${esc(S.user.email.charAt(0).toUpperCase())}</span>
       <span style="flex:1"><b>${esc(S.user.email)}</b><br><span class="sheet-sub">${t.sellerArea}</span>${badges}</span>`
    : `<span class="post-avatar">${esc(getAlias().charAt(0).toUpperCase())}</span>
       <span style="flex:1"><b>${esc(getAlias())}</b><br><span class="sheet-sub">${t.anonNote}</span>${badges}</span>`;
  $('menu-fav-n').textContent = S.favorites.length || '';
}

/* ── product request (spec P3) ── */
async function submitRequest() {
  const product = $('req-product').value.trim();
  if (!product) { toast(t.reqErr); return; }
  const btn = $('btn-request-submit');
  setBusy(btn, true, t.saving);
  try {
    await Data.addRequest({ product, city: $('req-city').value, note: $('req-note').value.trim(), alias: getAlias(), userId: getUserId(), ts: Date.now() });
    closeSheet('request-sheet');
    toast(t.reqSent);
  } catch (e) { toast(t.saveErr + (e.message || '')); }
  finally { setBusy(btn, false); }
}

/* ── PWA ── */
let installPrompt = null;
function initPWA() {
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('sw.js').catch(e => console.warn('[SW]', e));
  }
  addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    installPrompt = e;
    $('menu-install').hidden = false;
    if (!localStorage.getItem('lango_install_dismissed')) $('install-banner').hidden = false;
  });
  const doInstall = async () => {
    if (!installPrompt) return;
    installPrompt.prompt();
    await installPrompt.userChoice;
    installPrompt = null;
    $('install-banner').hidden = true;
    $('menu-install').hidden = true;
  };
  $('btn-install').addEventListener('click', doInstall);
  $('menu-install').addEventListener('click', doInstall);
  $('btn-install-dismiss').addEventListener('click', () => {
    $('install-banner').hidden = true;
    localStorage.setItem('lango_install_dismissed', '1');
  });
}

/* ── offline ── */
function initOffline() {
  addEventListener('offline', () => { S.online = false; netToast(t.netOffline, false); showOfflineBanner(); });
  addEventListener('online', () => { S.online = true; netToast(t.netOnline, true); hideOfflineBanner(); });
}
function showOfflineBanner() {
  const cached = loadFromCache();
  const b = $('offline-banner');
  if (!b) return;
  b.hidden = false;
  $('offline-text').textContent = cached ? t.offlineCached(new Date(cached.ts).toLocaleTimeString(curLang === 'ar' ? 'ar-DZ' : 'en-GB')) : t.netOffline;
}
function hideOfflineBanner() { const b = $('offline-banner'); if (b) b.hidden = true; }

/* ── boot ── */
async function boot() {
  initTheme();
  setLang(curLang);
  initSheets();
  // map is created after the splash ends: Leaflet mis-measures hidden containers
  initMapEvents();
  initStoreEvents();
  initCompareEvents();
  initCommunityEvents();
  initSellerEvents();
  initPWA();
  initOffline();

  // tabs
  $('pill-nav').addEventListener('click', e => {
    const btn = e.target.closest('[data-tab]'); if (!btn) return;
    const tab = btn.dataset.tab;
    if (tab === 'map') {
      showScreen('customer'); setTab('map');
      document.getElementById('side-panel').classList.remove('open');
      initMap();
    } else if (tab === 'stores') {
      showScreen('customer'); setTab('stores');
      document.getElementById('side-panel').classList.add('open');
      initMap();
    } else if (tab === 'community') {
      showScreen('community'); setTab('community');
      renderGroups();
    } else if (tab === 'account') {
      renderAccount(); openSheet('account-sheet');
    }
  });
  $('menu-favs').addEventListener('click', () => { closeSheet('account-sheet'); renderFavorites(); openSheet('fav-sheet'); });
  $('menu-settings').addEventListener('click', () => { closeSheet('account-sheet'); renderSettings(); openSheet('settings-sheet'); });
  $('btn-settings').addEventListener('click', () => { renderSettings(); openSheet('settings-sheet'); });
  $('menu-request').addEventListener('click', () => {
    closeSheet('account-sheet');
    $('req-city').innerHTML = CITIES.map(c => `<option value="${esc(c.name)}">${esc(c.name)}</option>`).join('');
    $('req-product').value = ''; $('req-note').value = '';
    openSheet('request-sheet');
  });
  $('btn-request-submit').addEventListener('click', submitRequest);

  // settings
  $$('#lang-seg .seg-btn').forEach(b => b.classList.toggle('active', b.dataset.lang === curLang));
  $('lang-seg').addEventListener('click', e => {
    const b = e.target.closest('[data-lang]'); if (!b) return;
    setLang(b.dataset.lang);
    $$('#lang-seg .seg-btn').forEach(x => x.classList.toggle('active', x === b));
    updateLocUI();
    emit('lang:changed');
  });
  $('travel-cost').value = S.travelCost;
  const saveTravel = e => {
    const v = Math.max(0, Number(e.target.value) || 0);
    S.travelCost = v;
    localStorage.setItem('lango_travel_cost', String(v));
  };
  $('travel-cost').addEventListener('input', saveTravel);
  $('travel-cost').addEventListener('change', saveTravel);
  $('btn-clear-cache').addEventListener('click', () => { clearCache(); toast(t.cleared); });
  bindSwitch($('set-offer-alerts'), localStorage.getItem('lango_offer_alerts') !== '0', v => {
    localStorage.setItem('lango_offer_alerts', v ? '1' : '0');
  });
  $('btn-set-loc-gps').addEventListener('click', () => { closeSheet('settings-sheet'); requestLocation(); });
  $('btn-set-loc-city').addEventListener('click', () => { closeSheet('settings-sheet'); emit('loc:help'); });
  $('btn-set-seller').addEventListener('click', () => { closeSheet('settings-sheet'); $('menu-seller')?.click(); });
  $('btn-set-import').addEventListener('click', () => {
    closeSheet('settings-sheet');
    $('menu-seller')?.click();
    setTimeout(() => emit('wizard:open'), 400);
  });
  on('loc:changed', renderSettings);

  // ratings
  ratingStars = buildStars($('rating-stars'), v => { $('rating-label').textContent = t.ratingLabels[v] || ''; }, 0);
  on('rating:open', openRating);
  $('btn-submit-rating').addEventListener('click', submitRating);

  // location help
  on('loc:help', () => {
    $('city-row').innerHTML = CITIES.map((c, i) => `<button class="chip" data-city="${i}">📍 ${esc(c.name)}</button>`).join('');
    openSheet('loc-sheet');
  });
  $('btn-loc-enable').addEventListener('click', () => { closeSheet('loc-sheet'); requestLocation(); });
  $('city-row').addEventListener('click', e => {
    const b = e.target.closest('[data-city]'); if (!b) return;
    setManualCity(CITIES[+b.dataset.city]);
    closeSheet('loc-sheet');
  });
  $('offline-retry')?.addEventListener('click', () => location.reload());

  // splash
  const endSplash = () => {
    if (splashDone) return;
    splashDone = true;
    $('splash').classList.remove('active');
    showScreen('customer'); setTab('map');
    initMap();
    setTimeout(() => { getMap()?.invalidateSize(true); renderPins(); fitStores(); }, 200);
    initOnboarding();
    if (localStorage.getItem('lango_welcomed_v2')) requestLocation(true);
  };
  let splashDone = false;
  $('splash-skip').addEventListener('click', endSplash);
  $('splash').addEventListener('click', endSplash);
  setTimeout(endSplash, 1400);

  // data — cache-first paint (instant UI from last session), then live updates
  renderCatRow();
  renderStoreList();
  const cached = loadFromCache();
  if (cached?.stores && Object.keys(cached.stores).length) {
    S.stores = cached.stores;
    S.productsCache = cached.products || {};
    renderStoreList(); renderOffers(); renderPins(); fitStores();
    if (cached.isStale) toast(t.staleData, 3500);
  }
  try {
    await Data.init();
  } catch (e) {
    console.error('[DATA INIT]', e);
    const cached = loadFromCache();
    if (cached) {
      S.stores = cached.stores; S.productsCache = cached.products || {};
      renderStoreList(); renderOffers(); renderPins(); fitStores();
      showOfflineBanner();
    } else toast(t.loadErr);
    return;
  }
  let firstLoad = true;
  const handleStores = stores => {
    S.stores = stores;
    saveToCache(stores);
    renderStoreList();
    emit('stores:changed');
    if (firstLoad) {
      firstLoad = false;
      fitStores();
      loadAllProducts().catch(() => {});
      loadRatingsSummaries().catch(() => {});
      renderGroups().catch(() => {});
    }
  };
  Data.onStores(handleStores, () => {
    const cached = loadFromCache();
    if (cached) {
      S.stores = cached.stores; S.productsCache = cached.products || {};
      renderStoreList(); renderOffers(); renderPins(); fitStores();
      showOfflineBanner();
    }
  });
  on('stores:refresh', async () => {
    try { const s = await Data.refreshStores(); if (s && typeof s === 'object') handleStores(s); } catch {}
  });
  if (!navigator.onLine) showOfflineBanner();
  on('auth:changed', renderAccount);
  on('favorites', () => { $('menu-fav-n').textContent = S.favorites.length || ''; });
}

boot().catch(e => console.error('[BOOT]', e));
