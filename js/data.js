// LanGo v2 — data layer (Firebase RTDB, same schema as v1 + additive nodes:
// price_history/, reports/, views/ — v1 ignores unknown nodes, so both can coexist.
// Demo mode (?demo=1) uses a local seeded dataset and never touches production.)
import { FIREBASE_CONFIG, DEMO, CACHE_KEY, CACHE_TTL, CURRENCY_BY_COUNTRY, TEST_OWNER_UID, FOUNDER_LIMIT, VIP_LIMIT, FOUNDER_MS, VIP_MS, OFFER_INTERVAL_MS } from './config.js';
import { geohashEncode, boundsContain, normSearch, calcDist, makeThumb, isDataUrl } from './utils.js';
import { searchPrefixes, rankMatches } from './match.js';
import { fetchNearestStores } from './geo-fetch.js';
import { tierOf, tierActive, storeCurrency, quotaMonth } from './state.js';

/* Round 17 — viewport loading. The client NEVER reads the whole stores
   or products tree: stores load by geohash-prefix cells covering the
   padded map viewport (each query limitToFirst-bounded, merged cap 500),
   products load per store on demand, and global product search widens
   through the product_index prefix query instead of a full download.
   Legacy stores saved before geohash existed are covered by a bounded
   latitude-band fallback query (orderByChild('location/lat')) merged
   into the same result; every store save now writes its geohash, so
   the fallback naturally empties as merchants re-save. */
export const VIEWPORT_STORE_CAP = 500;
const productIndexEntry = (storeId, pid, data, currency) => ({
  name_lc: normSearch(data.name || ''),
  name: data.name || '',
  storeId, pid,
  price: (data.offer_price != null && data.offer_price < data.price) ? data.offer_price : (data.price ?? null),
  currency: currency || 'DZD',
  barcode: data.barcode || null,
  category: data.category || 'general', // round 20: category heatmap + scan lookups
  updated_at: Date.now()
});
/* Suffix-token index entries: RTDB only supports prefix ranges, so a
   product also gets one entry per name-token suffix («حليب كانديا 1ل»
   → 'حليب كانديا 1ل', 'كانديا 1ل', '1ل'). Searching any word of the
   name then prefix-matches. Bounded: ≤6 entries per product. */
function productIndexEntries(storeId, pid, data, currency) {
  const base = productIndexEntry(storeId, pid, data, currency);
  const tokens = base.name_lc.split(' ').filter(Boolean).slice(0, 6);
  const out = {};
  tokens.forEach((_, i) => {
    out[i === 0 ? pid : `${pid}__${i}`] = { ...base, name_lc: tokens.slice(i).join(' ') };
  });
  if (!tokens.length) out[pid] = base;
  return out;
}

/* Offers-strip frequency gate (round 19): founders 1/week, VIP
   1/month, others never featured. Returns whether a new offer may
   enter the strip now and when the next slot opens. */
function offerGate(store, now = Date.now()) {
  const tier = tierOf(store);
  if (!tier || !tierActive(store)) return { featured: false, nextAt: null };
  const interval = OFFER_INTERVAL_MS[tier];
  const last = store.lastOfferAt || 0;
  return now - last >= interval ? { featured: true, nextAt: null } : { featured: false, nextAt: last + interval };
}
/* Legacy offers predate offerFeatured. Migration grandfathers ONE
   existing offer per eligible store (the most recently updated;
   ties broken by discount depth) and stamps lastOfferAt from that
   offer, so the weekly/monthly cadence continues from real history
   instead of resetting at launch. Explicit false values (saved
   while the gate was closed) are never resurrected. */
const isLegacyOffer = p => !!p && p.offerFeatured === undefined && p.in_stock && !p.hide_price && p.price > 0 && p.offer_price != null && p.offer_price < p.price;
function legacyFeaturedOffer(prods) {
  return Object.entries(prods || {})
    .filter(([, p]) => isLegacyOffer(p))
    .sort((a, b) => (b[1].updated_at || b[1].created_at || 0) - (a[1].updated_at || a[1].created_at || 0)
      || ((b[1].price - b[1].offer_price) / b[1].price) - ((a[1].price - a[1].offer_price) / a[1].price))[0] || null;
}
const hasFeaturedOffer = prods => Object.values(prods || {}).some(p => p?.offerFeatured === true);
/* Tier for a freshly claimed rank. */
function tierForRank(rank) {
  return rank <= FOUNDER_LIMIT ? 'founder' : rank <= VIP_LIMIT ? 'vip' : null;
}

/* ── offline cache (stores + products) ── */
export function saveToCache(stores) {
  try {
    const d = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}');
    d.stores = stores; d.ts = Date.now();
    localStorage.setItem(CACHE_KEY, JSON.stringify(d));
  } catch { /* storage full — ignore */ }
}
export function saveProdToCache(storeId, products) {
  try {
    const d = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}');
    d.products = d.products || {}; d.products[storeId] = products;
    localStorage.setItem(CACHE_KEY, JSON.stringify(d));
  } catch { /* ignore */ }
}
export function loadFromCache() {
  try {
    const d = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}');
    if (!d.stores) return null;
    return { stores: d.stores, products: d.products || {}, ts: d.ts || 0, isStale: Date.now() - (d.ts || 0) > CACHE_TTL };
  } catch { return null; }
}
export function clearCache() { localStorage.removeItem(CACHE_KEY); }

/* ── REST-first reads (round 25) ──
   Root cause (Lotfi live, 18 Dec 2026): on his 4G network the
   Firebase SDK's WebSocket transport hangs — get() promises never
   settle, so community cards, the account header and store
   products sat on skeletons forever (products hit the 8s race →
   «Data loading error»). Plain HTTPS REST reads to the same RTDB
   return in ~0.3s. Public reads therefore go REST-first (no auth
   token — the rules allow unauthenticated reads on these nodes);
   the SDK stays as a bounded fallback for auth-scoped nodes
   (private-group members/posts answer 401 to anonymous REST).
   Every path is time-bounded: nothing here may hang a skeleton. */
export const REST_TIMEOUT_MS = 3000;
export async function restGet(path, { timeoutMs = REST_TIMEOUT_MS, retries = 1, shallow = false, query = '', authToken = null } = {}) {
  const qs = [shallow ? 'shallow=true' : '', query, authToken ? `auth=${encodeURIComponent(authToken)}` : ''].filter(Boolean).join('&');
  const url = `${FIREBASE_CONFIG.databaseURL}/${path}.json${qs ? `?${qs}` : ''}`;
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      const r = await fetch(url, ctrl ? { signal: ctrl.signal } : undefined);
      if (!r.ok) {
        const err = new Error(`REST ${r.status} ${path}`);
        err.status = r.status;
        throw err;
      }
      return await r.json(); // may legitimately be null (empty node)
    } catch (e) {
      lastErr = e;
      // HTTP answers (401/403/404…) are definitive — only transport
      // failures and timeouts earn the single retry.
      if (e && e.status) break;
    } finally { if (timer) clearTimeout(timer); }
  }
  throw lastErr || new Error(`REST failed ${path}`);
}
/* ── REST-first writes (round 27) ──
   Root cause (Lotfi live, 27 Dec 2026): reads went REST-first in
   round 25/26, but writes still rode the SDK WebSocket that hangs
   on his network — «إضافة محل» sat on «جاري الحفظ...» forever and
   the Admin list (SDK getStoresPage) spun forever. Writes now go
   over plain HTTPS with the user's ID token, hard-bounded; the SDK
   is only a bounded fallback when REST cannot reach the server at
   all (transport failure, never an HTTP answer — a 401/403 is a
   definitive rules verdict the SDK would only repeat). */
export const REST_WRITE_TIMEOUT_MS = 10000;
export async function restWrite(method, path, body, { authToken = null, timeoutMs = REST_WRITE_TIMEOUT_MS } = {}) {
  const url = `${FIREBASE_CONFIG.databaseURL}/${path ? `${path}.json` : '.json'}${authToken ? `?auth=${encodeURIComponent(authToken)}` : ''}`;
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const r = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      ...(ctrl ? { signal: ctrl.signal } : {})
    });
    if (!r.ok) {
      const err = new Error(`REST ${r.status} ${method} ${path}`);
      err.status = r.status;
      if (r.status === 401 || r.status === 403) err.code = 'PERMISSION_DENIED';
      throw err;
    }
    return await r.json().catch(() => null);
  } finally { if (timer) clearTimeout(timer); }
}
/* Race a promise against a hard deadline so a hung transport can
   never pin a skeleton: rejects with Error('timeout') after ms. */
export function withTimeout(promise, ms, label = 'timeout') {
  let timer = null;
  return Promise.race([
    Promise.resolve(promise).finally(() => { if (timer) clearTimeout(timer); }),
    new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(label)), ms); })
  ]);
}

/* ── group deletion (shared, unit-testable) ──
 * Order matters: the community rules reference groups/$gid (owner /
 * members / privacy). Deleting the group first makes the community
 * cleanup hit PERMISSION_DENIED against a group that no longer exists —
 * the delete then REPORTED failure after actually succeeding (live,
 * 17 Dec 2026). So: posts first, then the group node; and a remove that
 * leaves no group behind counts as success. Only a surviving group node
 * is a real failure worth reporting. */
export async function deleteGroupNodes(D, db, gid) {
  const { ref, remove, get } = D;
  let communityErr = null;
  try { await remove(ref(db, `community/${gid}`)); }
  catch (e) { communityErr = e; }
  await remove(ref(db, `group_members/${gid}`)).catch(() => {});
  await remove(ref(db, `group_join_requests/${gid}`)).catch(() => {});
  try {
    await remove(ref(db, `groups/${gid}`));
  } catch (e) {
    const s = await get(ref(db, `groups/${gid}`)).catch(() => null);
    if (s && !s.exists()) return; // already gone = deleted
    throw e;
  }
  if (communityErr) console.warn('[GROUP DELETE] community cleanup:', communityErr?.message || communityErr);
}

/* ═══════════════ FIREBASE ═══════════════ */
export class FirebaseData {
  constructor() { this._ready = null; this._pending = []; }
  _whenReady(fn) {
    if (this.A) { fn(); return; }
    this._pending.push(fn);
  }
  async init() {
    const [{ initializeApp }, authMod, dbMod] = await Promise.all([
      import('../vendor/firebase/firebase-app.js'),
      import('../vendor/firebase/firebase-auth.js'),
      import('../vendor/firebase/firebase-database.js')
    ]);
    this.A = authMod; this.D = dbMod;
    const app = initializeApp(FIREBASE_CONFIG);
    this.app = app;
    this.auth = authMod.getAuth(app);
    this.db = dbMod.getDatabase(app);
    this._pending.forEach(fn => { try { fn(); } catch (e) { console.error('[DATA]', e); } });
    this._pending = [];
  }
  /* Viewport store load: geohash-prefix queries for the missing cells +
     bounded latitude-band fallback for pre-geohash stores. Returns
     {stores, queries, fetched} — every query is limitToFirst-bounded
     and the merged result is capped (nearest to viewport centre win). */
  async getStoresInCells(cells, bounds, cap = VIEWPORT_STORE_CAP) {
    const { ref, get, query, orderByChild, startAt, endAt, endBefore, limitToFirst } = this.D;
    // Round 26: REST-first cell queries. The SDK-only cell fetch was
    // the last read still riding the hanging WebSocket transport —
    // when it stalled, loadViewportStores landed on its error state
    // and S.stores kept the stale localStorage paint, deleted stores
    // included (Lotfi live 18 Dec: deleted سوبرماركت الياسمين and the
    // Dirasa deal still on screen). REST answers in ~0.3s; the SDK
    // stays as a per-cell bounded fallback.
    const queryCell = async (cell, limit) => {
      try {
        const q = `orderBy=${encodeURIComponent('"geohash"')}&startAt=${encodeURIComponent(JSON.stringify(cell))}&endAt=${encodeURIComponent(JSON.stringify(cell + '\uf8ff'))}&limitToFirst=${limit}`;
        return (await restGet('stores', { query: q })) || {};
      } catch { /* SDK fallback below */ }
      const s = await withTimeout(get(query(ref(this.db, 'stores'), orderByChild('geohash'), startAt(cell), endAt(cell + '\uf8ff'), limitToFirst(limit))), 2000);
      return s.val() || {};
    };
    // Nearest-first cell walk with subdivision of truncated cells
    // (round 19): provably returns the cap nearest stores in bounds.
    const { merged, fetched, queries } = await fetchNearestStores({ queryCell, cells, bounds, cap });
    let q = queries + 1, f = fetched;
    // Cheap legacy path: stores without a geohash sort first under
    // orderByChild('geohash'), and endBefore(false) bounds the query
    // to exactly those children (verified live: returns only the
    // pre-geohash stores). Cost → ~0 once the admin backfill runs.
    try {
      let v = null;
      try { v = await restGet('stores', { query: `orderBy=${encodeURIComponent('"geohash"')}&endBefore=false&limitToFirst=500` }); }
      catch { const s = await withTimeout(get(query(ref(this.db, 'stores'), orderByChild('geohash'), endBefore(false), limitToFirst(500))), 2000); v = s.val(); }
      v = v || {};
      f += Object.keys(v).length;
      for (const [id, st] of Object.entries(v)) {
        if (!merged[id] && st && !st.geohash && st.location && boundsContain(bounds, st.location.lat, st.location.lng)) merged[id] = st;
      }
    } catch { /* fallback is best-effort */ }
    let stores = merged;
    const ids = Object.keys(merged);
    if (ids.length > cap) {
      const cLat = (bounds.south + bounds.north) / 2, cLng = (bounds.west + bounds.east) / 2;
      ids.sort((a, b) => calcDist(cLat, cLng, merged[a].location?.lat ?? 0, merged[a].location?.lng ?? 0) - calcDist(cLat, cLng, merged[b].location?.lat ?? 0, merged[b].location?.lng ?? 0));
      stores = {};
      for (const id of ids.slice(0, cap)) stores[id] = merged[id];
    }
    return { stores, queries: q, fetched: f };
  }
  /* REST-first public read with a bounded SDK fallback (round 25).
     REST budget: 3s + one 3s retry; SDK fallback raced at 2s — the
     whole read settles within ~8s even when both transports stall,
     so callers can always leave their skeleton state. */
  async _restFirst(path, sdkFn, { shallow = false } = {}) {
    try { return await restGet(path, { shallow }); }
    catch { /* fall through to the SDK */ }
    return withTimeout(sdkFn(), 2000);
  }
  /* Round 27: REST-first write with the signed-in token. A 401 can
     mean a stale token (post sign-in lag) — refresh once and retry.
     A transport failure (no HTTP answer) earns one bounded SDK
     attempt; an HTTP denial is final and surfaces to the caller. */
  async _token(force = false) {
    const u = this.auth?.currentUser;
    if (!u) return null;
    // getIdToken itself can hang on a stalled transport; never let
    // token refresh pin an Admin operation forever.
    return withTimeout(u.getIdToken(force), 3000, 'auth-token-timeout').catch(() => null);
  }
  async _restWrite(method, path, body, sdkFn, { timeoutMs = REST_WRITE_TIMEOUT_MS, sdkTimeoutMs = 4000 } = {}) {
    const u = this.auth?.currentUser;
    let tok = await this._token();
    try {
      return await restWrite(method, path, body, { authToken: tok, timeoutMs });
    } catch (e) {
      if (e?.status === 401 && u) {
        tok = await this._token(true);
        return restWrite(method, path, body, { authToken: tok, timeoutMs });
      }
      if (e?.status) throw e; // definitive HTTP verdict (403 rules, 400…)
      if (sdkFn) return withTimeout(sdkFn(), sdkTimeoutMs, `sdk-write-timeout ${method} ${path}`);
      throw e;
    }
  }
  _write(path, value, opts) {
    return this._restWrite('PUT', path, value,
      () => this.D.set(this.D.ref(this.db, path), value), opts);
  }
  _patch(path, patch, opts) {
    return this._restWrite('PATCH', path, patch,
      () => this.D.update(this.D.ref(this.db, path), patch), opts);
  }
  _removeRest(path) {
    return this._restWrite('DELETE', path, undefined,
      () => this.D.remove(this.D.ref(this.db, path)));
  }
  /* Authenticated REST read (r33): auth-scoped nodes (follows,
     watchlist, notifications, merchant reports) were still read via
     the SDK WebSocket that hangs on some networks — the promise
     never settled, so buttons looked dead and merchant panels
     stayed empty. Bounded HTTPS with the ID token instead. */
  async _restGetAuth(path, query = '') {
    const u = this.auth?.currentUser;
    let tok = await this._token();
    try { return await restGet(path, { query, authToken: tok }); }
    catch (e) {
      if (e?.status === 401 && u) {
        tok = await this._token(true);
        return restGet(path, { query, authToken: tok });
      }
      throw e;
    }
  }
  async getStore(id) {
    const v = await this._restFirst(`stores/${id}`, async () => {
      const s = await this.D.get(this.D.ref(this.db, `stores/${id}`));
      return s.exists() ? s.val() : null;
    });
    return v || null;
  }
  /* Admin pagination: bounded pages by key — never one full-tree read.
     Round 27: REST-first. This was the last unbounded SDK read on the
     Admin path; on Lotfi's network the list spun forever. */
  async getStoresPage(afterKey = null, limit = 100) {
    let stores = null;
    try {
      const q = `orderBy=${encodeURIComponent('"$key"')}&limitToFirst=${limit}`
        + (afterKey ? `&startAfter=${encodeURIComponent(JSON.stringify(afterKey))}` : '');
      stores = (await restGet('stores', { query: q })) || {};
    } catch { /* SDK fallback below */ }
    if (!stores) {
      const { ref, get, query, orderByKey, startAfter, limitToFirst } = this.D;
      const q = afterKey
        ? query(ref(this.db, 'stores'), orderByKey(), startAfter(afterKey), limitToFirst(limit))
        : query(ref(this.db, 'stores'), orderByKey(), limitToFirst(limit));
      const s = await withTimeout(get(q), 4000);
      stores = s.val() || {};
    }
    const keys = Object.keys(stores).sort();
    return { stores, lastKey: keys.length ? keys[keys.length - 1] : afterKey, done: keys.length < limit };
  }
  /* Server-side product-name prefix search over product_index (RTDB
     prefix range on name_lc; substring search stays local to the
     loaded region). Bounded: ≤2 queries × limit. */
  async searchProductIndex(qNorm, limit = 50) {
    const q = normSearch(qNorm);
    if (!q) return [];
    const { ref, get, query, orderByChild, startAt, endAt, limitToFirst } = this.D;
    // Round 21: per-token + synonym-expanded prefixes (a long
    // AI-extracted name or another language still reaches the
    // index), then fuzzy-ranked so only true matches widen.
    const prefixes = searchPrefixes(qNorm);
    const out = new Map();
    for (const p of prefixes) {
      try {
        // Round 27: REST-first (SDK query hung on Lotfi's network).
        let v = null;
        try {
          const q = `orderBy=${encodeURIComponent('"name_lc"')}&startAt=${encodeURIComponent(JSON.stringify(p))}&endAt=${encodeURIComponent(JSON.stringify(p + '\uf8ff'))}&limitToFirst=40`;
          v = await restGet('product_index', { query: q });
        } catch {
          const s = await withTimeout(get(query(ref(this.db, 'product_index'), orderByChild('name_lc'), startAt(p), endAt(p + '\uf8ff'), limitToFirst(40))), 2000);
          v = s.val();
        }
        for (const [, e] of Object.entries(v || {})) {
          const pid = e.pid || '';
          if (pid && !out.has(pid)) out.set(pid, { pid, ...e });
        }
      } catch { /* index not readable yet (rules) → local search only */ }
    }
    return rankMatches(qNorm, [...out.values()]).map(x => x.e).slice(0, limit);
  }
  async countProductIndex(maxPages = 40) {
    // Round 27: one shallow REST read returns keys only — the old
    // SDK page walk (40 × 500 full entries) hung the Admin stats.
    try {
      const v = (await restGet('product_index', { shallow: true })) || {};
      const seen = new Set(Object.keys(v).map(k => k.split('__')[0]));
      return { count: seen.size, capped: false };
    } catch { /* SDK fallback below */ }
    const { ref, get, query, orderByKey, startAfter, limitToFirst } = this.D;
    const seen = new Set(); let after = null, capped = false;
    for (let i = 0; i < maxPages; i++) {
      const q = after ? query(ref(this.db, 'product_index'), orderByKey(), startAfter(after), limitToFirst(500)) : query(ref(this.db, 'product_index'), orderByKey(), limitToFirst(500));
      const s = await withTimeout(get(q), 3000).catch(() => null);
      const keys = Object.keys(s?.val() || {});
      keys.forEach(k => seen.add(k.split('__')[0])); // suffix entries share a pid
      if (keys.length < 500) return { count: seen.size, capped };
      after = keys[keys.length - 1];
      if (i === maxPages - 1) capped = true;
    }
    return { count: seen.size, capped };
  }
  async getProducts(storeId) {
    const v = await this._restFirst(`products/${storeId}`, async () => {
      const { ref, get } = this.D;
      const s = await get(ref(this.db, `products/${storeId}`));
      return s.val() || {};
    });
    return v || {};
  }
  /* Photo split (round 19): the store record keeps only a ≤12KB
     thumb; the full photo goes to photos/<sid> and loads on demand.
     If the photos write is denied (rules not yet republished), the
     inline photo is kept — graceful degradation. */
  async _splitStorePhoto(sid, data) {
    if (!isDataUrl(data.cover_image_url)) return data;
    try {
      const thumb = await makeThumb(data.cover_image_url);
      if (!thumb) return data;
      await this._write(`photos/${sid}`, { full: data.cover_image_url, thumb, updated_at: Date.now() });
      return { ...data, cover_image_url: null, photoThumb: thumb, photoRef: `photos/${sid}` };
    } catch { return data; }
  }
  /* Rank claim (round 19 security): counter increment, rank claim
     and the store's tier fields land in ONE atomic multi-path
     update. Rules validate the binding (claim keyed by rank, store
     tierRank must match the claim, counter only +1 with a claim) —
     bare counter increments (rank burning) are rejected server-side.
     Optimistic loop: a lost race re-reads the counter and retries. */
  async _claimTierRank(sid, ownerUid) {
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        // Round 27: counter read + atomic claim over REST (the SDK
        // get/update pair hung the whole store save on Lotfi's network).
        const tok = await this.auth?.currentUser?.getIdToken().catch(() => null);
        const cur = Number(await restGet('meta/storeCounter', { authToken: tok })) || 0;
        const rank = cur + 1;
        const tier = tierForRank(rank);
        const patch = {
          'meta/storeCounter': rank,
          [`meta/rankClaims/${rank}`]: { uid: ownerUid, sid, ts: Date.now() },
          [`stores/${sid}/tierRank`]: rank,
          [`stores/${sid}/lastPriceUpdateAt`]: Date.now()
        };
        if (tier) {
          patch[`stores/${sid}/tier`] = tier;
          patch[`stores/${sid}/tierUntil`] = Date.now() + (tier === 'founder' ? FOUNDER_MS : VIP_MS);
        }
        await this._patch('', patch);
        return { tierRank: rank, tier };
      } catch { /* lost race or rules not yet republished: retry */ }
    }
    return null;
  }
  async saveStore(data, existingId) {
    const { ref, set, push } = this.D;
    let sid = existingId;
    if (!sid) sid = push(ref(this.db, 'stores')).key;
    // Merge over the existing record so admin/tier/photo fields the
    // form does not carry (tier, suspended, photoRef…) survive edits.
    if (existingId) {
      const prev = await this.getStore(sid).catch(() => null);
      if (prev) data = { ...prev, ...data };
    }
    // Geohash powers viewport queries (round 17); written on every save.
    if (data.location?.lat != null && data.location?.lng != null)
      data = { ...data, geohash: geohashEncode(data.location.lat, data.location.lng, 9) };
    data = await this._splitStorePhoto(sid, data);
    // Referral (round 20): a ?ref=<storeId> captured at boot rides
    // into the FIRST store this account creates. referredBy is
    // immutable server-side after creation (rules), so it must be
    // present in the creation write itself.
    let refSid = null;
    if (!existingId && !data.testStore && !data.branchOf) {
      try { refSid = localStorage.getItem('lango_ref') || null; } catch { /* private mode */ }
      if (refSid && refSid !== sid) data = { ...data, referredBy: refSid };
      else refSid = null;
    }
    // Round 27: REST writes — SDK set() never settled on Lotfi's
    // network, so «جاري الحفظ...» spun forever (27 Dec live).
    await this._write(`stores/${sid}`, data);
    await this._write(`sellers/${data.owner}/stores/${sid}`, true);
    if (refSid) {
      try {
        const inviter = await this.getStore(refSid).catch(() => null);
        if (inviter && !inviter.testStore && inviter.owner !== data.owner) {
          await this._write(`referrals/${refSid}/${sid}`, {
            inviterUid: inviter.owner, inviteeUid: data.owner, status: 'pending', ts: Date.now()
          });
        }
        localStorage.removeItem('lango_ref');
      } catch { /* referral is best-effort; store creation already succeeded */ }
    }
    if (!existingId && !data.testStore) {
      if (data.branchOf) {
        // Branches inherit the main store's tier; no rank, no counter.
        const main = await this.getStore(data.branchOf).catch(() => null);
        const tier = tierOf(main);
        if (tier) await this._patch(`stores/${sid}`, { tier, tierUntil: main.tierUntil || null }).catch(() => {});
      } else {
        await this._claimTierRank(sid, data.owner);
      }
    }
    return sid;
  }
  /* Round 26 deletion rewrite. The old core Promise.all mixed the
     store record with ratings/sellers subtree removes that the
     round-19 rules never granted (no .write at ratings/$sid;
     sellers had no admin clause): the batch rejected, the toast
     said «تعذّر الحفظ» AFTER the store was already gone, the
     satellite block never ran, and store:deleted never emitted —
     leaving orphan ratings/photos/index entries and a ghost store
     in every cache (18 Dec Admin trim). Now: phased cleanup.
     Phase A runs while the store record exists (owner grants on
     products/photos/product_index resolve through it). Phase B
     removes the store record itself — the only fatal step. Phase C
     removes the store-gone satellites (round-26 rules grant
     subtree deletes once the store is gone, so a merchant can
     never wipe a live store's ratings/history). Every satellite
     failure is collected and returned, never thrown: the caller
     still emits store:deleted and reports partial cleanup; the
     backfill purge is the net for anything left behind. */
  async deleteStore(sid, ownerUid) {
    const { ref, remove, get, query, orderByChild, orderByKey, equalTo, startAt, endAt, limitToFirst } = this.D;
    const failures = [];
    const attempt = async (label, fn) => {
      try { await withTimeout(fn(), 10000); }
      catch (e) { failures.push({ label, error: e?.code || e?.message || 'error' }); }
    };
    const store = await this.getStore(sid).catch(() => null);
    const owner = ownerUid || store?.owner || null;
    const prods = await this.getProducts(sid).catch(() => ({}));
    const pids = Object.keys(prods);
    // Phase A — grants resolve through the live store record.
    await attempt('products', () => remove(ref(this.db, `products/${sid}`)));
    await attempt('photos', () => remove(ref(this.db, `photos/${sid}`)));
    await Promise.all(pids.map(pid => attempt(`photo:${pid}`, () => remove(ref(this.db, `photos/products/${pid}`)))));
    await attempt('product_index', async () => {
      const keys = new Set();
      const byStore = await get(query(ref(this.db, 'product_index'), orderByChild('storeId'), equalTo(sid))).catch(() => null);
      byStore?.forEach(c => keys.add(c.key));
      // Legacy entries without a storeId field: per-pid prefix sweep.
      await Promise.all(pids.map(async pid => {
        const snap = await get(query(ref(this.db, 'product_index'), orderByKey(), startAt(pid), endAt(pid + '\uf8ff'), limitToFirst(8))).catch(() => null);
        snap?.forEach(c => { if (c.key === pid || c.key.startsWith(pid + '__')) keys.add(c.key); });
      }));
      await Promise.all([...keys].map(k => remove(ref(this.db, `product_index/${k}`))));
    });
    if (owner) await attempt('sellers', () => remove(ref(this.db, `sellers/${owner}/stores/${sid}`)));
    // Phase B — the store record. Failure here is real: throw.
    await remove(ref(this.db, `stores/${sid}`));
    // Phase C — store-gone satellites (round-26 rules).
    await attempt('ratings', () => remove(ref(this.db, `ratings/${sid}`)));
    for (const node of ['price_history', 'price_confirmations', 'views', 'stats', 'store_followers', 'product_watchers', 'referrals', 'referral_credits'])
      await attempt(node, () => remove(ref(this.db, `${node}/${sid}`)));
    if (store?.referredBy) await attempt('referral-invitee', () => remove(ref(this.db, `referrals/${store.referredBy}/${sid}`)));
    await attempt('price_suggestions', async () => {
      const snap = await get(query(ref(this.db, 'price_suggestions'), orderByChild('sid'), equalTo(sid))).catch(() => null);
      const ids = []; snap?.forEach(c => ids.push(c.key));
      await Promise.all(ids.map(id => remove(ref(this.db, `price_suggestions/${id}`))));
    });
    if (store?.tierRank) await attempt('rankClaim', () => remove(ref(this.db, `meta/rankClaims/${store.tierRank}`)));
    return { failures };
  }
  async _syncProductNames(storeId) {
    // Round 28: REST patch — SDK update hung product save (Lotfi live).
    const prods = await this.getProducts(storeId);
    const names = Object.values(prods).map(p => p.name).filter(Boolean);
    await this._patch(`stores/${storeId}`, { product_names: names });
    return prods;
  }
  async saveProduct(storeId, data, existingId, prevPrice) {
    // Round 28: every write REST-first with hard bounds. r27 converted
    // store writes only; product save still rode the SDK WebSocket
    // (set/push/update, no timeout) and hung on «جاري الحفظ» live.
    let pid = existingId;
    // Editing without a new image keeps the stored image trio.
    if (pid && !isDataUrl(data.image_url) && !data.image_ref && !(typeof data.image_url === 'string' && data.image_url)) {
      const prev = (await this.getProducts(storeId))[pid];
      if (prev) data = { ...data, image_url: prev.image_url ?? null, image_thumb: prev.image_thumb ?? null, image_ref: prev.image_ref ?? null };
    }
    const store = await this.getStore(storeId).catch(() => null);
    // Offers-strip gate (round 19): founders weekly, VIP monthly.
    const hasOff = data.offer_price != null && data.price > 0 && data.offer_price < data.price;
    const gate = hasOff ? offerGate(store) : { featured: false, nextAt: null };
    data = { ...data, offerFeatured: gate.featured };
    if (!pid) pid = 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
    await this._write(`products/${storeId}/${pid}`, data);
    const eff = data.offer_price && data.offer_price < data.price ? data.offer_price : data.price;
    const priceChanged = !data.hide_price && eff > 0 && eff !== prevPrice;
    if (priceChanged) {
      await this._restWrite('POST', `price_history/${storeId}/${pid}`, { price: eff, ts: Date.now() }).catch(() => {});
    }
    if (data.barcode && data.barcode.length > 4) {
      // Merchant photo replaces the index image; a save without a photo
      // keeps the best URL already known (round 12).
      let idxImg = data.image_thumb || data.image_url || null;
      if (!idxImg) {
        try { const prev = await restGet(`barcode_index/${data.barcode}`); idxImg = prev?.image_url || null; } catch { /* keep null */ }
      }
      // Create-only index (round 19 security): existing entries are
      // admin-corrected via reports, never overwritten by merchants.
      try {
        const prevIdx = await restGet(`barcode_index/${data.barcode}`);
        if (!prevIdx)
          await this._write(`barcode_index/${data.barcode}`,
            { name: data.name, image_url: idxImg, brand: data.brand || null, updated_at: Date.now() });
      } catch { /* index write best-effort */ }
    }
    await this._syncProductNames(storeId);
    // Global search index (round 17): name-suffix prefixes → store/product.
    try {
      await Promise.all(Object.entries(productIndexEntries(storeId, pid, data, storeCurrency(store)))
        .map(([k, e]) => this._write(`product_index/${k}`, e)));
    } catch { /* index write best-effort until rules publish */ }
    // Photo split (round 19): full photo → photos/products/<pid>,
    // record keeps thumb + ref. Denied write → inline fallback.
    if (isDataUrl(data.image_url)) {
      try {
        const thumb = await makeThumb(data.image_url);
        if (thumb) {
          await this._write(`photos/products/${pid}`, { full: data.image_url, thumb, updated_at: Date.now() });
          await this._patch(`products/${storeId}/${pid}`, { image_url: null, image_thumb: thumb, image_ref: `photos/products/${pid}` });
          data = { ...data, image_url: null, image_thumb: thumb, image_ref: `photos/products/${pid}` };
        }
      } catch { /* inline fallback */ }
    }
    // Tier activity + offer-slot bookkeeping on the store record.
    const storePatch = {};
    if (priceChanged) storePatch.lastPriceUpdateAt = Date.now();
    if (gate.featured) storePatch.lastOfferAt = Date.now();
    if (Object.keys(storePatch).length) await this._patch(`stores/${storeId}`, storePatch).catch(() => {});
    // Round 20: a real price drop notifies watchers (merchant-side
    // trigger — the notification exists before the watcher returns);
    // a first priced product credits a pending referral.
    if (priceChanged && prevPrice != null && eff > 0 && eff < prevPrice)
      this.notifyWatchers(storeId, pid, eff, prevPrice).catch(() => {});
    if (eff > 0 && !data.hide_price) this.maybeCreditReferral(storeId).catch(() => {});
    const all = await this.getProducts(storeId);
    return { pid, all, offerFeatured: gate.featured, nextOfferAt: gate.nextAt };
  }
  async deleteProduct(storeId, pid) {
    // Round 28: REST deletes (SDK remove hung on Lotfi's network).
    await this._removeRest(`photos/products/${pid}`).catch(() => {});
    await this._removeRest(`products/${storeId}/${pid}`);
    for (const node of ['price_history', 'views', 'product_watchers'])
      await this._removeRest(`${node}/${storeId}/${pid}`).catch(() => {});
    try {
      const q = `orderBy=${encodeURIComponent('"$key"')}&startAt=${encodeURIComponent(JSON.stringify(pid))}&endAt=${encodeURIComponent(JSON.stringify(pid + '\uf8ff'))}&limitToFirst=8`;
      const v = await restGet('product_index', { query: q });
      const keys = Object.keys(v || {}).filter(k => k === pid || k.startsWith(pid + '__'));
      await Promise.all(keys.map(k => this._removeRest(`product_index/${k}`).catch(() => {})));
    } catch { /* ignore */ }
    return this._syncProductNames(storeId);
  }
  async getPriceHistory(storeId, pid) {
    const { ref, get } = this.D;
    const s = await get(ref(this.db, `price_history/${storeId}/${pid}`));
    if (!s.exists()) return [];
    return Object.values(s.val()).sort((a, b) => a.ts - b.ts);
  }
  /* ── Round 19: photos on demand, backfill, suggestions, quotas,
     follows/notifications, stats, tiers ── */
  async getPhoto(refPath) {
    if (!refPath) return null;
    this._photoCache = this._photoCache || new Map();
    if (this._photoCache.has(refPath)) return this._photoCache.get(refPath);
    let out = null;
    try {
      // REST read so the service worker can runtime-cache full photos.
      const r = await fetch(`${FIREBASE_CONFIG.databaseURL}/${refPath}.json`);
      if (r.ok) { const v = await r.json(); out = v?.full || null; }
    } catch { /* fall through to SDK */ }
    if (!out) {
      try { const s = await this.D.get(this.D.ref(this.db, refPath)); out = s.val()?.full || null; } catch { /* ignore */ }
    }
    if (out) this._photoCache.set(refPath, out);
    return out;
  }
  /* Round 26 orphan purge: deleting a store removes its products,
     but its product_index entries survived when the SDK cleanup
     query stalled (18 Dec deletions left ~400 orphan entries for
     23 deleted stores — search kept surfacing dead stores and the
     Dirasa deal). This pass deletes every index entry, products
     node and rank claim whose store no longer exists. Admin-only
     (rules enforce it); counts returned for the Admin status line. */
  async purgeOrphanIndex() {
    const live = new Set(Object.keys((await restGet('stores', { shallow: true })) || {}));
    const counts = { index: 0, products: 0, claims: 0, ratings: 0, photos: 0, productPhotos: 0, satellites: 0, suggestions: 0, total: 0 };
    let killFailures = 0;
    const kill = async paths => {
      let deleted = 0;
      for (let i = 0; i < paths.length; i += 50) {
        const slice = paths.slice(i, i + 50);
        const chunk = {};
        for (const p of slice) chunk[p] = null;
        // Timed REST multi-path delete. A stalled chunk is retried
        // once, then named in the purge result instead of pinning
        // Admin at 0/1 forever; later sweeps still run.
        let ok = false;
        for (let attempt = 0; attempt < 2 && !ok; attempt++) {
          try { await this._patch('', chunk, { timeoutMs: 6000, sdkTimeoutMs: 2000 }); ok = true; }
          catch { /* bounded retry */ }
        }
        if (ok) deleted += slice.length; else killFailures += slice.length;
      }
      return deleted;
    };
    const deadIndex = [];
    let after = null;
    for (let page = 0; page < 60; page++) {
      const q = `orderBy=${encodeURIComponent('"$key"')}&limitToFirst=500${after ? `&startAfter=${encodeURIComponent(JSON.stringify(after))}` : ''}`;
      const v = (await restGet('product_index', { query: q })) || {};
      const keys = Object.keys(v);
      if (!keys.length) break;
      for (const k of keys) if (!live.has(v[k]?.storeId)) deadIndex.push(`product_index/${k}`);
      if (keys.length < 500) break;
      after = keys[keys.length - 1];
    }
    counts.index = await kill(deadIndex);
    const prodStores = Object.keys((await restGet('products', { shallow: true })) || {});
    const deadProds = prodStores.filter(sid => !live.has(sid)).map(sid => `products/${sid}`);
    counts.products = await kill(deadProds);
    const token = await this._token();
    const claims = (await restGet('meta/rankClaims', { authToken: token }).catch(() => null)) || {};
    const deadClaims = Object.entries(claims).filter(([, c]) => c && !live.has(c.sid)).map(([r]) => `meta/rankClaims/${r}`);
    counts.claims = await kill(deadClaims);
    // Round 26: every other store-owned node gets the same sweep —
    // the 18 Dec trim left orphan ratings (7) and store photos (~23)
    // behind because deletion cleanup was rules-denied. Restricted
    // nodes are read with the admin token; a denied read skips that
    // node (counted 0) instead of failing the purge.
    const sweep = async (node, opts = {}) => {
      const keys = Object.keys((await restGet(node, { shallow: true, authToken: token }).catch(() => null)) || {});
      const dead = keys.filter(k => !live.has(k) && !(opts.keep || []).includes(k)).map(k => `${node}/${k}`);
      return kill(dead);
    };
    counts.ratings = await sweep('ratings');
    counts.photos = await sweep('photos', { keep: ['products'] });
    for (const node of ['price_history', 'price_confirmations', 'views', 'stats', 'store_followers', 'product_watchers', 'referrals', 'referral_credits'])
      counts.satellites += await sweep(node);
    // Product photos whose product no longer exists in a live store.
    const livePids = new Set();
    for (const sid of live) {
      const pids = Object.keys((await restGet(`products/${sid}`, { shallow: true }).catch(() => null)) || {});
      pids.forEach(pid => livePids.add(pid));
    }
    const photoPids = Object.keys((await restGet('photos/products', { shallow: true }).catch(() => null)) || {});
    const deadPhotos = photoPids.filter(pid => !livePids.has(pid)).map(pid => `photos/products/${pid}`);
    counts.productPhotos = await kill(deadPhotos);
    // Price suggestions addressed to deleted stores.
    const sugs = (await restGet('price_suggestions', { authToken: token }).catch(() => null)) || {};
    const deadSugs = Object.entries(sugs).filter(([, s]) => s && !live.has(s.sid)).map(([id]) => `price_suggestions/${id}`);
    counts.suggestions = await kill(deadSugs);
    counts.total = counts.index + counts.products + counts.claims + counts.ratings + counts.photos + counts.productPhotos + counts.satellites + counts.suggestions;
    counts.failed = killFailures;
    return counts;
  }
  async backfillStore(sid, store) {
    const patch = {};
    let photos = 0, geo = false, cur = false, test = false;
    const writeOpts = { timeoutMs: 6000, sdkTimeoutMs: 2000 };
    if (store.location?.lat != null && !store.geohash) { patch.geohash = geohashEncode(store.location.lat, store.location.lng, 9); geo = true; }
    if (!store.currency) {
      const c = store.location?.country && CURRENCY_BY_COUNTRY[store.location.country];
      if (c) { patch.currency = c; cur = true; }
    }
    if (store.owner === TEST_OWNER_UID && !store.testStore) { patch.testStore = true; test = true; }
    if (isDataUrl(store.cover_image_url)) {
      try {
        const thumb = await withTimeout(makeThumb(store.cover_image_url), 5000, `thumb-timeout ${sid}`);
        if (thumb) {
          await this._write(`photos/${sid}`, { full: store.cover_image_url, thumb, updated_at: Date.now() }, writeOpts);
          patch.cover_image_url = null; patch.photoThumb = thumb; patch.photoRef = `photos/${sid}`; photos++;
        }
      } catch { /* inline photo retained; store patch below still runs */ }
    }
    const prods = await this.getProducts(sid);
    for (const [pid, prod] of Object.entries(prods)) {
      if (!isDataUrl(prod.image_url)) continue;
      try {
        const thumb = await withTimeout(makeThumb(prod.image_url), 5000, `thumb-timeout ${pid}`);
        if (!thumb) continue;
        await this._write(`photos/products/${pid}`, { full: prod.image_url, thumb, updated_at: Date.now() }, writeOpts);
        await this._patch(`products/${sid}/${pid}`, { image_url: null, image_thumb: thumb, image_ref: `photos/products/${pid}` }, writeOpts);
        photos++;
      } catch { /* one bad/stalled photo must not pin the store */ }
    }
    if (Object.keys(patch).length) await this._patch(`stores/${sid}`, patch, writeOpts);
    return { geo, photos, cur, test };
  }
  async backfillAllStores(onProgress) {
    const totals = { stores: 0, geo: 0, photos: 0, currencies: 0, ranks: 0, offers: 0, repaired: 0, indexed: 0, failed: 0, failedNames: [], failedDetails: [], purged: 0 };
    // Round 26: purge orphans first so the index refresh below only
    // ever writes entries for living stores.
    onProgress?.(0, 0, 'purge');
    try {
      const p = await this.purgeOrphanIndex();
      totals.purged = p.total ?? (p.index + p.products + p.claims);
      if (p.failed) totals.purgeError = `${p.failed} orphan deletions timed out or were denied`;
    } catch (e) { totals.purgeError = e?.code || e?.message || 'error'; }
    const all = [];
    let after = null;
    for (;;) {
      const { stores, lastKey, done } = await this.getStoresPage(after, 100);
      for (const [sid, s] of Object.entries(stores)) all.push([sid, s]);
      after = lastKey;
      if (done) break;
    }
    // Round 26 resilience: the 18 Dec run reported «تعذّر إكمال 2
    // محل» with no names — both were transport stalls in the old
    // SDK-only reads, not rules rejections (every keeper validates
    // cleanly against the published rules). Each store now gets one
    // retry, and failures are named so the Admin sees exactly what
    // to re-run instead of a bare count.
    const failedStores = new Set();
    const fail = (s, phase = 'backfill', err = null) => {
      const name = s?.name || 'unknown store';
      if (!failedStores.has(name)) { failedStores.add(name); totals.failed++; totals.failedNames.push(name); }
      totals.failedDetails.push(`${name} (${phase}${err?.message ? `: ${err.message}` : ''})`);
    };
    const adminWrite = { timeoutMs: 6000, sdkTimeoutMs: 2000 };
    for (const [sid, s] of all) {
      totals.stores++;
      onProgress?.(totals.stores, all.length, 'store');
      let r = null, lastErr = null;
      for (let attempt = 0; attempt < 2 && !r; attempt++) {
        try {
          // Hard per-store deadline: even if an unexpected await
          // stalls, Admin advances and names this store.
          r = await withTimeout(this.backfillStore(sid, s), this._backfillStoreTimeoutMs || 25000, `backfill-timeout ${s.name || sid}`);
        } catch (e) { lastErr = e; /* one bounded retry */ }
      }
      if (!r) { fail(s, 'store', lastErr); continue; }
      if (r.geo) totals.geo++;
      totals.photos += r.photos;
      if (r.cur) totals.currencies++;
      if (r.test) s.testStore = true;
    }
    onProgress?.(all.length, all.length, 'repair');
    // Round 20 repair (part 1, BEFORE rank assignment): a test
    // store must hold no rank — strip it and release its claim so
    // the number can never collide with a fresh real claim below.
    for (const [sid, s] of all) {
      const isTest = s.testStore || s.owner === TEST_OWNER_UID;
      if (isTest && s.tierRank) {
        try {
          await this._patch('', {
            [`stores/${sid}/tierRank`]: null, [`stores/${sid}/tier`]: null, [`stores/${sid}/tierUntil`]: null,
            [`meta/rankClaims/${s.tierRank}`]: null
          }, adminWrite);
          s.tierRank = null; s.tier = null; s.tierUntil = null;
          totals.repaired++;
        } catch (e) { fail(s, 'rank-repair', e); }
      }
    }
    // Ranks by registration order for unranked real stores (test
    // stores and branches excluded); counter = highest rank.
    const real = all.filter(([, s]) => !s.testStore && s.owner !== TEST_OWNER_UID && !s.branchOf)
      .sort((a, b) => (a[1].created_at || 0) - (b[1].created_at || 0));
    let counter = Math.max(0, ...real.map(([, s]) => s.tierRank || 0));
    for (const [sid, s] of real) {
      if (s.tierRank) continue;
      counter++;
      const tier = tierForRank(counter);
      const patch = { tierRank: counter, lastPriceUpdateAt: s.lastPriceUpdateAt || s.updated_at || s.created_at || Date.now() };
      if (tier) { patch.tier = tier; patch.tierUntil = (s.created_at || Date.now()) + (tier === 'founder' ? FOUNDER_MS : VIP_MS); }
      try {
        await this._patch('', {
          [`stores/${sid}/tierRank`]: patch.tierRank,
          [`stores/${sid}/lastPriceUpdateAt`]: patch.lastPriceUpdateAt,
          ...(patch.tier ? { [`stores/${sid}/tier`]: patch.tier, [`stores/${sid}/tierUntil`]: patch.tierUntil } : {}),
          [`meta/rankClaims/${counter}`]: { uid: s.owner, sid, ts: s.created_at || Date.now() }
        }, adminWrite);
        Object.assign(s, patch);
        totals.ranks++;
      } catch (e) { fail(s, 'rank', e); }
    }
    // Claims for already-ranked stores (keeps the claim ledger complete).
    for (const [sid, s] of real) {
      if (!s.tierRank) continue;
      try { await this._write(`meta/rankClaims/${s.tierRank}`, { uid: s.owner, sid, ts: s.created_at || Date.now() }, adminWrite); } catch { /* pre-rules */ }
    }
    // Round 20 repair (part 2): a ranked real store's tier must
    // match its rank band (≤100 founder, 101–3000 vip) — idempotent.
    for (const [sid, s] of real) {
      if (!s.tierRank) continue;
      const expected = tierForRank(s.tierRank);
      if (expected && s.tier !== expected) {
        const patch = { tier: expected };
        if (!s.tierUntil) patch.tierUntil = (s.created_at || Date.now()) + (expected === 'founder' ? FOUNDER_MS : VIP_MS);
        try {
          await this._patch(`stores/${sid}`, patch, adminWrite);
          Object.assign(s, patch);
          totals.repaired++;
        } catch (e) { fail(s, 'tier-repair', e); }
      }
    }
    try { await this._write('meta/storeCounter', counter, adminWrite); } catch { /* pre-rules */ }
    onProgress?.(all.length, all.length, 'index');
    // Round 20: refresh product_index entries so every product
    // carries category + barcode (scan lookups, category heatmap).
    // Round 26: a rejected chunk falls back to per-entry writes so
    // one bad entry can never fail a whole store silently.
    for (const [sid, s] of all) {
      try {
        const prods = await this.getProducts(sid);
        const entries = {};
        for (const [pid, p] of Object.entries(prods))
          Object.assign(entries, productIndexEntries(sid, pid, p, storeCurrency(s)));
        const keys = Object.keys(entries);
        for (let i = 0; i < keys.length; i += 50) {
          const slice = keys.slice(i, i + 50);
          const chunk = {};
          for (const k of slice) chunk[`product_index/${k}`] = entries[k];
          try { await this._patch('', chunk, adminWrite); totals.indexed += slice.length; }
          catch (e) {
            // A transport timeout must not multiply into 50 more
            // stalled writes. Per-entry fallback is only for a
            // definitive HTTP/rules rejection of the chunk.
            if (!e?.status) { fail(s, 'index', e); continue; }
            for (const k of slice) {
              try { await this._write(`product_index/${k}`, entries[k], adminWrite); totals.indexed++; }
              catch (err) { fail(s, 'index-entry', err); }
            }
          }
        }
      } catch (e) { fail(s, 'index-read', e); }
    }
    // Legacy offers: grandfather one existing offer per eligible
    // store into the strip (see legacyFeaturedOffer).
    for (const [sid, s] of all) {
      if (s.testStore || s.owner === TEST_OWNER_UID || s.lastOfferAt) continue;
      if (!tierOf(s) || !tierActive(s)) continue;
      try {
        const prods = await this.getProducts(sid);
        if (hasFeaturedOffer(prods)) continue;
        const chosen = legacyFeaturedOffer(prods);
        if (!chosen) continue;
        const [pid, p] = chosen;
        const upd = { [`products/${sid}/${pid}/offerFeatured`]: true, [`stores/${sid}/lastOfferAt`]: p.updated_at || p.created_at || Date.now() };
        for (const [opid, op] of Object.entries(prods)) if (opid !== pid && isLegacyOffer(op)) upd[`products/${sid}/${opid}/offerFeatured`] = false;
        await this._patch('', upd, adminWrite);
        s.lastOfferAt = upd[`stores/${sid}/lastOfferAt`];
        totals.offers++;
      } catch (e) { fail(s, 'offer', e); }
    }
    return totals;
  }
  async renewTier(sid) {
    const s = await this.getStore(sid).catch(() => null);
    const tier = tierOf(s);
    if (!tier || !s.tierUntil) return;
    await this.D.update(this.D.ref(this.db, `stores/${sid}`), { tierUntil: s.tierUntil + (tier === 'founder' ? FOUNDER_MS : VIP_MS) });
  }
  async setTier(sid, tier) {
    const patch = { tier: tier || null, tierUntil: tier ? Date.now() + (tier === 'founder' ? FOUNDER_MS : VIP_MS) : null };
    await this.D.update(this.D.ref(this.db, `stores/${sid}`), patch);
  }
  async getRankClaims() {
    const s = await this.D.get(this.D.ref(this.db, 'meta/rankClaims')).catch(() => null);
    return s?.exists() ? s.val() : {};
  }
  async getStoreCounter() {
    try {
      const tok = await this.auth?.currentUser?.getIdToken().catch(() => null);
      return Number(await restGet('meta/storeCounter', { authToken: tok })) || 0;
    } catch {
      const s = await withTimeout(this.D.get(this.D.ref(this.db, 'meta/storeCounter')), 3000).catch(() => null);
      return Number(s?.val()) || 0;
    }
  }
  async getContactEmail() {
    try { const v = await restGet('meta/contactEmail'); return typeof v === 'string' && v.includes('@') ? v : null; }
    catch { return null; }
  }
  async setContactEmail(email) { await this._write('meta/contactEmail', email || null); }
  async getFounders() {
    const { ref, get, query, orderByChild, startAt, endAt, limitToFirst } = this.D;
    try {
      const s = await get(query(ref(this.db, 'stores'), orderByChild('tierRank'), startAt(1), endAt(FOUNDER_LIMIT), limitToFirst(FOUNDER_LIMIT)));
      return Object.entries(s.val() || {})
        .filter(([, st]) => tierOf(st) === 'founder')
        .sort((a, b) => (a[1].tierRank || 0) - (b[1].tierRank || 0))
        .map(([id, st]) => ({ id, ...st }));
    } catch { return []; }
  }
  async suggestPrice(sid, pid, price) {
    const uid = await this.ensureAuth();
    const { ref, push, set } = this.D;
    const id = push(ref(this.db, 'price_suggestions')).key;
    await set(ref(this.db, `price_suggestions/${id}`), { sid, pid, price, uid, ts: Date.now() });
    return id;
  }
  async getSuggestionsForStore(sid) {
    const { ref, get, query, orderByChild, equalTo, limitToLast } = this.D;
    const s = await get(query(ref(this.db, 'price_suggestions'), orderByChild('sid'), equalTo(sid), limitToLast(100)));
    // Round 20: accepted suggestions stay on record (status) so the
    // suggester can claim contributor points; the inbox shows open ones.
    return Object.entries(s.val() || {}).map(([id, v]) => ({ id, ...v }))
      .filter(v => !v.status).sort((a, b) => b.ts - a.ts);
  }
  async confirmSuggestion(id) {
    const { ref, get, remove, update } = this.D;
    const s = await get(ref(this.db, `price_suggestions/${id}`));
    const sug = s.val();
    if (!sug) return null;
    const prods = await this.getProducts(sug.sid);
    const p = prods[sug.pid];
    if (!p) { await remove(ref(this.db, `price_suggestions/${id}`)); return null; }
    const prevEff = (p.offer_price != null && p.offer_price < p.price) ? p.offer_price : p.price;
    const data = { ...p, price: sug.price, offer_price: (p.offer_price != null && p.offer_price < sug.price) ? p.offer_price : null, hide_price: false, updated_at: Date.now() };
    const res = await this.saveProduct(sug.sid, data, sug.pid, prevEff);
    // Keep the record with status 'accepted' (points ledger validates
    // against it); deletion would erase the suggester's proof.
    await update(ref(this.db, `price_suggestions/${id}`), { status: 'accepted', acceptedAt: Date.now() }).catch(async () => { await remove(ref(this.db, `price_suggestions/${id}`)).catch(() => {}); });
    return res;
  }
  async dismissSuggestion(id) { await this.D.remove(this.D.ref(this.db, `price_suggestions/${id}`)); }
  async getAiUsage(uid, month) {
    const s = await withTimeout(this.D.get(this.D.ref(this.db, `ai_usage/${uid}/${month}`)), 3000).catch(() => null);
    return Number(s?.val()) || 0;
  }
  async bumpAiUsage(uid, month) {
    const res = await this.D.runTransaction(this.D.ref(this.db, `ai_usage/${uid}/${month}`), v => (Number(v) || 0) + 1);
    return Number(res.snapshot.val()) || 0;
  }
  /* r33: rules validate follows/store_followers values as BOOLEAN
     (newData.isBoolean()) — writing a timestamp was PERMISSION_DENIED
     every time, and the unbounded SDK set() on a hanging WebSocket
     meant the denial never even surfaced (dead Follow button, live
     Leoi test 27 Dec 2026). Boolean + bounded REST writes. */
  async followStore(sid) {
    const uid = await this.ensureAuth();
    await this._write(`follows/${uid}/${sid}`, true);
    await this._write(`store_followers/${sid}/${uid}`, true);
  }
  async unfollowStore(sid) {
    const uid = await this.ensureAuth();
    await this._removeRest(`follows/${uid}/${sid}`);
    await this._removeRest(`store_followers/${sid}/${uid}`);
  }
  async getMyFollows() {
    const uid = await this.ensureAuth();
    const v = await this._restGetAuth(`follows/${uid}`);
    return Object.keys(v || {});
  }
  async getFollowerCount(sid) {
    const v = await restGet(`store_followers/${sid}`, { shallow: true }).catch(() => null);
    return Object.keys(v || {}).length;
  }
  async notifyFollowers(sid, text) {
    const { ref, get, push, set, update } = this.D;
    const s = await get(ref(this.db, `store_followers/${sid}`));
    const uids = Object.keys(s.val() || {}).slice(0, 500);
    const store = await this.getStore(sid).catch(() => null);
    await Promise.all(uids.map(uid => set(push(ref(this.db, `notifications/${uid}`)), { sid, storeName: store?.name || '', text, ts: Date.now(), read: false })));
    await update(ref(this.db, `stores/${sid}`), { lastNotifyAt: Date.now() }).catch(() => {});
    return uids.length;
  }
  async getMyNotifications() {
    const uid = await this.ensureAuth();
    const v = await this._restGetAuth(`notifications/${uid}`);
    return Object.entries(v || {}).map(([id, x]) => ({ id, ...x })).sort((a, b) => b.ts - a.ts);
  }
  async markNotificationsRead() {
    const uid = await this.ensureAuth();
    const v = await this._restGetAuth(`notifications/${uid}`);
    const patch = {};
    for (const id of Object.keys(v || {})) patch[`${id}/read`] = true;
    if (Object.keys(patch).length) await this._patch(`notifications/${uid}`, patch);
  }
  async bumpStoreStat(sid, field) {
    try {
      await this.ensureAuth();
      await this.D.runTransaction(this.D.ref(this.db, `stats/${sid}/${field}`), v => (Number(v) || 0) + 1);
    } catch { /* best-effort */ }
  }
  async getStoreStats(sid) {
    const s = await this.D.get(this.D.ref(this.db, `stats/${sid}`));
    return s.val() || {};
  }
  /* ── Round 20: watchlist alerts, scan/category lookups, points,
     referrals, launch reset ── */
  async watchProduct(sid, pid, { name = '', target = null, watchedPrice = null } = {}) {
    const uid = await this.ensureAuth();
    const entry = { sid, pid, name: String(name || '').slice(0, 120), ts: Date.now() };
    if (target != null && target > 0) entry.target = target;
    if (watchedPrice != null && watchedPrice >= 0) entry.watchedPrice = watchedPrice;
    await this._write(`watchlist/${uid}/${sid}__${pid}`, entry);
    await this._write(`product_watchers/${sid}/${pid}/${uid}`,
      { ts: Date.now(), ...(entry.target != null ? { target: entry.target } : {}) });
  }
  async unwatchProduct(sid, pid) {
    const uid = await this.ensureAuth();
    await this._removeRest(`watchlist/${uid}/${sid}__${pid}`).catch(() => {});
    await this._removeRest(`product_watchers/${sid}/${pid}/${uid}`).catch(() => {});
  }
  async getMyWatchlist() {
    const uid = await this.ensureAuth();
    const v = await this._restGetAuth(`watchlist/${uid}`).catch(() => null);
    return Object.values(v || {});
  }
  async getProductWatchers(sid, pid) {
    const s = await this.D.get(this.D.ref(this.db, `product_watchers/${sid}/${pid}`)).catch(() => null);
    return s?.val() || {};
  }
  /* Merchant-side drop trigger: rules let a store owner create a
     notification only for followers/watchers of that store/product.
     A watcher with a target is notified when the new price reaches
     it; a target-less watcher is notified on any drop. */
  async notifyWatchers(sid, pid, newPrice, oldPrice) {
    const { ref, push, set } = this.D;
    const watchers = await this.getProductWatchers(sid, pid);
    // Crossing semantics: alert when the price reaches the target,
    // not on every further drop below it (no alert spam).
    const uids = Object.entries(watchers)
      .filter(([, w]) => w?.target == null || (newPrice <= w.target && (oldPrice == null || oldPrice > w.target)))
      .map(([uid]) => uid).slice(0, 500);
    if (!uids.length) return 0;
    const store = await this.getStore(sid).catch(() => null);
    const prods = await this.getProducts(sid).catch(() => ({}));
    const name = prods[pid]?.name || '';
    await Promise.all(uids.map(uid => set(push(ref(this.db, `notifications/${uid}`)), {
      sid, pid, type: 'price_drop', storeName: store?.name || '',
      text: name, price: newPrice, ts: Date.now(), read: false
    }).catch(() => {})));
    return uids.length;
  }
  async searchByBarcode(code) {
    // Round 27: REST-first + bounded. The unbounded SDK query hung
    // after a successful scan, so the verdict (exists / not) never came.
    let v = null;
    try {
      const q = `orderBy=${encodeURIComponent('"barcode"')}&equalTo=${encodeURIComponent(JSON.stringify(String(code)))}&limitToFirst=60`;
      v = await restGet('product_index', { query: q });
    } catch {
      const { ref, get, query, orderByChild, equalTo, limitToFirst } = this.D;
      const s = await withTimeout(get(query(ref(this.db, 'product_index'), orderByChild('barcode'), equalTo(String(code)), limitToFirst(60))), 3000).catch(() => null);
      v = s?.val();
    }
    const seen = new Set(), out = [];
    for (const e of Object.values(v || {})) {
      const k = `${e.storeId}/${e.pid}`;
      if (seen.has(k)) continue;
      seen.add(k); out.push(e);
    }
    return out;
  }
  async searchByCategory(cat, limit = 300) {
    // REST-first (round 27 lesson): the SDK get() hung on Lotfi's
    // network, so the price heatmap coloured nothing (27 Dec 2026).
    let v = null;
    try {
      const q = `orderBy=${encodeURIComponent('"category"')}&equalTo=${encodeURIComponent(JSON.stringify(cat))}&limitToFirst=${limit}`;
      v = await restGet('product_index', { query: q });
    } catch {
      const { ref, get, query, orderByChild, equalTo, limitToFirst } = this.D;
      const s = await withTimeout(get(query(ref(this.db, 'product_index'), orderByChild('category'), equalTo(cat), limitToFirst(limit))), 3000).catch(() => null);
      v = s?.val() || null;
    }
    const seen = new Set(), out = [];
    for (const e of Object.values(v || {})) {
      const k = `${e.storeId}/${e.pid}`;
      if (seen.has(k)) continue;
      seen.add(k); out.push(e);
    }
    return out;
  }
  /* Contributor points: create-only ledger entries, each validated
     server-side against the real action (confirmation / accepted
     suggestion / rating / accepted report). Totals are computed
     client-side from the ledger — there is no writable total. */
  async claimPoint(kind, eid, fields = {}) {
    const uid = await this.ensureAuth();
    await this._write(`points/${uid}/${kind}/${eid}`, { ...fields, ts: Date.now() });
    return true;
  }
  async getPoints(uid) {
    try { return (await this._restAuthed(`points/${uid}`)) || {}; }
    catch { /* SDK fallback below */ }
    const s = await withTimeout(this.D.get(this.D.ref(this.db, `points/${uid}`)), 2000).catch(() => null);
    return s?.val() || {};
  }
  async getMyPoints() {
    const uid = await withTimeout(this.ensureAuth(), 5000).catch(() => null);
    if (!uid) return {};
    return this.getPoints(uid);
  }
  async getMySuggestions() {
    const uid = await withTimeout(this.ensureAuth(), 5000).catch(() => null);
    if (!uid) return [];
    const { ref, get, query, orderByChild, equalTo, limitToLast } = this.D;
    // Round 26: bounded — a hung SDK get() must never pin the
    // points sweep (and with it the account card) forever.
    const s = await withTimeout(get(query(ref(this.db, 'price_suggestions'), orderByChild('uid'), equalTo(uid), limitToLast(100))), 3000).catch(() => null);
    return Object.entries(s?.val() || {}).map(([id, v]) => ({ id, ...v }));
  }
  async getMyReports() {
    const uid = await withTimeout(this.ensureAuth(), 5000).catch(() => null);
    if (!uid) return [];
    const { ref, get, query, orderByChild, equalTo, limitToLast } = this.D;
    const s = await withTimeout(get(query(ref(this.db, 'reports'), orderByChild('uid'), equalTo(uid), limitToLast(100))), 3000).catch(() => null);
    return Object.entries(s?.val() || {}).map(([id, v]) => ({ id, ...v }));
  }
  /* Referral credit: fires when the invited store publishes a priced
     product. referral_credits is the exactly-once binding (rules);
     ai_bonus is a +10 ledger the inviter's quota reads. */
  async maybeCreditReferral(sid) {
    const { ref, get, set, update } = this.D;
    const store = await this.getStore(sid).catch(() => null);
    if (!store?.referredBy || store.testStore) return false;
    const inviterSid = store.referredBy;
    if (inviterSid === sid) return false;
    const existing = await get(ref(this.db, `referral_credits/${sid}`)).catch(() => null);
    if (existing?.exists()) return false;
    const referral = await get(ref(this.db, `referrals/${inviterSid}/${sid}`)).catch(() => null);
    if (!referral?.exists() || referral.val()?.status !== 'pending') return false;
    const inviter = await this.getStore(inviterSid).catch(() => null);
    if (!inviter || inviter.testStore || inviter.owner === store.owner) return false;
    const prods = await this.getProducts(sid).catch(() => ({}));
    const hasPriced = Object.values(prods).some(p => p && !p.hide_price && (p.offer_price > 0 || p.price > 0));
    if (!hasPriced) return false;
    await set(ref(this.db, `referral_credits/${sid}`), { inviterSid, inviterUid: inviter.owner, ts: Date.now() });
    await update(ref(this.db, `referrals/${inviterSid}/${sid}`), { status: 'credited', creditedAt: Date.now() }).catch(() => {});
    const month = quotaMonth();
    await set(ref(this.db, `ai_bonus/${inviter.owner}/${month}/${sid}`), 10).catch(() => {});
    await set(this.D.push(ref(this.db, `notifications/${inviter.owner}`)), {
      sid, type: 'referral', storeName: store.name || '', text: '', ts: Date.now(), read: false
    }).catch(() => {}); // inviter-owner create clause needs follower/watcher — best-effort only
    return true;
  }
  async getReferralStats(sid) {
    const s = await this.D.get(this.D.ref(this.db, `referrals/${sid}`)).catch(() => null);
    const all = Object.entries(s?.val() || {}).map(([inviteeSid, v]) => ({ inviteeSid, ...v }));
    return { total: all.length, credited: all.filter(r => r.status === 'credited').length, list: all };
  }
  async revokeReferral(inviterSid, inviteeSid) {
    await this.D.update(this.D.ref(this.db, `referrals/${inviterSid}/${inviteeSid}`), { status: 'revoked' });
  }
  async getAiBonus(uid, month) {
    const s = await withTimeout(this.D.get(this.D.ref(this.db, `ai_bonus/${uid}/${month}`)), 3000).catch(() => null);
    return Object.values(s?.val() || {}).reduce((a, v) => a + (Number(v) || 0), 0);
  }
  /* Launch reset (admin, round 20): deletes test stores and resets
     the founder economy so real launch starts clean. Built ready;
     runs only from the admin danger zone after typed confirmation. */
  async resetLaunchData(onProgress) {
    const { ref, remove, set, update } = this.D;
    const totals = { storesDeleted: 0, ranksReset: 0, failed: 0 };
    const all = [];
    let after = null;
    for (;;) {
      const page = await this.getStoresPage(after, 100);
      for (const [sid, s] of Object.entries(page.stores)) all.push([sid, s]);
      after = page.lastKey;
      if (page.done) break;
    }
    const testStores = all.filter(([, s]) => s.testStore || s.owner === TEST_OWNER_UID);
    let done = 0;
    for (const [sid, s] of testStores) {
      onProgress?.(++done, testStores.length);
      try { await this.deleteStore(sid, s.owner); totals.storesDeleted++; }
      catch { totals.failed++; }
    }
    // Strip ranks/tiers from any remaining store, clear the ledger.
    for (const [sid, s] of all) {
      if (s.testStore || s.owner === TEST_OWNER_UID) continue;
      if (s.tierRank || s.tier) {
        try {
          await update(ref(this.db, `stores/${sid}`), { tierRank: null, tier: null, tierUntil: null });
          totals.ranksReset++;
        } catch { totals.failed++; }
      }
    }
    await set(ref(this.db, 'meta/storeCounter'), 0).catch(() => {});
    await remove(ref(this.db, 'meta/rankClaims')).catch(() => {});
    await remove(ref(this.db, 'referrals')).catch(() => {});
    await remove(ref(this.db, 'referral_credits')).catch(() => {});
    await remove(ref(this.db, 'ai_bonus')).catch(() => {});
    return totals;
  }
  onAuth(cb) { this._whenReady(() => this.A.onAuthStateChanged(this.auth, cb)); }
  authUid() { return this.auth?.currentUser?.uid || null; }
  /* RTDB rules require auth != null for community writes (groups, posts,
     likes, ratings…). Guests get an anonymous Firebase session so their
     uid() matches auth.uid in the rules; a later seller sign-in LINKS the
     anonymous account (same uid) so group ownership survives. */
  async ensureAuth() {
    if (!this.A) await new Promise(res => this._whenReady(res));
    const cur = this.auth?.currentUser;
    if (cur) {
      // Await a usable ID token so the RTDB connection is authenticated
      // with THIS user before any write (right after sign-out/sign-in the
      // connection can lag the auth state and writes hit PERMISSION_DENIED).
      await cur.getIdToken().catch(() => {});
      return cur.uid;
    }
    if (!this._anonPromise) {
      this._anonPromise = (async () => {
        const c = await this.A.signInAnonymously(this.auth);
        await c.user.getIdToken(true); // force fresh token → connection re-auths now
        // Wait until auth state has settled on the new user (bounded).
        await new Promise(res => {
          const un = this.A.onAuthStateChanged(this.auth, u => { if (u && u.uid === c.user.uid) { un(); res(); } });
          setTimeout(() => { un(); res(); }, 1500);
        });
        return c.user.uid;
      })().finally(() => { this._anonPromise = null; });
    }
    return this._anonPromise;
  }
  /* Run a rules-guarded write; on PERMISSION_DENIED force a token refresh
     and retry once (covers the post-sign-out connection re-auth lag). */
  async _withAuthRetry(fn) {
    try { return await fn(); }
    catch (e) {
      if (!/PERMISSION_DENIED|permission denied/i.test(`${e?.code || ''} ${e?.message || ''}`)) throw e;
      const u = this.auth?.currentUser;
      if (u) await u.getIdToken(true).catch(() => {});
      else await this.ensureAuth();
      await new Promise(r => setTimeout(r, 350));
      return fn();
    }
  }
  /* REST read carrying the signed-in user's ID token (round 26):
     auth-scoped nodes (admins/<uid>, points/<uid>) answer 401 to
     anonymous REST, and the SDK get() hangs on Lotfi's network —
     the Admin entry stayed invisible because isAdmin never
     resolved. Token REST settles in ~0.3s; SDK stays as fallback. */
  async _restAuthed(path) {
    const u = this.auth?.currentUser;
    if (!u) throw new Error('no-auth');
    const tok = await u.getIdToken();
    return restGet(path, { authToken: tok });
  }
  async isAdmin(uid) {
    if (!uid || !this.D) return false;
    try { return (await this._restAuthed(`admins/${uid}`)) === true; }
    catch { /* SDK fallback below */ }
    try {
      const s = await withTimeout(this.D.get(this.D.ref(this.db, `admins/${uid}`)), 2000);
      return s.exists() && s.val() === true;
    } catch { return false; }
  }
  async signIn(email, pass) {
    const cur = this.auth?.currentUser;
    if (cur?.isAnonymous) {
      try {
        return await this.A.linkWithCredential(cur, this.A.EmailAuthProvider.credential(email, pass));
      } catch (e) {
        if (e.code !== 'auth/credential-already-in-use' && e.code !== 'auth/email-already-in-use') throw e;
        // account already exists under another uid — fall through to plain sign-in
      }
    }
    return this.A.signInWithEmailAndPassword(this.auth, email, pass);
  }
  async register(email, pass, profile) {
    const cur = this.auth?.currentUser;
    let cred;
    if (cur?.isAnonymous) {
      try { cred = await this.A.linkWithCredential(cur, this.A.EmailAuthProvider.credential(email, pass)); }
      catch (e) { if (e.code !== 'auth/credential-already-in-use' && e.code !== 'auth/email-already-in-use') throw e; }
    }
    if (!cred) cred = await this.A.createUserWithEmailAndPassword(this.auth, email, pass);
    if (profile && Object.keys(profile).length) {
      await this.D.set(this.D.ref(this.db, `sellers/${cred.user.uid}/profile`), profile);
    }
    return cred;
  }
  async signOut() { return this.A.signOut(this.auth); }
  async resetPassword(email) { return this.A.sendPasswordResetEmail(this.auth, email); }
  /* Round 29: «المحلات اختفت من حسابك وتبقى بالخريطة» (Lotfi live
     27 Dec). The account list was the last read still riding the SDK
     WebSocket onValue — the transport that hangs on his network —
     while the map reads stores over REST, so after sign-out/sign-in
     the list never repopulated. Now: authed REST first (bounded),
     merged with a public owner query so a missing sellers index
     self-heals, SDK listener only as a live-update extra, and stale
     listeners from a previous sign-in are dropped. */
  onSellerStores(uid, cb) {
    const seq = (this._sellerStoresSeq = (this._sellerStoresSeq || 0) + 1);
    const live = () => seq === this._sellerStoresSeq && this.auth?.currentUser?.uid === uid;
    const emitIds = ids => { if (live()) cb([...new Set(ids)]); };
    (async () => {
      const ids = new Set();
      try {
        const v = await this._restAuthed(`sellers/${uid}/stores`);
        Object.keys(v || {}).forEach(id => ids.add(id));
      } catch { /* owner query below still covers it */ }
      try {
        const q = `orderBy=${encodeURIComponent('"owner"')}&equalTo=${encodeURIComponent(JSON.stringify(uid))}`;
        const owned = await restGet('stores', { query: q });
        Object.keys(owned || {}).forEach(id => ids.add(id));
      } catch { /* index ids above still stand */ }
      emitIds([...ids]);
    })();
    this._whenReady(() => {
      if (!live()) return;
      const { ref, onValue } = this.D;
      onValue(ref(this.db, `sellers/${uid}/stores`), s => {
        if (!live()) return;
        const ids = Object.keys(s.val() || {});
        if (ids.length) emitIds(ids); // empty SDK echo never wipes the REST list
      }, () => {});
    });
  }
  async getRatings(storeId) {
    const v = await this._restFirst(`ratings/${storeId}`, async () => {
      const { ref, get } = this.D;
      const s = await get(ref(this.db, `ratings/${storeId}`));
      return s.exists() ? s.val() : {};
    });
    return v || {};
  }
  async setRating(storeId, uid, data) {
    const me = await this.ensureAuth(); // rules: ratings/$sid/$uid requires auth.uid === $uid
    // Preserve any seller reply across re-ratings (rules keep
    // seller_reply owner-controlled).
    const prev = await this.D.get(this.D.ref(this.db, `ratings/${storeId}/${me}`)).catch(() => null);
    const carry = prev?.exists() ? { seller_reply: prev.val().seller_reply ?? null, seller_reply_ts: prev.val().seller_reply_ts ?? null } : {};
    await this.D.set(this.D.ref(this.db, `ratings/${storeId}/${me}`), { ...data, ...carry });
  }
  async replyRating(storeId, uid, reply) {
    await this.D.update(this.D.ref(this.db, `ratings/${storeId}/${uid}`),
      { seller_reply: reply, seller_reply_ts: Date.now() });
  }
  async getGroupCount(gid) {
    // Shallow REST returns child keys only — the count without the
    // payload; private groups 401 anonymously and fall back to SDK.
    const v = await this._restFirst(`community/${gid}`, async () => {
      const s = await this.D.get(this.D.ref(this.db, `community/${gid}`));
      return s.exists() ? s.val() : {};
    }, { shallow: true });
    return Object.keys(v || {}).length;
  }
  async loadPosts(gid) {
    const v = await this._restFirst(`community/${gid}`, async () => {
      const s = await this.D.get(this.D.ref(this.db, `community/${gid}`));
      return s.val() || {};
    });
    const posts = v || {};
    return Object.entries(posts).map(([id, p]) => ({ id, ...p })).sort((a, b) => b.ts - a.ts);
  }
  async addPost(gid, data) {
    const me = await this.ensureAuth(); // rules: post write requires userId === auth.uid
    return this.D.push(this.D.ref(this.db, `community/${gid}`), { ...data, userId: me }).key;
  }
  async toggleLike(gid, postId, uid) {
    const { ref, get, set, remove } = this.D;
    uid = await this.ensureAuth(); // rules: likes/$uid requires auth.uid === $uid
    const path = `community/${gid}/${postId}`;
    const likeSnap = await get(ref(this.db, `${path}/likes/${uid}`));
    const liked = likeSnap.exists();
    if (liked) await remove(ref(this.db, `${path}/likes/${uid}`));
    else await set(ref(this.db, `${path}/likes/${uid}`), true);
    const res = await this.D.runTransaction(ref(this.db, `${path}/likeCount`), v => Math.max(0, (Number(v) || 0) + (liked ? -1 : 1)));
    return { liked: !liked, count: Number(res.snapshot.val()) || 0 };
  }
  async barcodeLookup(code) {
    // Round 27: REST-first + bounded (see searchByBarcode).
    try { return (await restGet(`barcode_index/${code}`)) || null; }
    catch {
      const s = await withTimeout(this.D.get(this.D.ref(this.db, `barcode_index/${code}`)), 3000).catch(() => null);
      return s?.exists() ? s.val() : null;
    }
  }
  /* Round 30: save an Open*Facts library hit into barcode_index so
     the next scan is local. Create-only under the rules (existing
     entries are never overwritten; anonymous users cannot write —
     the caller treats failure as silent). Name/brand are truncated
     to the rules' validate limits (120/60). Source attribution is
     stored with the entry (ODbL). */
  async cacheBarcodeIndex(code, info) {
    const name = String(info?.name || '').trim().slice(0, 120);
    if (!code || !name) return false;
    const prev = await restGet(`barcode_index/${code}`).catch(() => null);
    if (prev) return false;
    await this._write(`barcode_index/${code}`, {
      name,
      image_url: info.image_url || null,
      brand: info.brand ? String(info.brand).slice(0, 60) : null,
      category: info.category || 'general',
      source: info.source || null,
      source_url: info.source_url || null,
      updated_at: Date.now()
    });
    return true;
  }
  get firebaseApp() { return this.app || null; }
  async saveAiCorrection(record) {
    await this.D.push(this.D.ref(this.db, 'ai_corrections'), { ...record, uid: this.auth?.currentUser?.uid || null });
  }
  /* r33: was push().key returned instantly — the UI toasted
     «sent» before/without the write landing, and the write itself
     was doomed: caller passed the local device id as uid while
     rules require newData.uid === auth.uid (and auth != null, but
     nobody signed in). Merchant never saw a report. Now: anonymous
     auth first, uid forced to the auth uid, bounded REST write,
     resolve only after the server accepts. */
  async reportPrice(data) {
    const uid = await this.ensureAuth();
    const id = 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
    await this._write(`reports/${id}`, { ...data, uid, ts: data.ts || Date.now() });
    return id;
  }
  async getReports() {
    // Bounded: newest 200 reports only (round 17 — no unbounded node reads).
    // Round 27: REST-first (Admin sections hung on the SDK transport).
    let v = null;
    try {
      const q = `orderBy=${encodeURIComponent('"ts"')}&limitToLast=200`;
      v = await restGet('reports', { query: q });
    } catch {
      const { ref, get, query, orderByChild, limitToLast } = this.D;
      const s = await withTimeout(get(query(ref(this.db, 'reports'), orderByChild('ts'), limitToLast(200))), 3000).catch(() => null);
      v = s?.exists() ? s.val() : null;
    }
    if (!v) return [];
    return Object.entries(v).map(([id, r]) => ({ id, ...r })).sort((a, b) => b.ts - a.ts);
  }
  async deleteReport(id) { await this._removeRest(`reports/${id}`); }
  /* ── price confirmations + report loop (round 12) ── */
  async confirmPrice(storeId, pid) {
    const uid = await this.ensureAuth();
    const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const path = `price_confirmations/${storeId}/${pid}/${uid}_${day}`;
    const existing = await restGet(path).catch(() => null);
    if (existing != null) return false; // once per device per product per day
    await this._write(path, Date.now());
    return true;
  }
  async getConfirmations(storeId) {
    try {
      return (await restGet(storeId ? `price_confirmations/${storeId}` : 'price_confirmations')) || {};
    } catch { return {}; }
  }
  /* Confirmations for a bounded set of stores (the loaded viewport) —
     replaces the old whole-node read (round 17). */
  async getConfirmationsFor(storeIds) {
    const out = {};
    await Promise.all((storeIds || []).map(async id => {
      const v = await this.getConfirmations(id);
      if (Object.keys(v).length) out[id] = v;
    }));
    return out;
  }
  async getStoreReports(storeId) {
    // Merchant read: rules allow the store owner via the storeId
    // query — authenticated REST (SDK query could hang, panel empty).
    const q = `orderBy=${encodeURIComponent('"storeId"')}&equalTo=${encodeURIComponent(JSON.stringify(storeId))}`;
    const v = await this._restGetAuth('reports', q);
    return Object.entries(v || {}).map(([id, r]) => ({ id, ...r })).sort((a, b) => b.ts - a.ts);
  }
  async resolveReport(id, status) {
    await this._patch(`reports/${id}`, { status, resolved_at: Date.now() });
  }
  async incrementViews(storeId, pid) {
    try {
      await this.D.runTransaction(this.D.ref(this.db, `views/${storeId}/${pid}`), v => (Number(v) || 0) + 1);
    } catch { /* non-critical */ }
  }
  async getViews(storeId) {
    const s = await this.D.get(this.D.ref(this.db, `views/${storeId}`));
    return s.exists() ? s.val() : {};
  }
  /* ── user-created groups (flagship design) ── */
  /* Groups (round 19 security): membership lives in group_members/
     and join requests in group_join_requests/ — private-group member
     lists are no longer world-readable. groups/ holds public
     metadata + a denormalized memberCount. */
  async getGroups() {
    const { ref, get } = this.D;
    // Round 25: the groups node is public metadata — REST-first.
    // Membership subreads stay SDK (auth-scoped) but each is raced
    // at 2s so a stalled transport degrades to memberCount-only
    // cards instead of pinning the whole grid on skeletons.
    const base = await this._restFirst('groups', async () => {
      const s = await get(ref(this.db, 'groups'));
      return s.exists() ? s.val() : {};
    });
    const groups = base || {};
    const me = this.auth?.currentUser?.uid;
    const boundedGet = path => withTimeout(get(ref(this.db, path)), 2000).catch(() => null);
    await Promise.all(Object.entries(groups).map(async ([gid, g]) => {
      const ms = await boundedGet(`group_members/${gid}`);
      if (ms?.exists()) g.members = ms.val();
      else if (me) {
        const mine = await boundedGet(`group_members/${gid}/${me}`);
        if (mine?.exists()) g.members = { [me]: true };
      }
      if (g.owner === me || this._isAdminCache) {
        const jr = await boundedGet(`group_join_requests/${gid}`);
        if (jr?.exists()) g.joinRequests = jr.val();
      }
    }));
    return groups;
  }
  async createGroup(data) {
    const { ref, push, set } = this.D;
    return this._withAuthRetry(async () => {
      const me = await this.ensureAuth(); // rules: groups/$gid requires owner === auth.uid
      const gref = push(ref(this.db, 'groups'));
      await set(gref, { ...data, owner: me, memberCount: 1 }); // awaited: members write must see the group
      await set(ref(this.db, `group_members/${gref.key}/${me}`), true);
      return gref.key;
    });
  }
  async _bumpMemberCount(gid, delta) {
    try { await this.D.runTransaction(this.D.ref(this.db, `groups/${gid}/memberCount`), v => Math.max(0, (Number(v) || 0) + delta)); } catch { /* soft count */ }
  }
  async joinGroup(gid, uid) {
    const me = await this.ensureAuth();
    const target = uid || me;
    const prev = await this.D.get(this.D.ref(this.db, `group_members/${gid}/${target}`)).catch(() => null);
    await this.D.set(this.D.ref(this.db, `group_members/${gid}/${target}`), true);
    if (!prev?.exists()) await this._bumpMemberCount(gid, 1);
  }
  async leaveGroup(gid, uid) {
    const me = await this.ensureAuth();
    const target = uid || me;
    await this.D.remove(this.D.ref(this.db, `group_members/${gid}/${target}`));
    await this._bumpMemberCount(gid, -1);
  }
  async deleteGroup(gid) {
    return this._withAuthRetry(async () => {
      await this.ensureAuth();
      await deleteGroupNodes(this.D, this.db, gid);
    });
  }
  async updateGroup(gid, patch) { return this._withAuthRetry(async () => { await this.ensureAuth(); await this.D.update(this.D.ref(this.db, `groups/${gid}`), patch); }); }
  async requestJoin(gid, uid, alias) { const me = await this.ensureAuth(); await this.D.set(this.D.ref(this.db, `group_join_requests/${gid}/${uid || me}`), { alias: alias || '', ts: Date.now() }); }
  async cancelJoinRequest(gid, uid) { const me = await this.ensureAuth(); await this.D.remove(this.D.ref(this.db, `group_join_requests/${gid}/${uid || me}`)); }
  async approveJoin(gid, uid) {
    await this.ensureAuth();
    await this.D.set(this.D.ref(this.db, `group_members/${gid}/${uid}`), true);
    await this._bumpMemberCount(gid, 1);
    await this.D.remove(this.D.ref(this.db, `group_join_requests/${gid}/${uid}`));
  }
  async rejectJoin(gid, uid) { await this.ensureAuth(); await this.D.remove(this.D.ref(this.db, `group_join_requests/${gid}/${uid}`)); }
  /* Admin migration (round 19): copy legacy groups/$gid/members and
     joinRequests into the restricted nodes; set memberCount. */
  async migrateGroupMembers() {
    const { ref, get, set, update } = this.D;
    const s = await get(ref(this.db, 'groups'));
    if (!s.exists()) return { groups: 0, members: 0 };
    let groups = 0, members = 0;
    for (const [gid, g] of Object.entries(s.val())) {
      const legacyMembers = g.members || {};
      const legacyReqs = g.joinRequests || {};
      if (!Object.keys(legacyMembers).length && !Object.keys(legacyReqs).length && g.memberCount != null) continue;
      const patch = {};
      for (const uid of Object.keys(legacyMembers)) { patch[`group_members/${gid}/${uid}`] = true; members++; }
      for (const [uid, r] of Object.entries(legacyReqs)) patch[`group_join_requests/${gid}/${uid}`] = r;
      patch[`groups/${gid}/memberCount`] = Object.keys(legacyMembers).length;
      patch[`groups/${gid}/members`] = null;
      patch[`groups/${gid}/joinRequests`] = null;
      await update(ref(this.db), patch).catch(() => {});
      groups++;
    }
    return { groups, members };
  }
  async deletePost(gid, postId) { await this.ensureAuth(); await this.D.remove(this.D.ref(this.db, `community/${gid}/${postId}`)); }
  async loadComments(gid, postId) {
    const s = await this.D.get(this.D.ref(this.db, `community/${gid}/${postId}/comments`));
    if (!s.exists()) return [];
    return Object.entries(s.val()).map(([id, c]) => ({ id, ...c })).sort((a, b) => a.ts - b.ts);
  }
  async addComment(gid, postId, data) {
    const me = await this.ensureAuth(); // rules: comment write requires userId === auth.uid
    return this.D.push(this.D.ref(this.db, `community/${gid}/${postId}/comments`), { ...data, userId: me }).key;
  }
  async deleteComment(gid, postId, cid) {
    await this.ensureAuth();
    await this.D.remove(this.D.ref(this.db, `community/${gid}/${postId}/comments/${cid}`));
  }
  async getAllPosts(gids) {
    // Per-group reads: private groups' posts are members-only in the rules,
    // so a root read of /community is no longer permitted. Round 25:
    // each group loads through loadPosts (REST-first, bounded), so one
    // stalled group can no longer hang the whole feed / account badges.
    const ids = gids || Object.keys(await withTimeout(this.getGroups(), 8000).catch(() => ({})));
    const out = [];
    await Promise.all(ids.map(async gid => {
      try {
        const posts = await this.loadPosts(gid);
        for (const p of posts) out.push({ gid, ...p });
      } catch { /* private group the user cannot read */ }
    }));
    return out.sort((a, b) => b.ts - a.ts);
  }
  /* ── missing-product requests ── */
  async addRequest(data) { return this.D.push(this.D.ref(this.db, 'requests'), data).key; }
  async getRequests() {
    let v = null;
    try { v = await restGet('requests'); }
    catch {
      const s = await withTimeout(this.D.get(this.D.ref(this.db, 'requests')), 3000).catch(() => null);
      v = s?.exists() ? s.val() : null;
    }
    if (!v) return [];
    return Object.entries(v).map(([id, r]) => ({ id, ...r })).sort((a, b) => b.ts - a.ts);
  }
  async deleteRequest(id) { await this.D.remove(this.D.ref(this.db, `requests/${id}`)); }
  /* ── admin: VIP / suspension flags ── */
  async setStoreFlags(sid, flags) {
    await this.D.update(this.D.ref(this.db, `stores/${sid}`), { ...flags, updated_at: Date.now() });
  }
}

/* ═══════════════ DEMO (local seed, no production writes) ═══════════════ */
const DEMO_KEY = 'lango_demo_v4';
function demoSeed() {
  const now = Date.now(), day = 86400000;
  const stores = {
    s1: { name: 'سوبرماركت النور', category: 'food', status_mode: 'auto', opening_time: '07:00', closing_time: '23:00', is_open: true, isVip: true, founder: true, phone: '0550123456', whatsapp: '213550123456', has_delivery: true, cod: true, cover_image_url: null, location: { address_name: 'شارع العقيد لطفي، تيارت', lat: 35.3735, lng: 1.3155 }, owner: 'demo-uid', created_at: now - 40 * day, updated_at: now - day, product_names: ['حليب كانديا 1ل', 'زيت عافية 5ل', 'سكر 1كغ', 'قهوة فاكتو 250غ', 'سميد 10كغ'] },
    s2: { name: 'Dirasa', category: 'food', status_mode: 'manual', is_open: true, phone: '0661234567', whatsapp: '213661234567', has_delivery: false, cod: true, cover_image_url: null, location: { address_name: 'حي 200 مسكن، تيارت', lat: 35.3680, lng: 1.3100 }, owner: 'other-1', created_at: now - 30 * day, updated_at: now - 2 * day, product_names: ['قهوة فاكتو 250غ', 'حليب صومام 1ل', 'عجلة أمامية Express'] },
    s3: { name: 'صيدلية الشفاء', category: 'pharmacy', status_mode: '24h', is_open: true, phone: '0555987654', whatsapp: '', has_delivery: true, cod: false, cover_image_url: null, location: { address_name: 'وسط المدينة، تيارت', lat: 35.3750, lng: 1.3200 }, owner: 'other-2', created_at: now - 20 * day, updated_at: now - 3 * day, product_names: ['فيتامين C', 'باراسيتامول 500مغ', 'معقم يدين'] },
    s4: { name: 'محل الأزياء العصرية', category: 'clothing', status_mode: 'auto', opening_time: '09:00', closing_time: '20:00', is_open: false, isVip: true, founder: false, phone: '0770112233', whatsapp: '213770112233', has_delivery: true, cod: true, cover_image_url: null, location: { address_name: 'شارع الاستقلال، تيارت', lat: 35.3700, lng: 1.3180 }, owner: 'other-3', created_at: now - 15 * day, updated_at: now - 5 * day, product_names: ['حذاء رياضي', 'قميص قطني', 'جينز'] },
    s5: { name: 'إلكترونيات التقنية', category: 'electronics', status_mode: 'manual', is_open: true, phone: '0555443322', whatsapp: '213555443322', has_delivery: false, cod: false, cover_image_url: null, location: { address_name: 'حي الجامعة، تيارت', lat: 35.3660, lng: 1.3250 }, owner: 'other-4', created_at: now - 10 * day, updated_at: now - day, product_names: ['سماعات بلوتوث', 'شاحن سريع 25W', 'كابل USB-C'] },
    s6: { name: 'دجاج الشهية', category: 'food', status_mode: 'manual', is_open: false, phone: '', whatsapp: '', has_delivery: false, cod: false, cover_image_url: null, location: { address_name: 'شارع شركة القطقط، تيارت', lat: 35.3620, lng: 1.3080 }, owner: 'other-5', created_at: now - 8 * day, updated_at: now - 6 * day, product_names: ['دجاج كامل 1كغ', 'بيض 30 حبة'] },
    s7: { name: 'كهرومنزلية الأطلس', category: 'appliances', subcategory: 'kitchen_app', status_mode: 'auto', opening_time: '09:00', closing_time: '21:00', is_open: true, phone: '0660778899', whatsapp: '213660778899', has_delivery: true, cod: true, cover_image_url: null, location: { address_name: 'طريق السوقر، تيارت', lat: 35.3690, lng: 1.3220 }, owner: 'other-6', created_at: now - 5 * day, updated_at: now - day, product_names: ['ثلاجة Brandt 400L', 'غسالة Condor 8كغ'] },
    s8: { name: 'سيارات الأطلس', category: 'cars', subcategory: 'cars_sale', status_mode: 'manual', is_open: true, phone: '0770554433', whatsapp: '213770554433', has_delivery: false, cod: false, cover_image_url: null, location: { address_name: 'المنطقة الصناعية، تيارت', lat: 35.3600, lng: 1.3300 }, owner: 'other-7', created_at: now - 3 * day, updated_at: now - day, product_names: ['Hyundai Accent 2021', 'إطار Michelin 195/65 R15'] }
  };
  const products = {
    s1: {
      p1: { name: 'حليب كانديا 1ل', price: 130, offer_price: 120, category: 'food', in_stock: true, hide_price: false, image_url: null, description: 'حليب معقم كامل الدسم', barcode: '6194002800011', created_at: now - 40 * day, updated_at: now - day },
      p2: { name: 'زيت عافية 5ل', price: 950, offer_price: null, category: 'food', in_stock: true, hide_price: false, image_url: null, description: null, barcode: null, created_at: now - 40 * day, updated_at: now - 3 * day },
      p3: { name: 'سكر 1كغ', price: 95, offer_price: null, category: 'food', in_stock: true, hide_price: false, image_url: null, description: null, barcode: null, created_at: now - 40 * day, updated_at: now - 40 * day },
      p4: { name: 'قهوة فاكتو 250غ', price: 250, offer_price: 120, category: 'food', in_stock: true, hide_price: false, image_url: null, description: 'قهوة مطحونة', barcode: null, created_at: now - 40 * day, updated_at: now - day },
      p5: { name: 'سميد 10كغ', price: 780, offer_price: null, category: 'food', in_stock: false, hide_price: false, image_url: null, description: null, barcode: null, created_at: now - 40 * day, updated_at: now - 12 * day }
    },
    s2: {
      p1: { name: 'قهوة فاكتو 250غ', price: 250, offer_price: 135, category: 'food', in_stock: true, hide_price: false, image_url: null, description: null, barcode: null, created_at: now - 30 * day, updated_at: now - 2 * day },
      p2: { name: 'حليب صومام 1ل', price: 30, offer_price: null, category: 'food', in_stock: true, hide_price: false, image_url: null, description: 'كيس حليب', barcode: null, created_at: now - 30 * day, updated_at: now - 2 * day },
      p3: { name: 'عجلة أمامية Express', price: 0, offer_price: null, category: 'general', in_stock: true, hide_price: true, image_url: null, description: 'عجلة أمامية للدراجات', barcode: null, created_at: now - 30 * day, updated_at: now - 30 * day }
    },
    s3: {
      p1: { name: 'فيتامين C', price: 450, offer_price: 390, category: 'pharmacy', in_stock: true, hide_price: false, image_url: null, description: 'أقراص فوارة 20 حبة', barcode: null, created_at: now - 20 * day, updated_at: now - day },
      p2: { name: 'باراسيتامول 500مغ', price: 180, offer_price: null, category: 'pharmacy', in_stock: true, hide_price: false, image_url: null, description: null, barcode: null, created_at: now - 20 * day, updated_at: now - 3 * day },
      p3: { name: 'معقم يدين', price: 220, offer_price: null, category: 'pharmacy', in_stock: false, hide_price: false, image_url: null, description: null, barcode: null, created_at: now - 20 * day, updated_at: now - 9 * day }
    },
    s4: {
      p1: { name: 'حذاء رياضي', price: 4500, offer_price: 3600, category: 'clothing', in_stock: true, hide_price: false, image_url: null, description: 'مقاسات 40-45', barcode: null, created_at: now - 15 * day, updated_at: now - 2 * day },
      p2: { name: 'قميص قطني', price: 1800, offer_price: null, category: 'clothing', in_stock: true, hide_price: false, image_url: null, description: null, barcode: null, created_at: now - 15 * day, updated_at: now - 5 * day },
      p3: { name: 'جينز', price: 3200, offer_price: 2900, category: 'clothing', in_stock: true, hide_price: false, image_url: null, description: null, barcode: null, created_at: now - 15 * day, updated_at: now - day }
    },
    s5: {
      p1: { name: 'سماعات بلوتوث', price: 2800, offer_price: 2200, category: 'electronics', in_stock: true, hide_price: false, image_url: null, description: 'بطارية 30 ساعة', barcode: null, created_at: now - 10 * day, updated_at: now - day },
      p2: { name: 'شاحن سريع 25W', price: 1200, offer_price: null, category: 'electronics', in_stock: true, hide_price: false, image_url: null, description: null, barcode: null, created_at: now - 10 * day, updated_at: now - day },
      p3: { name: 'كابل USB-C', price: 500, offer_price: 350, category: 'electronics', in_stock: true, hide_price: false, image_url: null, description: '1 متر مضفر', barcode: null, created_at: now - 10 * day, updated_at: now - 4 * day }
    },
    s6: {
      p1: { name: 'دجاج كامل 1كغ', price: 420, offer_price: null, category: 'food', in_stock: true, hide_price: false, image_url: null, description: null, barcode: null, created_at: now - 8 * day, updated_at: now - 6 * day },
      p2: { name: 'بيض 30 حبة', price: 550, offer_price: 480, category: 'food', in_stock: true, hide_price: false, image_url: null, description: null, barcode: null, created_at: now - 8 * day, updated_at: now - 6 * day }
    },
    s7: {
      p1: { name: 'ثلاجة Brandt 400L', price: 98000, offer_price: 89000, category: 'appliances', subcategory: 'kitchen_app', specs: { brand: 'Brandt', warranty: 'سنتان', energy: 'A+' }, in_stock: true, hide_price: false, image_url: null, description: 'ثلاجة نوفروست 400 لتر', barcode: null, created_at: now - 5 * day, updated_at: now - day },
      p2: { name: 'غسالة Condor 8كغ', price: 72000, offer_price: null, category: 'appliances', subcategory: 'laundry', specs: { brand: 'Condor', warranty: 'سنة', energy: 'A' }, in_stock: true, hide_price: false, image_url: null, description: null, barcode: null, created_at: now - 5 * day, updated_at: now - day }
    },
    s8: {
      p1: { name: 'Hyundai Accent 2021', price: 2850000, offer_price: null, category: 'cars', subcategory: 'cars_sale', specs: { year: '2021', mileage: '45000 كم', fuel: 'بنزين', transmission: 'أوتوماتيك' }, in_stock: true, hide_price: false, image_url: null, description: 'حالة ممتازة، صيانة دورية', barcode: null, created_at: now - 3 * day, updated_at: now - day },
      p2: { name: 'إطار Michelin 195/65 R15', price: 14500, offer_price: 12900, category: 'cars', subcategory: 'car_parts', specs: { year: '2024' }, in_stock: true, hide_price: false, image_url: null, description: null, barcode: null, created_at: now - 3 * day, updated_at: now - day }
    }
  };
  const history = {
    s1: { p1: [{ price: 140, ts: now - 20 * day }, { price: 135, ts: now - 10 * day }, { price: 130, ts: now - 5 * day }, { price: 120, ts: now - day }],
          p4: [{ price: 250, ts: now - 20 * day }, { price: 180, ts: now - 8 * day }, { price: 120, ts: now - day }] }
  };
  const ratings = {
    s1: { u_a: { stars: 5, comment: 'أسعار ممتازة والتوصيل سريع', ts: now - 2 * day }, u_b: { stars: 4, comment: 'محل نظيف ومنظم', ts: now - 5 * day } },
    s2: { u_c: { stars: 3, comment: 'القهوة رخيصة لكن المحل صغير', ts: now - 3 * day } }
  };
  const community = {
    food: {
      c1: { alias: 'زبون_1024', userId: 'u_x', text: 'ننصحكم بهذا المنتج، حليب كانديا بـ 120 د.ج عند سوبرماركت النور، أرخص من كل المحلات المجاورة', stars: 5, imageUrl: null, storeId: 's1', storeName: 'سوبرماركت النور', ts: now - 3 * 3600000, likeCount: 4, likes: {} },
      c2: { alias: 'عضو_77', userId: 'u_y', text: 'قهوة فاكتو نزلت لـ 120 د.ج، عرض يستحق', stars: 4, imageUrl: null, storeId: 's1', storeName: 'سوبرماركت النور', ts: now - 26 * 3600000, likeCount: 2, likes: {} }
    },
    deals: {
      c1: { alias: 'شخص_490', userId: 'u_z', text: 'تخفيض 52% على قهوة فاكتو! من 250 إلى 120 د.ج', stars: 5, imageUrl: null, storeId: 's1', storeName: 'سوبرماركت النور', ts: now - 5 * 3600000, likeCount: 7, likes: {},
            comments: { m1: { alias: 'زبون_1024', userId: 'u_x', text: 'جربتها، سعر ممتاز فعلًا', ts: now - 4 * 3600000 }, m2: { alias: 'عضو_77', userId: 'u_y', text: 'العرض حتى متى؟', ts: now - 3 * 3600000 } } }
    },
    clothing: {
      c1: { alias: 'زبون_55', userId: 'u_w', text: 'أحذية رياضية بتخفيض مليح عند محل الأزياء العصرية', stars: 4, imageUrl: null, storeId: 's4', storeName: 'محل الأزياء العصرية', ts: now - 2 * day, likeCount: 1, likes: {} }
    },
    g_coffee: {
      c1: { alias: 'عاشق_قهوة', userId: 'u_c1', text: 'أين أجد قهوة مختصة في تيارت؟ جربت فاكتو عند النور وكانت جيدة', stars: 4, imageUrl: null, storeId: 's1', storeName: 'سوبرماركت النور', ts: now - 8 * 3600000, likeCount: 3, likes: {} }
    }
  };
  const groups = {
    g_coffee: { name: 'عشاق القهوة في تيارت', desc: 'أفضل القهوة وأرخص الأسعار في تيارت', icon: 'coffee', category: 'food', city: 'تيارت', owner: 'u_c1', created_at: now - 12 * day, memberCount: 3 },
    g_furn: { name: 'أثاث منزلي رخيص', desc: 'عروض الأثاث المستعمل والجديد', icon: 'armchair', category: 'furniture', city: 'الجزائر العاصمة', owner: 'u_f1', created_at: now - 6 * day, memberCount: 1 }
  };
  const requests = {
    q1: { product: 'حليب خالٍ من اللاكتوز', city: 'تيارت', note: 'أبحث عنه منذ أسبوع', alias: 'زبون_1024', ts: now - 2 * day }
  };
  return { stores, products, history, ratings, community, groups, requests,
           reports: {
             rp1: { storeId: 's1', productId: 'p3', productName: 'سكر 1كغ', storeName: 'سوبرماركت النور', price: 95, correctPrice: 110, uid: 'u_r1', alias: 'زبون_9', status: 'open', ts: now - 2 * day },
             rp2: { storeId: 's1', productId: 'p3', productName: 'سكر 1كغ', storeName: 'سوبرماركت النور', price: 95, correctPrice: 110, uid: 'u_r2', alias: 'زبون_31', status: 'open', ts: now - day },
             rp3: { storeId: 's1', productId: 'p3', productName: 'سكر 1كغ', storeName: 'سوبرماركت النور', price: 95, correctPrice: null, uid: 'u_r3', alias: 'زبون_77', status: 'open', ts: now - 5 * 3600000 }
           },
           price_confirmations: { s1: { p1: { 'u_a_20261215': now - 2 * day, 'u_b_20261215': now - 2 * day, 'u_c_20261216': now - day, 'u_d_20261216': now - day }, p4: { 'u_a_20261216': now - day, 'u_e_20261216': now - day, 'u_f_20261216': now - day, 'u_g_20261217': now }, p2: { 'u_h_20261217': now, 'u_i_20261217': now } } },
           views: { s1: { p1: 42, p4: 87 } },
           admins: { 'demo-uid': true },
           barcode_index: { '6194002800011': { name: 'حليب كانديا 1ل', image_url: null, brand: 'Candia', updated_at: now } } };
}

class DemoData {
  constructor() {
    try { this.db = JSON.parse(localStorage.getItem(DEMO_KEY)) || demoSeed(); }
    catch { this.db = demoSeed(); }
    if (!this.db.admins) this.db.admins = { 'demo-uid': true }; // migrate pre-admins demo saves
    // Round 19 nodes.
    for (const k of ['photos', 'price_suggestions', 'ai_usage', 'follows', 'store_followers', 'notifications', 'stats'])
      if (!this.db[k]) this.db[k] = {};
    // Round 20 nodes.
    for (const k of ['watchlist', 'product_watchers', 'points', 'referrals', 'referral_credits', 'ai_bonus'])
      if (!this.db[k]) this.db[k] = {};
    if (!this.db.meta) this.db.meta = { storeCounter: 0 };
    // Round 19 security: membership moved to group_members.
    if (!this.db.group_members) {
      this.db.group_members = { g_coffee: { u_c1: true, u_x: true, u_y: true }, g_furn: { u_f1: true } };
      for (const [gid, g] of Object.entries(this.db.groups || {})) {
        if (g.members) { this.db.group_members[gid] = g.members; g.memberCount = Object.keys(g.members).length; delete g.members; }
        if (g.joinRequests) { this.db.group_join_requests = this.db.group_join_requests || {}; this.db.group_join_requests[gid] = g.joinRequests; delete g.joinRequests; }
      }
    }
    // Round 19 tier migration: ranks by creation order (s2 stays a
    // manual VIP grant so demo shows every tier state).
    {
      const stores = Object.entries(this.db.stores || {}).sort((a, b) => (a[1].created_at || 0) - (b[1].created_at || 0));
      let rank = 0;
      for (const [sid, s] of stores) {
        if (s.tierRank) { rank = Math.max(rank, s.tierRank); continue; }
        if (sid === 's2') { s.tier = 'vip'; s.tierRank = 150; s.tierUntil = (s.created_at || Date.now()) + VIP_MS; }
        else { rank++; s.tierRank = rank; s.tier = tierForRank(rank); s.tierUntil = (s.created_at || Date.now()) + FOUNDER_MS; }
        s.lastPriceUpdateAt = s.updated_at || s.created_at || Date.now();
      }
      this.db.meta.storeCounter = Math.max(this.db.meta.storeCounter || 0, rank);
      this.db.meta.rankClaims = this.db.meta.rankClaims || {};
      for (const [sid, s] of stores) if (s.tierRank) this.db.meta.rankClaims[s.tierRank] = { uid: s.owner, sid, ts: s.created_at || Date.now() };
    }
    // Round 19 offers migration: grandfather one legacy offer per
    // eligible store (mirrors the live admin backfill).
    for (const [sid, s] of Object.entries(this.db.stores || {})) {
      if (s.testStore || s.lastOfferAt || !tierOf(s) || !tierActive(s)) continue;
      const prods = this.db.products?.[sid] || {};
      if (hasFeaturedOffer(prods)) continue;
      const chosen = legacyFeaturedOffer(prods);
      if (!chosen) continue;
      const [pid, p] = chosen;
      for (const [opid, op] of Object.entries(prods)) if (isLegacyOffer(op)) op.offerFeatured = opid === pid;
      s.lastOfferAt = p.updated_at || p.created_at || Date.now();
    }
    // Round 17 migration: geohash on every store + product_index entries,
    // mirroring what live saves now write.
    for (const s of Object.values(this.db.stores || {}))
      if (s.location?.lat != null && !s.geohash) s.geohash = geohashEncode(s.location.lat, s.location.lng, 9);
    if (!this.db.product_index) {
      this.db.product_index = {};
      for (const [sid, prods] of Object.entries(this.db.products || {}))
        for (const [pid, p] of Object.entries(prods)) Object.assign(this.db.product_index, productIndexEntries(sid, pid, p));
    }
    this.user = null; this.authCbs = []; this.storesCbs = [];
    this._save();
  }
  _save() { try { localStorage.setItem(DEMO_KEY, JSON.stringify(this.db)); } catch { /* ignore */ } }
  _emitStores() { this.storesCbs.forEach(cb => cb(structuredClone(this.db.stores))); }
  async init() { /* nothing */ }
  /* Viewport load (demo mirror): only stores inside the requested cells
     leave the "database" — same contract as the live geohash queries. */
  async getStoresInCells(cells, bounds, cap = VIEWPORT_STORE_CAP) {
    // RTDB-semantics mirror: orderByChild('geohash') range + limit,
    // nearest-first walk with subdivision (same code as live), then
    // the cheap legacy path for stores without a geohash field.
    const entries = Object.entries(this.db.stores).filter(([, s]) => s.location);
    const queryCell = async (cell, limit) => {
      const hit = entries
        .filter(([, s]) => s.geohash && s.geohash.startsWith(cell))
        .sort((a, b) => a[1].geohash < b[1].geohash ? -1 : a[1].geohash > b[1].geohash ? 1 : (a[0] < b[0] ? -1 : 1))
        .slice(0, limit);
      const out = {};
      for (const [id, s] of hit) out[id] = structuredClone(s);
      return out;
    };
    const { merged, fetched, queries } = await fetchNearestStores({ queryCell, cells, bounds, cap });
    let f = fetched;
    for (const [id, s] of entries) {
      if (s.geohash) continue;
      f++;
      if (!merged[id] && boundsContain(bounds, s.location.lat, s.location.lng)) merged[id] = structuredClone(s);
    }
    let out = merged;
    const ids = Object.keys(merged);
    if (ids.length > cap) {
      const cLat = (bounds.south + bounds.north) / 2, cLng = (bounds.west + bounds.east) / 2;
      ids.sort((a, b) => calcDist(cLat, cLng, merged[a].location.lat, merged[a].location.lng) - calcDist(cLat, cLng, merged[b].location.lat, merged[b].location.lng));
      out = {};
      for (const id of ids.slice(0, cap)) out[id] = merged[id];
    }
    return { stores: out, queries: queries + 1, fetched: f };
  }
  async getStore(id) { return this.db.stores[id] ? structuredClone(this.db.stores[id]) : null; }
  async getStoresPage(afterKey = null, limit = 100) {
    const keys = Object.keys(this.db.stores).sort();
    const start = afterKey ? keys.indexOf(afterKey) + 1 : 0;
    const page = keys.slice(start, start + limit);
    const stores = {};
    for (const k of page) stores[k] = structuredClone(this.db.stores[k]);
    return { stores, lastKey: page.length ? page[page.length - 1] : afterKey, done: start + page.length >= keys.length };
  }
  async searchProductIndex(qNorm, limit = 50) {
    const q = normSearch(qNorm);
    if (!q) return [];
    const prefixes = searchPrefixes(qNorm);
    const out = [], seen = new Set();
    for (const e of Object.values(this.db.product_index || {})) {
      if (prefixes.some(p => (e.name_lc || '').startsWith(p)) && !seen.has(e.pid)) { seen.add(e.pid); out.push(structuredClone(e)); }
    }
    return rankMatches(qNorm, out).map(x => x.e).slice(0, limit);
  }
  async countProductIndex() {
    const seen = new Set(Object.keys(this.db.product_index || {}).map(k => k.split('__')[0]));
    return { count: seen.size, capped: false };
  }
  async getProducts(sid) { return structuredClone(this.db.products[sid] || {}); }
  async saveStore(data, existingId) {
    const sid = existingId || 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    if (data.location?.lat != null && data.location?.lng != null)
      data = { ...data, geohash: geohashEncode(data.location.lat, data.location.lng, 9) };
    // Referral (round 20 demo mirror).
    let refSid = null;
    if (!existingId && !data.testStore && !data.branchOf) {
      try { refSid = localStorage.getItem('lango_ref') || null; } catch { /* ignore */ }
      if (refSid && refSid !== sid) data = { ...data, referredBy: refSid };
      else refSid = null;
    }
    if (isDataUrl(data.cover_image_url)) {
      const thumb = await makeThumb(data.cover_image_url);
      if (thumb) {
        this.db.photos[sid] = { full: data.cover_image_url, thumb, updated_at: Date.now() };
        data = { ...data, cover_image_url: null, photoThumb: thumb, photoRef: `photos/${sid}` };
      }
    }
    this.db.stores[sid] = { ...(this.db.stores[sid] || {}), ...data };
    if (!existingId && !data.testStore) {
      if (data.branchOf) {
        const main = this.db.stores[data.branchOf];
        const tier = tierOf(main);
        if (tier) { this.db.stores[sid].tier = tier; this.db.stores[sid].tierUntil = main.tierUntil || null; }
      } else {
        const rank = (this.db.meta.storeCounter = (this.db.meta.storeCounter || 0) + 1);
        this.db.meta.rankClaims = this.db.meta.rankClaims || {};
        this.db.meta.rankClaims[rank] = { uid: data.owner, sid, ts: Date.now() };
        const tier = tierForRank(rank);
        this.db.stores[sid].tierRank = rank;
        this.db.stores[sid].lastPriceUpdateAt = Date.now();
        if (tier) { this.db.stores[sid].tier = tier; this.db.stores[sid].tierUntil = Date.now() + (tier === 'founder' ? FOUNDER_MS : VIP_MS); }
      }
    }
    if (refSid) {
      const inviter = this.db.stores[refSid];
      if (inviter && !inviter.testStore && inviter.owner !== data.owner) {
        this.db.referrals[refSid] = this.db.referrals[refSid] || {};
        this.db.referrals[refSid][sid] = { inviterUid: inviter.owner, inviteeUid: data.owner, status: 'pending', ts: Date.now() };
      }
      try { localStorage.removeItem('lango_ref'); } catch { /* ignore */ }
    }
    this._save(); this._emitStores();
    return sid;
  }
  async deleteStore(sid, ownerUid) {
    // Round 26 (demo mirror of the phased Firebase cleanup): every
    // node the store owns goes, including product photos, price
    // suggestions and the rank claim; failures are returned, and
    // the store record itself is the only fatal step.
    const failures = [];
    const attempt = (label, fn) => { try { fn(); } catch (e) { failures.push({ label, error: e?.message || 'error' }); } };
    const store = this.db.stores[sid];
    const pids = Object.keys(this.db.products[sid] || {});
    attempt('products', () => delete this.db.products[sid]);
    attempt('photos', () => { delete this.db.photos?.[sid]; });
    for (const pid of pids) attempt(`photo:${pid}`, () => { delete this.db.photos?.products?.[pid]; });
    attempt('product_index', () => {
      if (!this.db.product_index) return;
      const pidSet = new Set(pids);
      for (const [k, e] of Object.entries(this.db.product_index))
        if (e?.storeId === sid || pidSet.has(k.split('__')[0])) delete this.db.product_index[k];
    });
    const owner = ownerUid || store?.owner;
    if (owner) attempt('sellers', () => { delete this.db.sellers?.[owner]?.stores?.[sid]; });
    delete this.db.stores[sid];
    attempt('ratings', () => delete this.db.ratings[sid]);
    for (const node of ['history', 'price_confirmations', 'views', 'stats', 'store_followers', 'product_watchers', 'referrals', 'referral_credits'])
      attempt(node, () => { delete this.db[node]?.[sid]; });
    if (store?.referredBy) attempt('referral-invitee', () => { delete this.db.referrals?.[store.referredBy]?.[sid]; });
    attempt('price_suggestions', () => {
      for (const [id, s] of Object.entries(this.db.price_suggestions || {})) if (s?.sid === sid) delete this.db.price_suggestions[id];
    });
    if (store?.tierRank) attempt('rankClaim', () => { delete this.db.meta?.rankClaims?.[store.tierRank]; });
    this._save(); this._emitStores();
    return { failures };
  }
  async saveProduct(storeId, data, existingId, prevPrice) {
    this.db.products[storeId] = this.db.products[storeId] || {};
    const pid = existingId || 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    if (existingId && !isDataUrl(data.image_url) && !data.image_ref && !(typeof data.image_url === 'string' && data.image_url)) {
      const prev = this.db.products[storeId][pid];
      if (prev) data = { ...data, image_url: prev.image_url ?? null, image_thumb: prev.image_thumb ?? null, image_ref: prev.image_ref ?? null };
    }
    const store = this.db.stores[storeId];
    const hasOff = data.offer_price != null && data.price > 0 && data.offer_price < data.price;
    const gate = hasOff ? offerGate(store) : { featured: false, nextAt: null };
    data = { ...data, offerFeatured: gate.featured };
    this.db.products[storeId][pid] = data;
    const eff = data.offer_price && data.offer_price < data.price ? data.offer_price : data.price;
    const priceChanged = !data.hide_price && eff > 0 && eff !== prevPrice;
    if (priceChanged) {
      this.db.history[storeId] = this.db.history[storeId] || {};
      this.db.history[storeId][pid] = [...(this.db.history[storeId][pid] || []), { price: eff, ts: Date.now() }];
    }
    if (data.barcode && data.barcode.length > 4)
      this.db.barcode_index[data.barcode] = { name: data.name, image_url: data.image_thumb || data.image_url || this.db.barcode_index[data.barcode]?.image_url || null, brand: data.brand || null, updated_at: Date.now() };
    if (store) {
      store.product_names = Object.values(this.db.products[storeId]).map(p => p.name).filter(Boolean);
      if (priceChanged) store.lastPriceUpdateAt = Date.now();
      if (gate.featured) store.lastOfferAt = Date.now();
    }
    this.db.product_index = this.db.product_index || {};
    Object.assign(this.db.product_index, productIndexEntries(storeId, pid, data, storeCurrency(store)));
    if (isDataUrl(data.image_url)) {
      const thumb = await makeThumb(data.image_url);
      if (thumb) {
        this.db.photos.products = this.db.photos.products || {};
        this.db.photos.products[pid] = { full: data.image_url, thumb, updated_at: Date.now() };
        this.db.products[storeId][pid] = { ...data, image_url: null, image_thumb: thumb, image_ref: `photos/products/${pid}` };
      }
    }
    if (priceChanged && prevPrice != null && eff > 0 && eff < prevPrice)
      await this.notifyWatchers(storeId, pid, eff, prevPrice).catch(() => {});
    if (eff > 0 && !data.hide_price) await this.maybeCreditReferral(storeId).catch(() => {});
    this._save(); this._emitStores();
    return { pid, all: structuredClone(this.db.products[storeId]), offerFeatured: gate.featured, nextOfferAt: gate.nextAt };
  }
  async deleteProduct(storeId, pid) {
    delete this.db.products[storeId]?.[pid];
    if (this.db.photos?.products) delete this.db.photos.products[pid];
    for (const node of ['history', 'views', 'product_watchers'])
      if (this.db[node]?.[storeId]) delete this.db[node][storeId][pid];
    if (this.db.product_index) for (const k of Object.keys(this.db.product_index)) if (k === pid || k.startsWith(pid + '__')) delete this.db.product_index[k];
    if (this.db.stores[storeId])
      this.db.stores[storeId].product_names = Object.values(this.db.products[storeId] || {}).map(p => p.name).filter(Boolean);
    this._save(); this._emitStores();
    return structuredClone(this.db.products[storeId] || {});
  }
  async getPhoto(refPath) {
    if (!refPath) return null;
    const parts = refPath.split('/');
    let node = this.db;
    for (const p of parts) node = node?.[p];
    return node?.full || null;
  }
  async backfillStore(sid, store) {
    const s = this.db.stores[sid];
    if (!s) return { geo: false, photos: 0, cur: false, test: false };
    let photos = 0, geo = false, cur = false, test = false;
    if (s.location?.lat != null && !s.geohash) { s.geohash = geohashEncode(s.location.lat, s.location.lng, 9); geo = true; }
    if (!s.currency) {
      const c = s.location?.country && CURRENCY_BY_COUNTRY[s.location.country];
      if (c) { s.currency = c; cur = true; }
    }
    if (s.owner === TEST_OWNER_UID && !s.testStore) { s.testStore = true; test = true; }
    if (isDataUrl(s.cover_image_url)) {
      const thumb = await makeThumb(s.cover_image_url);
      if (thumb) { this.db.photos[sid] = { full: s.cover_image_url, thumb, updated_at: Date.now() }; s.cover_image_url = null; s.photoThumb = thumb; s.photoRef = `photos/${sid}`; photos++; }
    }
    for (const [pid, p] of Object.entries(this.db.products[sid] || {})) {
      if (!isDataUrl(p.image_url)) continue;
      const thumb = await makeThumb(p.image_url);
      if (!thumb) continue;
      this.db.photos.products = this.db.photos.products || {};
      this.db.photos.products[pid] = { full: p.image_url, thumb, updated_at: Date.now() };
      p.image_url = null; p.image_thumb = thumb; p.image_ref = `photos/products/${pid}`; photos++;
    }
    this._save();
    return { geo, photos, cur, test };
  }
  async purgeOrphanIndex() {
    const live = new Set(Object.keys(this.db.stores || {}));
    const counts = { index: 0, products: 0, claims: 0, ratings: 0, photos: 0, productPhotos: 0, satellites: 0, suggestions: 0, total: 0 };
    for (const [k, e] of Object.entries(this.db.product_index || {}))
      if (!live.has(e?.storeId)) { delete this.db.product_index[k]; counts.index++; }
    for (const sid of Object.keys(this.db.products || {}))
      if (!live.has(sid)) { delete this.db.products[sid]; counts.products++; }
    for (const [r, c] of Object.entries(this.db.meta?.rankClaims || {}))
      if (c && !live.has(c.sid)) { delete this.db.meta.rankClaims[r]; counts.claims++; }
    const sweep = node => {
      let n = 0;
      for (const sid of Object.keys(this.db[node] || {}))
        if (!live.has(sid)) { delete this.db[node][sid]; n++; }
      return n;
    };
    counts.ratings = sweep('ratings');
    for (const sid of Object.keys(this.db.photos || {}))
      if (sid !== 'products' && !live.has(sid)) { delete this.db.photos[sid]; counts.photos++; }
    for (const node of ['history', 'price_confirmations', 'views', 'stats', 'store_followers', 'product_watchers', 'referrals', 'referral_credits'])
      counts.satellites += sweep(node);
    const livePids = new Set();
    for (const sid of live) Object.keys(this.db.products?.[sid] || {}).forEach(pid => livePids.add(pid));
    for (const pid of Object.keys(this.db.photos?.products || {}))
      if (!livePids.has(pid)) { delete this.db.photos.products[pid]; counts.productPhotos++; }
    for (const [id, s] of Object.entries(this.db.price_suggestions || {}))
      if (s && !live.has(s.sid)) { delete this.db.price_suggestions[id]; counts.suggestions++; }
    counts.total = counts.index + counts.products + counts.claims + counts.ratings + counts.photos + counts.productPhotos + counts.satellites + counts.suggestions;
    this._save();
    return counts;
  }
  async backfillAllStores(onProgress) {
    const totals = { stores: 0, geo: 0, photos: 0, currencies: 0, ranks: 0, offers: 0, repaired: 0, indexed: 0, failed: 0, failedNames: [], purged: 0 };
    try { const p = await this.purgeOrphanIndex(); totals.purged = p.total ?? (p.index + p.products + p.claims); } catch { /* best-effort */ }
    const all = Object.entries(this.db.stores);
    for (const [sid, s] of all) {
      totals.stores++;
      onProgress?.(totals.stores, all.length);
      try {
        const r = await this.backfillStore(sid, s);
        if (r.geo) totals.geo++;
        totals.photos += r.photos;
        if (r.cur) totals.currencies++;
      } catch { totals.failed++; totals.failedNames.push(s.name || sid); }
    }
    // Round 20 repair part 1 (demo mirror): test stores hold no rank.
    for (const [sid, s] of all) {
      if ((s.testStore || s.owner === TEST_OWNER_UID) && s.tierRank) {
        if (this.db.meta.rankClaims) delete this.db.meta.rankClaims[s.tierRank];
        s.tierRank = null; s.tier = null; s.tierUntil = null;
        totals.repaired++;
      }
    }
    const real = all.filter(([, s]) => !s.testStore && s.owner !== TEST_OWNER_UID && !s.branchOf)
      .sort((a, b) => (a[1].created_at || 0) - (b[1].created_at || 0));
    let counter = Math.max(0, ...real.map(([, s]) => s.tierRank || 0));
    for (const [, s] of real) {
      if (s.tierRank) continue;
      counter++;
      const tier = tierForRank(counter);
      s.tierRank = counter;
      s.lastPriceUpdateAt = s.lastPriceUpdateAt || s.updated_at || s.created_at || Date.now();
      if (tier) { s.tier = tier; s.tierUntil = (s.created_at || Date.now()) + (tier === 'founder' ? FOUNDER_MS : VIP_MS); }
      totals.ranks++;
    }
    this.db.meta.storeCounter = counter;
    // Round 20 repair part 2 (demo mirror): tier band consistency +
    // product_index refresh with category/barcode.
    for (const [, s] of real) {
      if (!s.tierRank) continue;
      const expected = tierForRank(s.tierRank);
      if (expected && s.tier !== expected) {
        s.tier = expected;
        if (!s.tierUntil) s.tierUntil = (s.created_at || Date.now()) + (expected === 'founder' ? FOUNDER_MS : VIP_MS);
        totals.repaired++;
      }
    }
    this.db.product_index = this.db.product_index || {};
    for (const [sid, s] of all) {
      for (const [pid, p] of Object.entries(this.db.products[sid] || {})) {
        Object.assign(this.db.product_index, productIndexEntries(sid, pid, p, storeCurrency(s)));
        totals.indexed++;
      }
    }
    for (const [sid, s] of all) {
      if (s.testStore || s.owner === TEST_OWNER_UID || s.lastOfferAt || !tierOf(s) || !tierActive(s)) continue;
      const prods = this.db.products[sid] || {};
      if (hasFeaturedOffer(prods)) continue;
      const chosen = legacyFeaturedOffer(prods);
      if (!chosen) continue;
      const [pid, p] = chosen;
      for (const [opid, op] of Object.entries(prods)) if (isLegacyOffer(op)) op.offerFeatured = opid === pid;
      s.lastOfferAt = p.updated_at || p.created_at || Date.now();
      totals.offers++;
    }
    this._save(); this._emitStores();
    return totals;
  }
  async renewTier(sid) {
    const s = this.db.stores[sid];
    const tier = tierOf(s);
    if (!tier || !s.tierUntil) return;
    s.tierUntil += tier === 'founder' ? FOUNDER_MS : VIP_MS;
    this._save(); this._emitStores();
  }
  async setTier(sid, tier) {
    const s = this.db.stores[sid];
    if (!s) return;
    s.tier = tier || null;
    s.tierUntil = tier ? Date.now() + (tier === 'founder' ? FOUNDER_MS : VIP_MS) : null;
    this._save(); this._emitStores();
  }
  async getStoreCounter() { return this.db.meta.storeCounter || 0; }
  async getContactEmail() { return this.db.meta.contactEmail || null; }
  async setContactEmail(email) { this.db.meta.contactEmail = email || null; }
  async getRankClaims() { return structuredClone(this.db.meta?.rankClaims || {}); }
  async getFounders() {
    return Object.entries(this.db.stores)
      .filter(([, s]) => tierOf(s) === 'founder')
      .sort((a, b) => (a[1].tierRank || 0) - (b[1].tierRank || 0))
      .map(([id, s]) => ({ id, ...structuredClone(s) }));
  }
  async suggestPrice(sid, pid, price) {
    const uid = await this.ensureAuth();
    const id = 'sug' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    this.db.price_suggestions[id] = { sid, pid, price, uid, ts: Date.now() };
    this._save();
    return id;
  }
  async getSuggestionsForStore(sid) {
    return Object.entries(this.db.price_suggestions).filter(([, v]) => v.sid === sid && !v.status)
      .map(([id, v]) => ({ id, ...v })).sort((a, b) => b.ts - a.ts);
  }
  async confirmSuggestion(id) {
    const sug = this.db.price_suggestions[id];
    if (!sug) return null;
    const p = this.db.products[sug.sid]?.[sug.pid];
    if (!p) { delete this.db.price_suggestions[id]; this._save(); return null; }
    const prevEff = (p.offer_price != null && p.offer_price < p.price) ? p.offer_price : p.price;
    const data = { ...p, price: sug.price, offer_price: (p.offer_price != null && p.offer_price < sug.price) ? p.offer_price : null, hide_price: false, updated_at: Date.now() };
    const res = await this.saveProduct(sug.sid, data, sug.pid, prevEff);
    sug.status = 'accepted'; sug.acceptedAt = Date.now(); // round 20: proof for points
    this._save();
    return res;
  }
  async dismissSuggestion(id) { delete this.db.price_suggestions[id]; this._save(); }
  async getAiUsage(uid, month) { return Number(this.db.ai_usage[uid]?.[month]) || 0; }
  async bumpAiUsage(uid, month) {
    this.db.ai_usage[uid] = this.db.ai_usage[uid] || {};
    this.db.ai_usage[uid][month] = (Number(this.db.ai_usage[uid][month]) || 0) + 1;
    this._save();
    return this.db.ai_usage[uid][month];
  }
  async followStore(sid) {
    const uid = await this.ensureAuth();
    const ts = Date.now();
    (this.db.follows[uid] = this.db.follows[uid] || {})[sid] = ts;
    (this.db.store_followers[sid] = this.db.store_followers[sid] || {})[uid] = ts;
    this._save();
  }
  async unfollowStore(sid) {
    const uid = await this.ensureAuth();
    if (this.db.follows[uid]) delete this.db.follows[uid][sid];
    if (this.db.store_followers[sid]) delete this.db.store_followers[sid][uid];
    this._save();
  }
  async getMyFollows() { const uid = await this.ensureAuth(); return Object.keys(this.db.follows[uid] || {}); }
  async getFollowerCount(sid) { return Object.keys(this.db.store_followers[sid] || {}).length; }
  async notifyFollowers(sid, text) {
    const uids = Object.keys(this.db.store_followers[sid] || {}).slice(0, 500);
    const store = this.db.stores[sid];
    for (const uid of uids) {
      const id = 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
      (this.db.notifications[uid] = this.db.notifications[uid] || {})[id] = { sid, storeName: store?.name || '', text, ts: Date.now(), read: false };
    }
    if (store) store.lastNotifyAt = Date.now();
    this._save(); this._emitStores();
    return uids.length;
  }
  async getMyNotifications() {
    const uid = await this.ensureAuth();
    return Object.entries(this.db.notifications[uid] || {}).map(([id, v]) => ({ id, ...v })).sort((a, b) => b.ts - a.ts);
  }
  async markNotificationsRead() {
    const uid = await this.ensureAuth();
    for (const v of Object.values(this.db.notifications[uid] || {})) v.read = true;
    this._save();
  }
  async bumpStoreStat(sid, field) {
    this.db.stats[sid] = this.db.stats[sid] || {};
    this.db.stats[sid][field] = (Number(this.db.stats[sid][field]) || 0) + 1;
    this._save();
  }
  async getStoreStats(sid) { return { ...(this.db.stats[sid] || {}) }; }
  /* ── Round 20 demo mirrors ── */
  async watchProduct(sid, pid, { name = '', target = null, watchedPrice = null } = {}) {
    const uid = await this.ensureAuth();
    const entry = { sid, pid, name: String(name || '').slice(0, 120), ts: Date.now() };
    if (target != null && target > 0) entry.target = target;
    if (watchedPrice != null && watchedPrice >= 0) entry.watchedPrice = watchedPrice;
    (this.db.watchlist[uid] = this.db.watchlist[uid] || {})[`${sid}__${pid}`] = entry;
    ((this.db.product_watchers[sid] = this.db.product_watchers[sid] || {})[pid] = this.db.product_watchers[sid][pid] || {})[uid] =
      { ts: Date.now(), ...(entry.target != null ? { target: entry.target } : {}) };
    this._save();
  }
  async unwatchProduct(sid, pid) {
    const uid = await this.ensureAuth();
    if (this.db.watchlist[uid]) delete this.db.watchlist[uid][`${sid}__${pid}`];
    if (this.db.product_watchers[sid]?.[pid]) delete this.db.product_watchers[sid][pid][uid];
    this._save();
  }
  async getMyWatchlist() {
    const uid = await this.ensureAuth();
    return Object.values(this.db.watchlist[uid] || {});
  }
  async getProductWatchers(sid, pid) { return structuredClone(this.db.product_watchers[sid]?.[pid] || {}); }
  async notifyWatchers(sid, pid, newPrice, oldPrice) {
    const watchers = this.db.product_watchers[sid]?.[pid] || {};
    const uids = Object.entries(watchers)
      .filter(([, w]) => w?.target == null || (newPrice <= w.target && (oldPrice == null || oldPrice > w.target)))
      .map(([uid]) => uid).slice(0, 500);
    if (!uids.length) return 0;
    const store = this.db.stores[sid];
    const name = this.db.products[sid]?.[pid]?.name || '';
    for (const uid of uids) {
      const id = 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
      (this.db.notifications[uid] = this.db.notifications[uid] || {})[id] =
        { sid, pid, type: 'price_drop', storeName: store?.name || '', text: name, price: newPrice, ts: Date.now(), read: false };
    }
    this._save();
    return uids.length;
  }
  async searchByBarcode(code) {
    const seen = new Set(), out = [];
    for (const e of Object.values(this.db.product_index || {})) {
      if (String(e.barcode || '') !== String(code)) continue;
      const k = `${e.storeId}/${e.pid}`;
      if (seen.has(k)) continue;
      seen.add(k); out.push(structuredClone(e));
    }
    return out;
  }
  async searchByCategory(cat, limit = 300) {
    const seen = new Set(), out = [];
    for (const e of Object.values(this.db.product_index || {})) {
      if (e.category !== cat) continue;
      const k = `${e.storeId}/${e.pid}`;
      if (seen.has(k)) continue;
      seen.add(k); out.push(structuredClone(e));
      if (out.length >= limit) break;
    }
    return out;
  }
  async claimPoint(kind, eid, fields = {}) {
    const uid = await this.ensureAuth();
    // Rules-faithful validation mirrors (demo catches what live denies).
    if (kind === 'confirmations') {
      const ok = this.db.price_confirmations?.[fields.sid]?.[fields.pid]?.[`${uid}_${fields.day}`];
      if (!ok) this._deny();
    } else if (kind === 'suggestions') {
      const s = this.db.price_suggestions[eid];
      if (!s || s.uid !== uid || s.status !== 'accepted') this._deny();
    } else if (kind === 'reviews') {
      if (!this.db.ratings?.[eid]?.[uid]) this._deny();
    } else if (kind === 'reports') {
      const r = this.db.reports?.[eid];
      if (!r || r.uid !== uid || r.status !== 'accepted') this._deny();
    }
    const bucket = ((this.db.points[uid] = this.db.points[uid] || {})[kind] = this.db.points[uid][kind] || {});
    if (bucket[eid]) this._deny(); // create-only
    bucket[eid] = { ...fields, ts: Date.now() };
    this._save();
    return true;
  }
  async getPoints(uid) { return structuredClone(this.db.points[uid] || {}); }
  async getMyPoints() { const uid = await this.ensureAuth(); return this.getPoints(uid); }
  async getMySuggestions() {
    const uid = await this.ensureAuth();
    return Object.entries(this.db.price_suggestions).filter(([, v]) => v.uid === uid).map(([id, v]) => ({ id, ...v }));
  }
  async getMyReports() {
    const uid = await this.ensureAuth();
    return Object.entries(this.db.reports || {}).filter(([, v]) => v.uid === uid).map(([id, v]) => ({ id, ...v }));
  }
  async maybeCreditReferral(sid) {
    const store = this.db.stores[sid];
    if (!store?.referredBy || store.testStore) return false;
    const inviterSid = store.referredBy;
    if (inviterSid === sid || this.db.referral_credits[sid]) return false;
    const referral = this.db.referrals[inviterSid]?.[sid];
    if (!referral || referral.status !== 'pending') return false;
    const inviter = this.db.stores[inviterSid];
    if (!inviter || inviter.testStore || inviter.owner === store.owner) return false;
    const hasPriced = Object.values(this.db.products[sid] || {}).some(p => p && !p.hide_price && (p.offer_price > 0 || p.price > 0));
    if (!hasPriced) return false;
    this.db.referral_credits[sid] = { inviterSid, inviterUid: inviter.owner, ts: Date.now() };
    referral.status = 'credited'; referral.creditedAt = Date.now();
    const month = quotaMonth();
    ((this.db.ai_bonus[inviter.owner] = this.db.ai_bonus[inviter.owner] || {})[month] = this.db.ai_bonus[inviter.owner][month] || {})[sid] = 10;
    const nid = 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    (this.db.notifications[inviter.owner] = this.db.notifications[inviter.owner] || {})[nid] =
      { sid, type: 'referral', storeName: store.name || '', text: '', ts: Date.now(), read: false };
    this._save();
    return true;
  }
  async getReferralStats(sid) {
    const all = Object.entries(this.db.referrals[sid] || {}).map(([inviteeSid, v]) => ({ inviteeSid, ...v }));
    return { total: all.length, credited: all.filter(r => r.status === 'credited').length, list: all };
  }
  async revokeReferral(inviterSid, inviteeSid) {
    if (this.db.referrals[inviterSid]?.[inviteeSid]) this.db.referrals[inviterSid][inviteeSid].status = 'revoked';
    this._save();
  }
  async getAiBonus(uid, month) {
    return Object.values(this.db.ai_bonus[uid]?.[month] || {}).reduce((a, v) => a + (Number(v) || 0), 0);
  }
  async resetLaunchData(onProgress) {
    const totals = { storesDeleted: 0, ranksReset: 0, failed: 0 };
    const testStores = Object.entries(this.db.stores).filter(([, s]) => s.testStore || s.owner === TEST_OWNER_UID);
    let done = 0;
    for (const [sid] of testStores) {
      onProgress?.(++done, testStores.length);
      await this.deleteStore(sid);
      totals.storesDeleted++;
    }
    for (const s of Object.values(this.db.stores)) {
      if (s.tierRank || s.tier) { s.tierRank = null; s.tier = null; s.tierUntil = null; totals.ranksReset++; }
    }
    this.db.meta.storeCounter = 0;
    this.db.meta.rankClaims = {};
    this.db.referrals = {}; this.db.referral_credits = {}; this.db.ai_bonus = {};
    this._save(); this._emitStores();
    return totals;
  }
  async getPriceHistory(sid, pid) { return [...(this.db.history[sid]?.[pid] || [])].sort((a, b) => a.ts - b.ts); }
  onAuth(cb) { this.authCbs.push(cb); setTimeout(() => cb(this.user), 30); }
  authUid() { return this.user?.uid || this._anonUid || null; }
  /* Demo mirror of the live anonymous session: community writes get a
     stable auth uid without firing seller auth callbacks. */
  async ensureAuth() { if (!this._anonUid) this._anonUid = 'demo-anon'; return this.user?.uid || this._anonUid; }
  /* Rules-faithful checks (mirror firebase-rules.json) so demo catches
     the same PERMISSION_DENIED failures the live rules produce. */
  _deny() { const e = new Error('PERMISSION_DENIED: Permission denied'); e.code = 'PERMISSION_DENIED'; throw e; }
  _isAdminUid(uid) { return !!uid && this.db.admins?.[uid] === true; }
  _canModerate(g, uid) { return !!g && (g.owner === uid || this._isAdminUid(uid)); }
  async isAdmin(uid) { return !!uid && this.db.admins?.[uid] === true; }
  _setUser(u) { this.user = u; this.authCbs.forEach(cb => cb(u)); }
  async signIn(email, pass) {
    if (email === 'demo@lango.app' && pass === 'demo1234') { this._setUser({ uid: 'demo-uid', email }); return { user: this.user }; }
    const users = JSON.parse(localStorage.getItem('lango_demo_users') || '{}');
    if (users[email] === pass) { this._setUser({ uid: 'demo-' + email, email }); return { user: this.user }; }
    const e = new Error('invalid'); e.code = 'auth/invalid-credential'; throw e;
  }
  async register(email, pass) {
    const users = JSON.parse(localStorage.getItem('lango_demo_users') || '{}');
    if (users[email]) { const e = new Error('exists'); e.code = 'auth/email-already-in-use'; throw e; }
    users[email] = pass; localStorage.setItem('lango_demo_users', JSON.stringify(users));
    this._setUser({ uid: 'demo-' + email, email });
    return { user: this.user };
  }
  async signOut() { this._setUser(null); }
  async resetPassword() { /* demo: no-op success */ }
  onSellerStores(uid, cb) {
    const emit = () => cb(Object.entries(this.db.stores).filter(([, s]) => s.owner === uid).map(([id]) => id));
    this.storesCbs.push(emit); emit();
  }
  async getRatings(sid) { return structuredClone(this.db.ratings[sid] || {}); }
  async setRating(sid, uid, data) { const me = await this.ensureAuth(); this.db.ratings[sid] = this.db.ratings[sid] || {}; const prev = this.db.ratings[sid][me] || {}; this.db.ratings[sid][me] = { ...data, seller_reply: prev.seller_reply ?? null, seller_reply_ts: prev.seller_reply_ts ?? null }; this._save(); }
  async replyRating(sid, uid, reply) {
    if (this.db.ratings[sid]?.[uid]) { this.db.ratings[sid][uid].seller_reply = reply; this.db.ratings[sid][uid].seller_reply_ts = Date.now(); this._save(); }
  }
  async getGroupCount(gid) { return Object.keys(this.db.community[gid] || {}).length; }
  async loadPosts(gid) {
    return Object.entries(this.db.community[gid] || {}).map(([id, p]) => ({ id, ...structuredClone(p) })).sort((a, b) => b.ts - a.ts);
  }
  async addPost(gid, data) {
    const me = await this.ensureAuth();
    const g = this.db.groups?.[gid];
    if (g && g.privacy === 'private' && !this.db.group_members?.[gid]?.[me] && !this._canModerate(g, me)) this._deny();
    const id = 'c' + Date.now().toString(36);
    this.db.community[gid] = this.db.community[gid] || {};
    this.db.community[gid][id] = { ...data, userId: me, likes: {} };
    this._save(); return id;
  }
  async toggleLike(gid, postId, uid) {
    uid = await this.ensureAuth();
    const p = this.db.community[gid]?.[postId]; if (!p) return { liked: false, count: 0 };
    p.likes = p.likes || {};
    if (p.likes[uid]) { delete p.likes[uid]; p.likeCount = Math.max(0, (p.likeCount || 1) - 1); }
    else { p.likes[uid] = true; p.likeCount = (p.likeCount || 0) + 1; }
    this._save();
    return { liked: !!p.likes[uid], count: p.likeCount };
  }
  async barcodeLookup(code) { return this.db.barcode_index[code] || null; }
  async cacheBarcodeIndex(code, info) {
    if (!code || !info?.name || this.db.barcode_index[code]) return false;
    this.db.barcode_index[code] = { name: String(info.name).slice(0, 120), image_url: info.image_url || null,
      brand: info.brand ? String(info.brand).slice(0, 60) : null, category: info.category || 'general',
      source: info.source || null, source_url: info.source_url || null, updated_at: Date.now() };
    this._save(); return true;
  }
  get firebaseApp() { return null; }
  async saveAiCorrection(record) {
    this.db.ai_corrections = this.db.ai_corrections || {};
    this.db.ai_corrections['c' + Date.now() + Math.floor(Math.random() * 999)] = { ...record, uid: this.user?.uid || null };
  }
  async reportPrice(data) { const id = 'r' + Date.now().toString(36); this.db.reports[id] = data; this._save(); return id; }
  async getReports() { return Object.entries(this.db.reports).map(([id, r]) => ({ id, ...r })).sort((a, b) => b.ts - a.ts).slice(0, 200); }
  async deleteReport(id) { delete this.db.reports[id]; this._save(); }
  /* ── price confirmations + report loop (round 12) ── */
  async confirmPrice(storeId, pid) {
    const uid = await this.ensureAuth();
    const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const key = `${uid}_${day}`;
    this.db.price_confirmations = this.db.price_confirmations || {};
    const byStore = this.db.price_confirmations[storeId] = this.db.price_confirmations[storeId] || {};
    const byProd = byStore[pid] = byStore[pid] || {};
    if (byProd[key]) return false;
    byProd[key] = Date.now();
    this._save();
    return true;
  }
  async getConfirmations(storeId) {
    const all = this.db.price_confirmations || {};
    return storeId ? (all[storeId] || {}) : structuredClone(all);
  }
  async getConfirmationsFor(storeIds) {
    const out = {};
    for (const id of storeIds || []) {
      const v = this.db.price_confirmations?.[id];
      if (v && Object.keys(v).length) out[id] = structuredClone(v);
    }
    return out;
  }
  async getStoreReports(storeId) {
    return (await this.getReports()).filter(r => r.storeId === storeId);
  }
  async resolveReport(id, status) {
    if (this.db.reports[id]) { this.db.reports[id].status = status; this.db.reports[id].resolved_at = Date.now(); this._save(); }
  }
  async incrementViews(sid, pid) { this.db.views[sid] = this.db.views[sid] || {}; this.db.views[sid][pid] = (this.db.views[sid][pid] || 0) + 1; this._save(); }
  async getViews(sid) { return { ...(this.db.views[sid] || {}) }; }
  /* ── user-created groups (flagship design) ── */
  async getGroups() {
    const out = structuredClone(this.db.groups || {});
    for (const [gid, g] of Object.entries(out)) {
      g.members = structuredClone(this.db.group_members?.[gid] || {});
      g.joinRequests = structuredClone(this.db.group_join_requests?.[gid] || {});
      g.memberCount = Object.keys(g.members).length;
    }
    return out;
  }
  async createGroup(data) {
    const me = await this.ensureAuth(); // rules: owner must equal auth.uid
    const gid = 'g' + Date.now().toString(36);
    this.db.groups = this.db.groups || {};
    this.db.group_members = this.db.group_members || {};
    this.db.groups[gid] = { ...data, owner: me, memberCount: 1 };
    this.db.group_members[gid] = { [me]: true };
    this._save(); return gid;
  }
  async joinGroup(gid, uid) {
    const me = await this.ensureAuth(); const target = uid || me; const g = this.db.groups?.[gid]; if (!g) return;
    this.db.group_members = this.db.group_members || {};
    const members = this.db.group_members[gid] || {};
    const allowed = this._canModerate(g, me) || (target === me && (g.privacy !== 'private' || members[me]));
    if (!allowed) this._deny();
    this.db.group_members[gid] = { ...members, [target]: true };
    g.memberCount = Object.keys(this.db.group_members[gid]).length;
    this._save();
  }
  async leaveGroup(gid, uid) { const me = await this.ensureAuth(); const g = this.db.groups?.[gid]; const members = this.db.group_members?.[gid]; if (members) { if ((uid || me) !== me && !this._canModerate(g, me)) this._deny(); delete members[uid || me]; if (g) g.memberCount = Object.keys(members).length; this._save(); } }
  async deleteGroup(gid) { const me = await this.ensureAuth(); if (!this._canModerate(this.db.groups?.[gid], me)) this._deny(); delete this.db.community[gid]; delete this.db.groups?.[gid]; delete this.db.group_members?.[gid]; delete this.db.group_join_requests?.[gid]; this._save(); }
  async updateGroup(gid, patch) { const me = await this.ensureAuth(); const g = this.db.groups?.[gid]; if (!g) return; if (!this._canModerate(g, me)) this._deny(); Object.assign(g, patch); this._save(); }
  async requestJoin(gid, uid, alias) { const me = await this.ensureAuth(); const target = uid || me; const g = this.db.groups?.[gid]; if (!g) return; if (target !== me && !this._canModerate(g, me)) this._deny(); this.db.group_join_requests = this.db.group_join_requests || {}; this.db.group_join_requests[gid] = this.db.group_join_requests[gid] || {}; this.db.group_join_requests[gid][target] = { alias: alias || '', ts: Date.now() }; this._save(); }
  async cancelJoinRequest(gid, uid) { const me = await this.ensureAuth(); const reqs = this.db.group_join_requests?.[gid]; if (reqs) { if ((uid || me) !== me && !this._canModerate(this.db.groups?.[gid], me)) this._deny(); delete reqs[uid || me]; this._save(); } }
  async approveJoin(gid, uid) { const me = await this.ensureAuth(); const g = this.db.groups?.[gid]; if (!g) return; if (!this._canModerate(g, me)) this._deny(); this.db.group_members = this.db.group_members || {}; this.db.group_members[gid] = { ...(this.db.group_members[gid] || {}), [uid]: true }; g.memberCount = Object.keys(this.db.group_members[gid]).length; if (this.db.group_join_requests?.[gid]) delete this.db.group_join_requests[gid][uid]; this._save(); }
  async rejectJoin(gid, uid) { const me = await this.ensureAuth(); const g = this.db.groups?.[gid]; if (!g) return; if (!this._canModerate(g, me)) this._deny(); if (this.db.group_join_requests?.[gid]) delete this.db.group_join_requests[gid][uid]; this._save(); }
  async migrateGroupMembers() { return { groups: 0, members: 0 }; }
  async deletePost(gid, postId) { const me = await this.ensureAuth(); const p = this.db.community[gid]?.[postId]; if (p && p.userId !== me && !this._canModerate(this.db.groups?.[gid], me)) this._deny(); delete this.db.community[gid]?.[postId]; this._save(); }
  async loadComments(gid, postId) {
    const c = this.db.community[gid]?.[postId]?.comments || {};
    return Object.entries(c).map(([id, x]) => ({ id, ...structuredClone(x) })).sort((a, b) => a.ts - b.ts);
  }
  async addComment(gid, postId, data) {
    const me = await this.ensureAuth();
    const g = this.db.groups?.[gid];
    if (g && g.privacy === 'private' && !this.db.group_members?.[gid]?.[me] && !this._canModerate(g, me)) this._deny();
    const p = this.db.community[gid]?.[postId]; if (!p) return null;
    p.comments = p.comments || {};
    const id = 'm' + Date.now().toString(36);
    p.comments[id] = { ...data, userId: me }; this._save(); return id;
  }
  async deleteComment(gid, postId, cid) { delete this.db.community[gid]?.[postId]?.comments?.[cid]; this._save(); }
  async getAllPosts(gids) {
    const out = [];
    for (const [gid, posts] of Object.entries(this.db.community)) {
      if (gids && !gids.includes(gid)) continue;
      for (const [id, p] of Object.entries(posts)) out.push({ gid, id, ...structuredClone(p) });
    }
    return out.sort((a, b) => b.ts - a.ts);
  }
  async addRequest(data) { const id = 'q' + Date.now().toString(36); this.db.requests = this.db.requests || {}; this.db.requests[id] = data; this._save(); return id; }
  async getRequests() { return Object.entries(this.db.requests || {}).map(([id, r]) => ({ id, ...structuredClone(r) })).sort((a, b) => b.ts - a.ts); }
  async deleteRequest(id) { delete this.db.requests?.[id]; this._save(); }
  async setStoreFlags(sid, flags) { if (this.db.stores[sid]) { Object.assign(this.db.stores[sid], flags, { updated_at: Date.now() }); this._save(); this._emitStores(); } }
}

export const Data = DEMO ? new DemoData() : new FirebaseData();
