// LanGo v2 — app boot: splash, theme, tabs, onboarding+legal disclaimer,
// ratings modal, settings, location help, product requests, PWA, offline handling.
import { S, emit, on, storeThumb } from './state.js';
import { $, $$, esc, safeId, toast, netToast, dismissToasts, timeSince, getUserId, getAlias, starsHTML } from './utils.js';
import { t, setLang, curLang, saveErrText, fmtCur } from './i18n.js';
import { CITIES, DEMO, APP_VERSION, CONTACT_EMAIL } from './config.js';
import { Data, saveToCache, loadFromCache, clearCache, restGet, withTimeout } from './data.js';
import { initSheets, openSheet, closeSheet, showScreen, setTab, buildStars, setBusy, emptyState, bindSwitch, anySheetOpen } from './ui.js';
import { mountCityPicker, cityLabel, loadCities } from './cities.js';
import { initMap, initMapEvents, requestLocation, setManualCity, fitStores, renderPins, getMap, updateLocUI, flyToStore } from './map.js';
import { initStoreEvents, renderStoreList, renderCatRow, renderOffers, loadInitialViewport, loadRatingsSummaries, ensureStore, renderFavorites, openDrawer, renderDrawerProducts, ensureProducts, cachedProducts, loadViewportStores, matchedProductsFor, matchedProductRecords, matchedPriceBase, visibleStoreIds, storeCardHTML } from './stores.js';
import { initCompareEvents, renderBasket, renderWatchlist, syncWatchlistFromServer } from './compare.js';
import { initFeatures20, claimReviewPoint, claimPendingPoints, renderPointsCard } from './features20.js';
import { initAutocomplete } from './autocomplete.js';
import { initCommunityEvents, renderGroups, badgesFor, openGroup } from './community.js';
import { initSellerEvents } from './seller.js';
import { initImageEditor, editImage } from './image-editor.js';
import { icon } from './icons.js';
import { motionEnabled, setMotionEnabled, applyMotionPref, initPressFeedback, staggerIn } from './motion.js';
if (DEMO) window.__lango = { Data, editImage, toast, version: APP_VERSION, get t() { return t; }, S, getMap, openDrawer, renderStoreList, flyToStore, restGet, withTimeout, renderDrawerProducts, ensureProducts, cachedProducts, loadViewportStores, renderGroups, renderAccount, matchedProductsFor, matchedProductRecords, matchedPriceBase, visibleStoreIds, renderOffers, storeCardHTML, state: null, swipe: null, features: null }; // test hook (demo only)
if (DEMO) import('./state.js').then(m => { window.__lango.state = m; });
if (DEMO) import('./match.js').then(m => { window.__lango.match = m; });

/* Founders wall (round 19): public list of founder stores with
   seniority numbers; home strip mirrors it when founders exist. */
async function renderFounders() {
  const founders = await Data.getFounders().catch(() => []);
  const card = f => {
    const cover = storeThumb(f);
    return `<button class="founder-card" data-founder-store="${esc(f.id)}">
      <span class="founder-thumb">${cover ? `<img src="${esc(cover)}" alt="" loading="lazy" decoding="async">` : icon('store')}</span>
      <span class="founder-info"><span class="founder-name">${esc(f.name)}</span>
      <span class="founder-meta">${esc(f.location?.city || '')} · ${esc(t.storeNumber(f.tierRank || 0))}</span></span>
    </button>`;
  };
  const wall = $('founders-wall');
  if (wall) wall.innerHTML = founders.length ? founders.map(card).join('') : `<div class="sheet-sub">${esc(t.noFoundersYet)}</div>`;
  const strip = $('founders-strip');
  if (strip) {
    strip.hidden = !founders.length;
    $('founders-strip-scroll').innerHTML = founders.map(card).join('');
  }
  document.querySelectorAll('[data-founder-store]').forEach(b => b.addEventListener('click', () => {
    closeSheet('settings-sheet');
    ensureStore(b.dataset.founderStore).then(s => { if (s) { flyToStore(b.dataset.founderStore); openDrawer(b.dataset.founderStore); } }).catch(() => {});
  }));
}
/* In-app notifications (round 19): follower offer notifications.
   Newest unread toasts once per visit; the settings list shows all. */
function notifText(n) {
  // Round 20 typed notifications render from structured fields (i18n-safe).
  if (n.type === 'price_drop') return t.notifPriceDrop(n.text || '', fmtCur(n.price, n.currency || 'DZD'), n.storeName || '');
  if (n.type === 'referral') return t.notifReferral(n.storeName || '');
  return `${n.storeName || ''}: ${n.text || ''}`;
}
async function checkNotifications() {
  if (!S.user) return;
  const list = await Data.getMyNotifications().catch(() => []);
  const box = $('notif-list');
  if (box) {
    box.innerHTML = list.length ? list.map(n => `<div class="notif-item${esc(n.read ? '' : ' unread')}">
      <span class="notif-text">${n.type ? esc(notifText(n)) : `<b>${esc(n.storeName || '')}</b> — ${esc(n.text || '')}`}</span>
      <span class="notif-time">${timeSince(n.ts, curLang)}</span>
    </div>`).join('') : `<div class="sheet-sub">${esc(t.noNotifications)}</div>`;
  }
  const unread = list.filter(n => !n.read);
  if (unread.length) {
    toast(notifText(unread[0]), 5000);
    Data.markNotificationsRead().catch(() => {});
  }
}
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
    claimReviewPoint(ratingStoreId); // round 20 points (rules-validated)
    delete S.ratingsCache[ratingStoreId]; // force a fresh summary for the rated store
    loadRatingsSummaries([ratingStoreId]).then(renderStoreList);
  } catch (e) { toast(saveErrText(e)); }
  finally { setBusy(btn, false); }
}

/* ── settings ── */
function renderSettings() {
  const el = $('set-loc-state'); if (!el) return;
  const locText = S.loc.state === 'granted' ? t.locGranted
    : S.loc.state === 'manual' ? t.locManualCity(S.loc.label)
    : (S.loc.state === 'denied' || S.loc.state === 'unavailable') ? t.locDeniedState
    : t.locApproxState;
  el.innerHTML = `${icon('map-pin')} <span>${esc(locText)}</span>`;
  const sw = $('set-offer-alerts');
  if (sw) { const onv = localStorage.getItem('lango_offer_alerts') !== '0'; sw.classList.toggle('on', onv); sw.setAttribute('aria-checked', String(onv)); }
  const ver = $('app-version'); if (ver) ver.textContent = APP_VERSION;
}

/* ── account sheet ──
   Round 25: the header paints synchronously from local state; the
   activity badges (which need every group's posts) load behind it
   with an 8s bound. Before, renderAccount awaited getAllPosts()
   before painting anything — on a stalled transport the account
   header sat on its skeleton forever (Lotfi live, 18 Dec 2026). */
async function renderAccount() {
  const el = $('account-user');
  el.innerHTML = S.user
    ? `<span class="post-avatar">${esc(S.user.email.charAt(0).toUpperCase())}</span>
       <span style="flex:1"><b>${esc(S.user.email)}</b><br><span class="sheet-sub">${t.sellerArea}</span><span id="account-badges"></span></span>`
    : `<span class="post-avatar">${esc(getAlias().charAt(0).toUpperCase())}</span>
       <span style="flex:1"><b>${esc(getAlias())}</b><br><span class="sheet-sub">${t.anonNote}</span><span id="account-badges"></span></span>`;
  $('menu-fav-n').textContent = S.favorites.length || '';
  // Round 26: Admin entry in the account sheet, admin uid only
  // (S.isAdmin resolves via REST-authed admins/<uid> — data.js).
  const adminRow = $('menu-admin');
  if (adminRow) adminRow.hidden = !S.isAdmin;
  // Round 20: contributor points card + sweep newly-accepted claims.
  // Round 26: paint the card immediately; the sweep refreshes it.
  renderPointsCard();
  claimPendingPoints().then(() => renderPointsCard()).catch(() => {});
  try {
    const posts = await withTimeout(Data.getAllPosts(), 8000);
    const b = badgesFor(getUserId(), posts);
    const slot = $('account-badges');
    if (slot && b.length) slot.innerHTML = `<div style="margin-top:5px">${b.map(x => `<span class="user-badge">${esc(x)}</span>`).join(' ')}</div>`;
  } catch { /* badges are decoration — the header already stands */ }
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
let swReg = null;
/* Round 22: persistent update banner. Root cause of the live defect
   (18 Dec 2026): the old offer used toastAction(..., 12000), but
   armToast() in utils.js caps every toast at Math.min(dur, 4000) —
   the «تحديث الآن» prompt vanished in ≤4s and load-time toasts
   overwrote it. The banner is its own DOM element (#update-banner),
   never auto-hides, and stays until the user updates or dismisses.
   Dismissal hides it for the session; visibility/focus re-offer only
   after 10 minutes; the Settings check always re-offers at once.
   A different (newer) worker resets the dismissal. */
let waitingWorker = null;
let updateDismissed = false;
let updateDismissedAt = 0;
let dismissedWorker = null;
const UPDATE_REOFFER_MS = 10 * 60 * 1000;
function showUpdateBanner() { const b = $('update-banner'); if (b) b.hidden = false; }
function hideUpdateBanner() { const b = $('update-banner'); if (b) b.hidden = true; }
function offerUpdate(worker, force = false) {
  if (!worker) return;
  waitingWorker = worker;
  if (worker !== dismissedWorker) { updateDismissed = false; dismissedWorker = null; }
  if (updateDismissed && !force) {
    if (Date.now() - updateDismissedAt < UPDATE_REOFFER_MS) return;
    updateDismissed = false; dismissedWorker = null;
  }
  if (force) { updateDismissed = false; dismissedWorker = null; }
  showUpdateBanner();
}
function dismissUpdate() {
  updateDismissed = true;
  updateDismissedAt = Date.now();
  dismissedWorker = waitingWorker;
  hideUpdateBanner();
}
/* Await an installing worker reaching 'installed' (then it becomes
   the waiting worker). Resolves the worker, or null on 'redundant'
   or timeout — the Settings check then re-reads reg.waiting before
   declaring the app up to date. */
function waitForInstalled(worker, timeoutMs = 20000) {
  return new Promise(resolve => {
    if (!worker) return resolve(null);
    if (worker.state === 'installed') return resolve(worker);
    if (worker.state === 'redundant') return resolve(null);
    const cleanup = () => { clearTimeout(timer); worker.removeEventListener?.('statechange', onState); };
    const onState = () => {
      if (worker.state === 'installed') { cleanup(); resolve(worker); }
      else if (worker.state === 'redundant') { cleanup(); resolve(null); }
    };
    const timer = setTimeout(() => { cleanup(); resolve(worker.state === 'installed' ? worker : null); }, timeoutMs);
    worker.addEventListener('statechange', onState);
  });
}
if (DEMO) window.__lango.pwa = { offerUpdate, dismissUpdate, waitForInstalled, backdateDismissal: ms => { updateDismissedAt -= ms; }, state: () => ({ updateDismissed, updateDismissedAt, hasWaiting: !!waitingWorker, bannerVisible: !$('update-banner')?.hidden }) };
function initPWA() {
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    // Round-14 update flow: the new SW waits; we offer «تحديث الآن»;
    // on controllerchange reload exactly once (sessionStorage guard
    // stops loops; first-install claim never reloads).
    let reloaded = false;
    let hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController) { hadController = true; return; }
      if (reloaded) return; reloaded = true;
      if (sessionStorage.getItem('lango_updating')) { sessionStorage.removeItem('lango_updating'); location.reload(); }
    });
    navigator.serviceWorker.register('sw.js').then(reg => {
      swReg = reg;
      const check = () => reg.update().catch(() => {});
      check();
      document.addEventListener('visibilitychange', () => {
        // Round 22: no blanket dismissal reset — offerUpdate re-offers
        // only when the dismissal is older than 10 minutes.
        if (!document.hidden) { check(); if (reg.waiting) offerUpdate(reg.waiting); }
      });
      addEventListener('focus', () => { check(); if (reg.waiting) offerUpdate(reg.waiting); });
      setInterval(check, 30 * 60 * 1000);
      if (reg.waiting && navigator.serviceWorker.controller) offerUpdate(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const nw = reg.installing; if (!nw) return;
        nw.addEventListener('statechange', () => {
          if (nw.state === 'installed' && navigator.serviceWorker.controller) offerUpdate(nw);
        });
      });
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
  // Round 22 update banner actions. «تحديث الآن» keeps the round-14
  // flow exactly: sessionStorage guard, SKIP_WAITING to the waiting
  // worker, the controllerchange handler above reloads once.
  $('btn-update-now')?.addEventListener('click', () => {
    if (!waitingWorker) return;
    sessionStorage.setItem('lango_updating', '1');
    const btn = $('btn-update-now'); if (btn) btn.disabled = true;
    waitingWorker.postMessage({ type: 'SKIP_WAITING' });
  });
  $('btn-update-dismiss')?.addEventListener('click', dismissUpdate);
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
/* ── Voice search (round 12): Web Speech API; ar-DZ (fallback ar-SA)
   for Arabic UI, fr-FR otherwise. Button stays hidden when the
   browser has no speech recognition. ── */
function initVoiceSearch() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const btn = $('btn-voice-search');
  if (!SR || !btn) return;
  btn.hidden = false;
  const syncVoiceLabel = () => { btn.setAttribute('aria-label', t.voiceSearch); btn.title = t.voiceSearch; };
  syncVoiceLabel();
  on('lang:changed', syncVoiceLabel); // r14: label must follow language switches
  let rec = null, triedFallback = false;
  const start = lang => {
    rec = new SR();
    rec.lang = lang; rec.interimResults = false; rec.maxAlternatives = 1;
    btn.classList.add('listening');
    toast(t.voiceListening, 4000);
    rec.onresult = e => {
      const text = e.results?.[0]?.[0]?.transcript?.trim();
      if (!text) return;
      const input = $('header-search-input');
      input.value = text;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.focus();
    };
    rec.onerror = e => {
      btn.classList.remove('listening');
      if ((e.error === 'language-not-supported' || e.error === 'not-allowed') && !triedFallback && lang === 'ar-DZ') {
        triedFallback = true; start('ar-SA'); return;
      }
      if (e.error !== 'aborted') toast(t.voiceErr);
    };
    rec.onend = () => btn.classList.remove('listening');
    try { rec.start(); } catch { btn.classList.remove('listening'); }
  };
  btn.addEventListener('click', () => {
    if (btn.classList.contains('listening')) { try { rec?.stop(); } catch { /* ignore */ } return; }
    triedFallback = false;
    start(curLang === 'ar' ? 'ar-DZ' : 'fr-FR');
  });
}

async function boot() {
  initTheme();
  applyMotionPref();
  initPressFeedback();
  setLang(curLang);
  initSheets();
  // map is created after the splash ends: Leaflet mis-measures hidden containers
  initMapEvents();
  initStoreEvents();
  initCompareEvents();
  initCommunityEvents();
  initImageEditor();
  initSellerEvents();
  initFeatures20();
  initAutocomplete(); // round 21: live search suggestions
  syncWatchlistFromServer(); // round 20: server price-watch alerts
  initVoiceSearch();
  initPWA();
  initOffline();

  // tabs (tap + Instagram-style horizontal swipe)
  const TABS = ['map', 'stores', 'community', 'account'];
  const currentTab = () => document.querySelector('.pill-btn.active')?.dataset.tab || 'map';
  function goTab(tab, dir = 0) {
    // body[data-tab] drives map-chrome visibility (round 17): on the
    // Stores tab (mobile) the map FABs/zoom/attribution hide so they
    // never float over store cards.
    if (tab !== 'account') document.body.dataset.tab = tab;
    const lp = document.getElementById('layers-pop');
    if (lp && tab !== 'map') lp.hidden = true;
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
  // «ابحث في كل المحلات» from a store drawer: land on the stores view so
  // the global matches (list + fitted map) are what the user sees.
  on('search:global', () => goTab('stores'));
  /* Tab swipe — conflict-free rule (round 20, Lotfi live defect: swipes
     while browsing stores switched tabs / opened the map): a tab swipe
     starts ONLY within 24px of a screen edge (either edge, either
     direction) or on the header / bottom-nav chrome, on EVERY tab —
     never mid-screen. It never starts on a horizontally scrollable
     element (store-card rows, image carousels, chip rows): elements
     marked data-no-swipe and any ancestor that actually scrolls
     horizontally veto the gesture. Vertical scrolling is never
     touched (engagement requires horizontal-dominant movement).
     Sheets keep their own gestures (only the account sheet may be
     swiped away, edge-gated like everything else). Handlers run in
     the CAPTURE phase and, once an edge drag passes the horizontal
     threshold, stop the move from reaching Leaflet — otherwise Leaflet
     swallows the drag as a pan (live defect: wrap from Map failed).
     RTL mirrors the direction (Arabic: swipe right = next tab). Navigation
     WRAPS: past the last tab comes the first and vice versa, so both
     directions always work — including from the account sheet (horizontal
     swipe closes it and moves on). A completed drag suppresses the click
     that follows it, so dragging over a card never opens the card. */
  const SWIPE_EDGE = 24;
  let swipeStart = null;
  let suppressClickUntil = 0;
  // Round 20: any real horizontal drag (even a vetoed/mid-screen one
  // that must NOT switch tabs) still suppresses its trailing click —
  // dragging across a card is not a tap on it.
  let dragStart = null, dragSuppressed = false;
  const atEdge = x => x <= SWIPE_EDGE || x >= innerWidth - SWIPE_EDGE;
  /* True when the gesture starts on (or inside) an element that owns
     horizontal movement: explicit data-no-swipe markers, form fields,
     or any ancestor that is actually horizontally scrollable right
     now (scrollWidth beyond clientWidth with overflow-x auto/scroll).
     The map container is excluded — Leaflet pans are protected by the
     edge rule, not by this veto. */
  function swipeVetoed(target, edgeStart = false) {
    if (!target?.closest) return true;
    if (target.closest('[data-no-swipe], input, textarea, select')) return true;
    // Round 26: an edge start switches tabs even over a horizontal
    // scroller (the compact deals strip now sits in the edge band) —
    // same rule as the map: edge gestures belong to tab switching,
    // mid-screen drags belong to the scroller.
    if (edgeStart) return false;
    let el = target;
    while (el && el !== document.body) {
      if (el.id === 'map') break;
      if (el.scrollWidth > el.clientWidth + 4) {
        const ox = getComputedStyle(el).overflowX;
        if (ox === 'auto' || ox === 'scroll') return true;
      }
      el = el.parentElement;
    }
    return false;
  }
  function beginSwipe(x, y, target) {
    // Synthetic/document-level events carry no element target — resolve
    // the real element under the finger so vetoes see the true surface.
    if (!target?.closest) target = document.elementFromPoint(x, y) || document.body;
    dragStart = { x, y }; dragSuppressed = false;
    const accountOpen = document.getElementById('account-sheet')?.classList.contains('open');
    if (anySheetOpen() && !accountOpen) { swipeStart = null; return; }
    const scr = document.querySelector('.screen.active')?.id;
    if (!['customer', 'community'].includes(scr)) { swipeStart = null; return; }
    const fromChrome = !!target?.closest?.('.float-header, #pill-nav');
    if (!fromChrome && !atEdge(x)) { swipeStart = null; return; } // mid-screen drags belong to content
    if (swipeVetoed(target, atEdge(x))) { swipeStart = null; return; }
    swipeStart = {
      x, y, time: Date.now(),
      tab: accountOpen ? 'account' : currentTab(),
      fromAccount: accountOpen,
      fromChrome,
      engaged: false
    };
  }
  function trackSwipeMove(x, y, e) {
    if (dragStart && !dragSuppressed) {
      const ddx = x - dragStart.x, ddy = y - dragStart.y;
      if (Math.abs(ddx) > 40 && Math.abs(ddx) > Math.abs(ddy) * 1.6) {
        dragSuppressed = true;
        suppressClickUntil = Date.now() + 600;
      }
    }
    if (!swipeStart || swipeStart.engaged) return;
    const dx = x - swipeStart.x, dy = y - swipeStart.y;
    if (Math.abs(dx) > 14 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      swipeStart.engaged = true; // this drag is a tab swipe, not a pan/scroll
      e.preventDefault();
      e.stopPropagation(); // keep Leaflet / scrollers from claiming the drag
    }
  }
  function endSwipe(x, y) {
    dragStart = null;
    if (!swipeStart) return;
    const dx = x - swipeStart.x, dy = y - swipeStart.y;
    const dt = Date.now() - swipeStart.time;
    const { x: startX, tab: fromTab, fromAccount, fromChrome } = swipeStart;
    swipeStart = null;
    if (dt > 600 || Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.6) return;
    suppressClickUntil = Date.now() + 600; // the drag's trailing click must not activate anything
    if (!fromChrome && !atEdge(startX)) return; // content gestures win; BOTH edges switch
    const rtl = document.documentElement.dir === 'rtl' || getComputedStyle(document.body).direction === 'rtl';
    const dir = (dx < 0 ? 1 : -1) * (rtl ? -1 : 1); // +1 = next tab
    const idx = (TABS.indexOf(fromTab) + dir + TABS.length) % TABS.length; // wrap-around
    if (fromAccount) closeSheet('account-sheet');
    goTab(TABS[idx], dir);
  }
  // Swallow the synthetic click that follows a completed swipe drag.
  document.addEventListener('click', e => {
    if (Date.now() < suppressClickUntil) {
      suppressClickUntil = 0;
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);
  document.addEventListener('touchstart', e => {
    const t0 = e.touches[0];
    beginSwipe(t0.clientX, t0.clientY, e.target);
  }, { capture: true, passive: true });
  document.addEventListener('touchmove', e => {
    const t0 = e.touches[0];
    trackSwipeMove(t0.clientX, t0.clientY, e);
  }, { capture: true, passive: false });
  document.addEventListener('touchend', e => {
    const t0 = e.changedTouches[0];
    endSwipe(t0.clientX, t0.clientY);
  }, { capture: true, passive: true });
  /* Desktop mouse/pen drags: same swipe via Pointer Events (touch keeps
     the touch handlers above). Capture-phase so edge starts on the map
     are seen before Leaflet claims them; drags may start on buttons and
     chrome (header / bottom nav) — a plain click still works because
     only a real drag suppresses the trailing click. Text inputs and
     selects keep their native behavior. */
  let mouseSwipe = null;
  let pointerDrag = null; // round 20: click suppression for ANY mouse drag
  document.addEventListener('pointerdown', e => {
    if (e.pointerType === 'touch' || e.button !== 0) return;
    pointerDrag = { id: e.pointerId, x: e.clientX, y: e.clientY, suppressed: false };
    if (e.target.closest('input, textarea, select, [data-no-swipe]')) { mouseSwipe = null; return; }
    beginSwipe(e.clientX, e.clientY, e.target);
    if (!swipeStart) { mouseSwipe = null; return; }
    mouseSwipe = { id: e.pointerId, x: e.clientX, y: e.clientY, dragging: false };
  }, true);
  document.addEventListener('pointermove', e => {
    if (pointerDrag && e.pointerId === pointerDrag.id && !pointerDrag.suppressed) {
      const pdx = e.clientX - pointerDrag.x, pdy = e.clientY - pointerDrag.y;
      if (Math.abs(pdx) > 40 && Math.abs(pdx) > Math.abs(pdy) * 1.6) {
        pointerDrag.suppressed = true;
        suppressClickUntil = Date.now() + 600;
      }
    }
    if (!mouseSwipe || e.pointerId !== mouseSwipe.id) return;
    trackSwipeMove(e.clientX, e.clientY, e);
    const dx = e.clientX - mouseSwipe.x, dy = e.clientY - mouseSwipe.y;
    if (!mouseSwipe.dragging && Math.hypot(dx, dy) > 8) {
      mouseSwipe.dragging = true;
      document.body.classList.add('tab-swiping'); // CSS: user-select none while dragging
      window.getSelection?.()?.removeAllRanges();
    }
    if (mouseSwipe.dragging) e.preventDefault();
  }, true);
  const endMouseSwipe = e => {
    if (pointerDrag && e.pointerId === pointerDrag.id) pointerDrag = null;
    if (!mouseSwipe || e.pointerId !== mouseSwipe.id) return;
    const wasDragging = mouseSwipe.dragging;
    mouseSwipe = null;
    document.body.classList.remove('tab-swiping');
    if (wasDragging) endSwipe(e.clientX, e.clientY);
    else swipeStart = null;
  };
  document.addEventListener('pointerup', endMouseSwipe, true);
  document.addEventListener('pointercancel', endMouseSwipe, true);
  if (DEMO) window.__lango.swipe = { beginSwipe, trackSwipeMove, endSwipe, atEdge, swipeVetoed, currentTab, goTab, SWIPE_EDGE };
  $('menu-favs').addEventListener('click', () => { closeSheet('account-sheet'); renderFavorites(); openSheet('fav-sheet'); });
  $('menu-admin')?.addEventListener('click', () => { closeSheet('account-sheet'); emit('admin:open'); });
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
    dismissToasts(); // r14: no previous-language toast survives the switch
    updateLocUI();
    renderSettings(); // r14: settings location status re-renders immediately
    if (!$('offline-banner').hidden) showOfflineBanner();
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
  $('btn-check-updates')?.addEventListener('click', async () => {
    if (!swReg) { toast(t.upToDate); return; }
    toast(t.updateChecking);
    try {
      await swReg.update();
      // Round 22: a manual check always re-offers at once (force
      // resets any dismissal). While a worker is installing, await
      // its transition to 'installed' (20s cap) and then offer the
      // banner — the old handler showed nothing in that state, so
      // the user saw the old version with no prompt and no feedback.
      // «أنت على أحدث إصدار» only when nothing is waiting/installing
      // after the check completes.
      if (swReg.waiting) { offerUpdate(swReg.waiting, true); return; }
      if (swReg.installing) {
        const w = await waitForInstalled(swReg.installing);
        if (w) { offerUpdate(w, true); return; }
        if (swReg.waiting) { offerUpdate(swReg.waiting, true); return; }
      }
      toast(t.upToDate);
    } catch { toast(t.upToDate); }
  });
  bindSwitch($('set-offer-alerts'), localStorage.getItem('lango_offer_alerts') !== '0', v => {
    localStorage.setItem('lango_offer_alerts', v ? '1' : '0');
  });
  bindSwitch($('set-motion'), motionEnabled(), v => setMotionEnabled(v));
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

  // splash (r32 opening droplet, js/splash.js): ~1.8s, tap/skip anytime,
  // timer reveal — never animationend. The site goes live underneath
  // first, then the droplet expands/fades over it (rAF, works at animation
  // scale ×0); a timer removes the splash regardless, and
  // .splash-leaving drops pointer events at once so use is never
  // blocked during the fade.
  const endSplash = () => {
    if (splashDone) return;
    splashDone = true;
    const splashEl = $('splash');
    const splashWasActive = splashEl.classList.contains('active');
    document.body.dataset.tab = 'map';
    showScreen('customer'); setTab('map');
    if (splashWasActive) {
      splashEl.classList.add('active');
      window.LanGoSplash?.leave();
      setTimeout(() => {
        splashEl.classList.remove('active', 'splash-leaving');
        splashEl.style.opacity = '';
      }, 340);
    }
    initMap();
    setTimeout(() => { getMap()?.invalidateSize(true); renderPins(); }, 200);
    initOnboarding();
    if (localStorage.getItem('lango_welcomed_v2')) requestLocation(true);
    // Group deep link (#group/<gid>) — how private groups are reached to request joining
    const gm = location.hash.match(/^#group\/(.+)$/);
    if (gm && safeId(decodeURIComponent(gm[1]))) openGroup(decodeURIComponent(gm[1]));
    // Store deep link (#store/<id>) — target of the printed store QR.
    // The store may be outside the loaded regions: fetch it by id.
    const sm = location.hash.match(/^#store\/(.+)$/);
    if (sm && safeId(decodeURIComponent(sm[1]))) {
      const sid = decodeURIComponent(sm[1]);
      ensureStore(sid).then(s => { if (s) { flyToStore(sid); openDrawer(sid); } }).catch(() => {});
    }
    // Founders wall deep link (#founders).
    if (location.hash === '#founders') {
      openSheet('settings-sheet');
      setTimeout(() => $('founders-wall')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 350);
    }
  };
  let splashDone = false;
  window.__langoSplashReady = true; // splash.js failsafe stands down
  // no skip button/bar (Lotfi: they break the glow) — tap anywhere skips
  $('splash').addEventListener('click', endSplash);
  setTimeout(endSplash, 1800);

  // data — cache-first paint (instant UI from last session), then
  // viewport loading (round 17): stores load per map region, never as
  // one whole-tree download.
  renderCatRow();
  renderStoreList();
  const cached = loadFromCache();
  if (cached?.stores && Object.keys(cached.stores).length) {
    S.stores = cached.stores;
    S.productsCache = cached.products || {};
    for (const sid of Object.keys(S.productsCache)) S.productsLoadedFor.add(sid);
    renderStoreList(); renderOffers(); renderPins();
    if (cached.isStale) toast(t.staleData, 3500);
  }
  try {
    await Data.init();
  } catch (e) {
    console.error('[DATA INIT]', e);
    const cached = loadFromCache();
    if (cached) {
      S.stores = cached.stores; S.productsCache = cached.products || {};
      for (const sid of Object.keys(S.productsCache)) S.productsLoadedFor.add(sid);
      renderStoreList(); renderOffers(); renderPins(); fitStores();
      showOfflineBanner();
    } else toast(t.loadErr);
    return;
  }
  // Initial region load once the map exists (map:ready may have fired
  // before Data.init resolved — handle both orders).
  let initialLoaded = false;
  const startInitialLoad = () => {
    if (initialLoaded || !getMap()) return;
    initialLoaded = true;
    loadInitialViewport().catch(() => {});
    renderGroups().catch(() => {});
  };
  on('map:ready', startInitialLoad);
  startInitialLoad();
  renderFounders().catch(() => {});
  { const b = $('btn-contact');
    const setContact = email => { if (!b || !email) return; b.href = 'mailto:' + email; b.hidden = false;
      const shown = $('contact-email-shown'); if (shown) shown.textContent = email; };
    setContact(CONTACT_EMAIL);
    Data.getContactEmail().then(setContact).catch(() => {});
    if (b) b.addEventListener('click', async e => {
      // PC browsers often have no mailto handler: click did nothing
      // (Lotfi, 27 Dec 2026). On fine-pointer devices copy+show the
      // address instead; phones keep the direct mailto open.
      const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
      if (coarse) return;
      e.preventDefault();
      const email = (b.href || '').replace(/^mailto:/, '') || CONTACT_EMAIL;
      try { await navigator.clipboard.writeText(email); }
      catch { try { const ta = document.createElement('textarea'); ta.value = email;
        ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.appendChild(ta);
        ta.select(); document.execCommand('copy'); ta.remove(); } catch { /* toast shows it */ } }
      toast(t.contactCopied ? t.contactCopied(email) : email, 5000);
    }); }
  checkNotifications().catch(() => {});
  on('auth:changed', () => checkNotifications().catch(() => {}));
  if (!navigator.onLine) showOfflineBanner();
  on('auth:changed', renderAccount);
  on('favorites', () => { $('menu-fav-n').textContent = S.favorites.length || ''; });
}

boot().catch(e => console.error('[BOOT]', e));
