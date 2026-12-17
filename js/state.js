// LanGo v2 — shared state + tiny event bus
import { FALLBACK_POS, DEFAULT_TRAVEL_COST } from './config.js';

export const S = {
  stores: {},            // id -> store (loaded regions only — round 17 viewport loading)
  productsCache: {},     // storeId -> {pid: product}
  productsLoadedFor: new Set(), // storeIds whose products were fetched (per-store, on demand)
  viewportBounds: null,  // padded map bounds {south,north,west,east} — list/counts/pins scope
  loadedCells: new Map(), // geohash cell → fetched-at ms (45s revalidation, round 17)
  searchExtraIds: new Set(), // stores pulled in by server product-index widening during search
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
  filters: { q: '', cat: 'all', subcat: '', openOnly: false, offersOnly: false, inStockOnly: false, delivery: false, cod: false, radius: 0, minPrice: 0, maxPrice: 0, sort: 'nearest' },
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

export function saveFavorites() { localStorage.setItem('lango_favorites', JSON.stringify(S.favorites)); emit('favorites'); }
export function saveBasket() { localStorage.setItem('lango_basket', JSON.stringify(S.basket)); emit('basket'); }
export function saveWatchlist() { localStorage.setItem('lango_watchlist', JSON.stringify(S.watchlist)); emit('watchlist'); }
