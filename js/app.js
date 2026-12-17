// LanGo v2 — app boot: splash, theme, tabs, onboarding+legal disclaimer,
// ratings modal, settings, location help, product requests, PWA, offline handling.
import { S, emit, on } from './state.js';
import { $, $$, esc, toast, netToast, timeSince, getUserId, getAlias, starsHTML } from './utils.js';
import { t, setLang, curLang, saveErrText } from './i18n.js';
import { CITIES, DEMO } from './config.js';
import { Data, saveToCache, loadFromCache, clearCache } from './data.js';
import { initSheets, openSheet, closeSheet, showScreen, setTab, buildStars, setBusy, emptyState, bindSwitch, anySheetOpen } from './ui.js';
import { mountCityPicker, cityLabel, loadCities } from './cities.js';
import { initMap, initMapEvents, requestLocation, setManualCity, fitStores, renderPins, getMap, updateLocUI } from './map.js';
import { initStoreEvents, renderStoreList, renderCatRow, renderOffers, loadAllProducts, loadRatingsSummaries, renderFavorites } from './stores.js';
import { initCompareEvents, renderBasket, renderWatchlist } from './compare.js';
import { initCommunityEvents, renderGroups, badgesFor, openGroup } from './community.js';
import { initSellerEvents } from './seller.js';
import { initImageEditor, editImage } from './image-editor.js';
if (DEMO) window.__lango = { Data, editImage }; // test hook (demo only)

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
    const uid = Data.authUid() || getUserId(); // ratings are keyed by auth uid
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
  } catch (e) { toast(saveErrText(e)); }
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
let reqCity = null;
async function submitRequest() {
  const product = $('req-product').value.trim();
  if (!product) { toast(t.reqErr); return; }
  const btn = $('btn-request-submit');
  setBusy(btn, true, t.saving);
  try {
    await Data.addRequest({ product, city: reqCity ? (curLang === 'ar' && reqCity.ar ? reqCity.ar : reqCity.name) : '', note: $('req-note').value.trim(), alias: getAlias(), userId: getUserId(), ts: Date.now() });
    closeSheet('request-sheet');
    toast(t.reqSent);
  } catch (e) { toast(saveErrText(e)); }
  finally { setBusy(btn, false); }
}

/* ── PWA ── */
let installPrompt = null;
function initPWA() {
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    // Update flow: a new SW version activates immediately (skipWaiting +
    // clients.claim in sw.js) and the page reloads once so phones never
    // stay stuck on cached JS after a fix ships. The first-install claim
    // must NOT reload (the page already runs fresh code, and reloading on
    // first claim can loop on browsers that start uncontrolled).
    let reloaded = false;
    let hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController) { hadController = true; return; }
      if (reloaded) return; reloaded = true; location.reload();
    });
    navigator.serviceWorker.register('sw.js').then(reg => {
      reg.update().catch(() => {});
      document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
    }).catch(e => console.warn('[SW]', e));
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
  initImageEditor();
  initSellerEvents();
  initPWA();
  initOffline();

  // tabs (tap + Instagram-style horizontal swipe)
  const TABS = ['map', 'stores', 'community', 'account'];
  const currentTab = () => document.querySelector('.pill-btn.active')?.dataset.tab || 'map';
  function goTab(tab, dir = 0) {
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
      return;
    }
    if (dir !== 0) {
      const scr = document.querySelector('.screen.active');
      if (scr) {
        scr.classList.remove('tab-anim-next', 'tab-anim-prev');
        void scr.offsetWidth; // restart animation
        scr.classList.add(dir > 0 ? 'tab-anim-next' : 'tab-anim-prev');
        scr.addEventListener('animationend', () => scr.classList.remove('tab-anim-next', 'tab-anim-prev'), { once: true });
      }
    }
  }
  $('pill-nav').addEventListener('click', e => {
    const btn = e.target.closest('[data-tab]'); if (!btn) return;
    goTab(btn.dataset.tab);
  });
  /* Tab swipe — conflict-free rule: horizontal tab swipes apply ONLY when no
     sheet is open (sheets keep their vertical drag/expand gestures), only on
     the customer/community screens, and on the Map tab only from a 24px
     screen-edge start so map panning is never hijacked. RTL mirrors the
     direction (Arabic: swipe right = next tab). Navigation WRAPS: past the
     last tab comes the first and vice versa, so both directions always
     work — including from the account sheet (horizontal swipe closes it
     and moves on) and from either map edge. */
  let swipeStart = null;
  function beginSwipe(x, y) {
    const accountOpen = document.getElementById('account-sheet')?.classList.contains('open');
    if (anySheetOpen() && !accountOpen) { swipeStart = null; return; }
    const scr = document.querySelector('.screen.active')?.id;
    if (!['customer', 'community'].includes(scr)) { swipeStart = null; return; }
    swipeStart = { x, y, time: Date.now(), tab: accountOpen ? 'account' : currentTab(), fromAccount: accountOpen };
  }
  function endSwipe(x, y) {
    if (!swipeStart) return;
    const dx = x - swipeStart.x, dy = y - swipeStart.y;
    const dt = Date.now() - swipeStart.time;
    const startX = swipeStart.x, fromTab = swipeStart.tab, fromAccount = swipeStart.fromAccount;
    swipeStart = null;
    if (dt > 600 || Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.6) return;
    if (fromTab === 'map') {
      const edge = 24;
      if (startX > edge && startX < innerWidth - edge) return; // map panning wins; BOTH edges switch
    }
    const rtl = document.documentElement.dir === 'rtl' || getComputedStyle(document.body).direction === 'rtl';
    const dir = (dx < 0 ? 1 : -1) * (rtl ? -1 : 1); // +1 = next tab
    const idx = (TABS.indexOf(fromTab) + dir + TABS.length) % TABS.length; // wrap-around
    if (fromAccount) closeSheet('account-sheet');
    goTab(TABS[idx], dir);
  }
  document.addEventListener('touchstart', e => {
    const t0 = e.touches[0];
    beginSwipe(t0.clientX, t0.clientY);
  }, { passive: true });
  document.addEventListener('touchend', e => {
    const t0 = e.changedTouches[0];
    endSwipe(t0.clientX, t0.clientY);
  }, { passive: true });
  /* Desktop mouse/pen drags: same swipe via Pointer Events (touch keeps
     the touch handlers above). Capture the pointer, suppress text
     selection while dragging, and ignore drags that start on interactive
     controls so clicks/inputs keep working. */
  let mouseSwipe = null;
  document.addEventListener('pointerdown', e => {
    if (e.pointerType === 'touch' || e.button !== 0) return;
    if (e.target.closest('input, textarea, select, button, a, label, [data-no-swipe]')) { mouseSwipe = null; return; }
    // On the map, mouse drags pan — only edge starts may become tab swipes.
    if (e.target.closest('.leaflet-container') && e.clientX > 24 && e.clientX < innerWidth - 24) { mouseSwipe = null; return; }
    beginSwipe(e.clientX, e.clientY);
    if (!swipeStart) { mouseSwipe = null; return; }
    mouseSwipe = { id: e.pointerId, x: e.clientX, y: e.clientY, dragging: false };
    try { e.target.setPointerCapture?.(e.pointerId); } catch { /* synthetic pointer */ }
  });
  document.addEventListener('pointermove', e => {
    if (!mouseSwipe || e.pointerId !== mouseSwipe.id) return;
    const dx = e.clientX - mouseSwipe.x, dy = e.clientY - mouseSwipe.y;
    if (!mouseSwipe.dragging && Math.hypot(dx, dy) > 8) {
      mouseSwipe.dragging = true;
      document.body.classList.add('tab-swiping'); // CSS: user-select none while dragging
      window.getSelection?.()?.removeAllRanges();
    }
    if (mouseSwipe.dragging) e.preventDefault();
  });
  const endMouseSwipe = e => {
    if (!mouseSwipe || e.pointerId !== mouseSwipe.id) return;
    const wasDragging = mouseSwipe.dragging;
    mouseSwipe = null;
    document.body.classList.remove('tab-swiping');
    if (wasDragging) endSwipe(e.clientX, e.clientY);
    else swipeStart = null;
  };
  document.addEventListener('pointerup', endMouseSwipe);
  document.addEventListener('pointercancel', endMouseSwipe);
  $('menu-favs').addEventListener('click', () => { closeSheet('account-sheet'); renderFavorites(); openSheet('fav-sheet'); });
  $('menu-settings').addEventListener('click', () => { closeSheet('account-sheet'); renderSettings(); openSheet('settings-sheet'); });
  $('btn-settings').addEventListener('click', () => { renderSettings(); openSheet('settings-sheet'); });
  $('menu-request').addEventListener('click', () => {
    closeSheet('account-sheet');
    reqCity = null; $('req-city-chosen').textContent = '';
    mountCityPicker($('req-city-picker'), {
      gps: S.loc?.lat ? { lat: S.loc.lat, lng: S.loc.lng } : null,
      onPick: c => { reqCity = c; const { main, sub } = cityLabel(c); $('req-city-chosen').textContent = t.cityChosen(main + (sub ? ` · ${sub}` : '')); }
    });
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
    mountCityPicker($('loc-city-picker'), {
      gps: S.loc?.lat ? { lat: S.loc.lat, lng: S.loc.lng } : null,
      onPick: c => {
        if (c.lat != null && c.lng != null) setManualCity({ name: curLang === 'ar' && c.ar ? c.ar : c.name, lat: c.lat, lng: c.lng });
        closeSheet('loc-sheet');
      }
    });
    openSheet('loc-sheet');
  });
  $('btn-loc-enable').addEventListener('click', () => { closeSheet('loc-sheet'); requestLocation(); });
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
    // Group deep link (#group/<gid>) — how private groups are reached to request joining
    const gm = location.hash.match(/^#group\/(.+)$/);
    if (gm) openGroup(decodeURIComponent(gm[1]));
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
