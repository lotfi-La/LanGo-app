// LanGo v2 — shared state + tiny event bus
import { FALLBACK_POS, DEFAULT_TRAVEL_COST, CURRENCIES, BASE_CURRENCY, TIER_ACTIVE_MS, FOUNDER_MS, VIP_MS, AI_QUOTAS } from './config.js';
import { safeImg } from './utils.js';

export const S = {
  stores: {},            // id -> store (loaded regions only — round 17 viewport loading)
  productsCache: {},     // storeId -> {pid: product}
  productsLoadedFor: new Set(), // storeIds whose products were fetched (per-store, on demand)
  viewportBounds: null,  // padded map bounds {south,north,west,east} — list/counts/pins scope
  loadedCells: new Map(), // geohash cell → fetched-at ms (45s revalidation, round 17)
  searchExtraIds: new Set(), // stores pulled in by server product-index widening during search
  confirmedStores: new Set(), // storeIds the server returned THIS session (round 26: cache paint alone never proves a store still exists)
  searchMatchPid: new Map(), // storeId -> pid verified as the global-search match (round 26 drawer highlight)
  viewportLoading: false,
  ratingsCache: {},      // storeId -> {avg, count}
  user: null,
  isAdmin: false,        // resolved async after sign-in from RTDB admins/<uid> (Data.isAdmin)
  // location: state = 'unknown' | 'granted' | 'denied' | 'manual' | 'unavailable'
  loc: { state: 'unknown', lat: FALLBACK_POS.lat, lng: FALLBACK_POS.lng, label: FALLBACK_POS.label, accuracy: null },
  selectedStoreId: null,
  drawerStoreId: null,
  drawerProducts: {},
  drawerCat: 'all', drawerOffersOnly: false,
  // single filter state (audit fix: v1 had two divergent filter sheets)
  filters: { q: '', cat: 'all', subcat: '', openOnly: false, offersOnly: false, inStockOnly: false, pricedOnly: false, delivery: false, cod: false, radius: 0, minPrice: 0, maxPrice: 0, sort: 'nearest' },
  compPricedOnly: true,  // comparison view defaults to priced-only (round 19)
  suggestions: {},       // storeId -> {sugId: suggestion} (merchant inbox cache)
  myFollows: [],         // storeIds the user follows (round 19)
  travelCost: Number(localStorage.getItem('lango_travel_cost')) || DEFAULT_TRAVEL_COST,
  favorites: JSON.parse(localStorage.getItem('lango_favorites') || '[]'),
  basket: JSON.parse(localStorage.getItem('lango_basket') || '[]'),       // [{name, qty}]
  watchlist: JSON.parse(localStorage.getItem('lango_watchlist') || '[]'), // [{storeId, productId, name, target, lastPrice}]
  compSort: 'price', compResults: [],
  currentGroupId: null,
  groups: {},            // gid -> group (official seeds merged with user-created)
  myGroups: new Set(),   // gids the current user joined or owns
  commTab: 'explore',    // 'mine' | 'explore'
  postsShown: 0,         // pagination cursor for current group
  offerAlertsSeen: JSON.parse(localStorage.getItem('lango_offer_seen') || '{}'),
  confirmations: {},     // storeId -> {pid: {uidDay: ts}} (verified-merchant counts)
  openReports: {},       // storeId -> {pid: openCount} (under-review badges)
  selectedSellerStoreId: null,
  online: navigator.onLine
};

const listeners = {};
export const on = (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); };
export const emit = (ev, data) => (listeners[ev] || []).forEach(fn => { try { fn(data); } catch (e) { console.error('[bus]', ev, e); } });

export function parseTimeMins(str) {
  if (!str) return null;
  const [h, m] = str.split(':').map(Number);
  return h * 60 + (m || 0);
}
export function storeIsOpen(s) {
  if (!s) return false;
  if (s.status_mode === '24h') return true;
  if (s.status_mode !== 'auto') return !!s.is_open;
  const op = parseTimeMins(s.opening_time), cl = parseTimeMins(s.closing_time);
  if (op === null || cl === null) return !!s.is_open;
  const now = new Date(), cur = now.getHours() * 60 + now.getMinutes();
  return op <= cl ? cur >= op && cur < cl : cur >= op || cur < cl;
}
export const effPrice = p => (p.offer_price != null && p.offer_price < p.price) ? p.offer_price : p.price;
export const hasOffer = p => p.offer_price != null && p.offer_price < p.price && p.price > 0;
export const discountPct = p => hasOffer(p) ? Math.round((1 - p.offer_price / p.price) * 100) : 0;

/* ── Round 19: price-optional policy ──
   Priced = visible price > 0. Unpriced = no price entered (price
   null/0, hide_price off) — saving never blocks on price; unpriced
   products stay discoverable but never enter comparison/cheapest.
   hide_price stays the merchant's explicit «اتصل للسعر» choice. */
export const isPriced = p => !!p && !p.hide_price && Number(effPrice(p)) > 0;
export const isUnpriced = p => !!p && !p.hide_price && !(Number(effPrice(p)) > 0);
export const isNegotiableCat = cat => cat === 'cars' || cat === 'services';

/* ── Round 19: per-store currency ── */
export const storeCurrency = s => (s?.currency && CURRENCIES[s.currency]) ? s.currency : BASE_CURRENCY;
export const priceInBase = (p, store) => {
  const v = effPrice(p);
  return v == null || isNaN(v) ? null : Number(v) * (CURRENCIES[storeCurrency(store)]?.rate ?? 1);
};

/* ── Round 19: photo split thumbnails ──
   Records carry only a thumb; full photos load from the photos node
   on demand. Legacy inline photos still render via the fallback. */
export const storeThumb = s => safeImg(s?.photoThumb) || safeImg(s?.cover_image_url);
export const prodThumb = p => safeImg(p?.image_thumb) || safeImg(p?.image_url);

/* ── Round 19: VIP tiers ──
   tier: 'founder' (rank ≤100, 2y) | 'vip' (rank ≤3000, 1y). Legacy
   isVip/founder flags map onto tiers. Benefits run while the tier
   is unexpired AND the store updated a price within 30 days;
   inactive stores freeze (badge greyed) until the next price update. */
export function tierOf(s) {
  if (!s || s.testStore) return null;
  if (s.tier === 'founder' || s.tier === 'vip') return s.tier;
  if (s.founder) return 'founder';
  if (s.isVip) return 'vip';
  return null;
}
export function tierUntil(s) {
  if (s?.tierUntil) return s.tierUntil;
  const tier = tierOf(s);
  if (!tier) return 0;
  return (s.created_at || 0) + (tier === 'founder' ? FOUNDER_MS : VIP_MS);
}
export function tierState(s, now = Date.now()) {
  const tier = tierOf(s);
  if (!tier) return 'none';
  if (now >= tierUntil(s)) return 'expired';
  const last = s.lastPriceUpdateAt || s.created_at || 0;
  return now - last <= TIER_ACTIVE_MS ? 'active' : 'frozen';
}
export const tierActive = s => tierState(s) === 'active';
export const tierRankOrder = s => { const t = tierOf(s); return tierActive(s) ? (t === 'founder' ? 0 : t === 'vip' ? 1 : 2) : 2; };
/* Feature flags: founders get founder-tier features first, VIP the
   vip-tier ones. Values: minimum active tier ('founder'|'vip'). */
export const FEATURE_TIERS = { 'analytics-full': 'founder', 'analytics-basic': 'vip', 'offers-strip': 'vip' };
export function hasFeature(s, name) {
  const need = FEATURE_TIERS[name];
  if (!need || !tierActive(s)) return false;
  return need === 'vip' || tierOf(s) === 'founder';
}
/* AI quota tier for a merchant = best active tier across their stores. */
export function merchantTier(stores) {
  let best = null;
  for (const s of Object.values(stores || {})) {
    if (!tierActive(s)) continue;
    const t = tierOf(s);
    if (t === 'founder') return 'founder';
    if (t === 'vip') best = 'vip';
  }
  return best;
}
export const aiQuotaFor = stores => AI_QUOTAS[merchantTier(stores)] || AI_QUOTAS.free;
/* Current quota month (Africa/Algiers) as yyyymm + reset date label. */
export function quotaMonth(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Algiers', year: 'numeric', month: '2-digit' }).formatToParts(now);
  const y = parts.find(p => p.type === 'year').value, m = parts.find(p => p.type === 'month').value;
  return `${y}${m}`;
}
export function quotaResetLabel(lang = 'ar', now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Algiers', year: 'numeric', month: '2-digit' }).formatToParts(now);
  let y = Number(parts.find(p => p.type === 'year').value), m = Number(parts.find(p => p.type === 'month').value) + 1;
  if (m > 12) { m = 1; y++; }
  const d = new Date(Date.UTC(y, m - 1, 1));
  return d.toLocaleDateString(lang === 'ar' ? 'ar-DZ' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

export function saveFavorites() { localStorage.setItem('lango_favorites', JSON.stringify(S.favorites)); emit('favorites'); }
export function saveBasket() { localStorage.setItem('lango_basket', JSON.stringify(S.basket)); emit('basket'); }
export function saveWatchlist() { localStorage.setItem('lango_watchlist', JSON.stringify(S.watchlist)); emit('watchlist'); }
