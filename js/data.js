// LanGo v2 — data layer (Firebase RTDB, same schema as v1 + additive nodes:
// price_history/, reports/, views/ — v1 ignores unknown nodes, so both can coexist.
// Demo mode (?demo=1) uses a local seeded dataset and never touches production.)
import { FIREBASE_CONFIG, DEMO, CACHE_KEY, CACHE_TTL } from './config.js';
import { geohashEncode, boundsContain, normSearch, calcDist } from './utils.js';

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
const productIndexEntry = (storeId, pid, data) => ({
  name_lc: normSearch(data.name || ''),
  name: data.name || '',
  storeId, pid,
  price: (data.offer_price != null && data.offer_price < data.price) ? data.offer_price : (data.price ?? null),
  barcode: data.barcode || null,
  updated_at: Date.now()
});
/* Suffix-token index entries: RTDB only supports prefix ranges, so a
   product also gets one entry per name-token suffix («حليب كانديا 1ل»
   → 'حليب كانديا 1ل', 'كانديا 1ل', '1ل'). Searching any word of the
   name then prefix-matches. Bounded: ≤4 entries per product. */
function productIndexEntries(storeId, pid, data) {
  const base = productIndexEntry(storeId, pid, data);
  const tokens = base.name_lc.split(' ').filter(Boolean).slice(0, 4);
  const out = {};
  tokens.forEach((_, i) => {
    out[i === 0 ? pid : `${pid}__${i}`] = { ...base, name_lc: tokens.slice(i).join(' ') };
  });
  if (!tokens.length) out[pid] = base;
  return out;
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
class FirebaseData {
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
    const { ref, get, query, orderByChild, startAt, endAt, limitToFirst } = this.D;
    const merged = {};
    let queries = 0, fetched = 0;
    const perCell = Math.max(50, Math.ceil(cap / Math.max(1, cells.length)));
    await Promise.all(cells.map(async cell => {
      queries++;
      try {
        const s = await get(query(ref(this.db, 'stores'), orderByChild('geohash'), startAt(cell), endAt(cell + '\uf8ff'), limitToFirst(perCell)));
        const v = s.val() || {};
        fetched += Object.keys(v).length;
        Object.assign(merged, v);
      } catch { /* a failed cell retries on the next move */ }
    }));
    // Legacy fallback: stores without a geohash field yet.
    queries++;
    try {
      const s = await get(query(ref(this.db, 'stores'), orderByChild('location/lat'), startAt(bounds.south), endAt(bounds.north), limitToFirst(cap)));
      const v = s.val() || {};
      fetched += Object.keys(v).length;
      for (const [id, st] of Object.entries(v)) {
        if (!merged[id] && st.location && boundsContain(bounds, st.location.lat, st.location.lng)) merged[id] = st;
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
    return { stores, queries, fetched };
  }
  async getStore(id) {
    const s = await this.D.get(this.D.ref(this.db, `stores/${id}`));
    return s.exists() ? s.val() : null;
  }
  /* Admin pagination: bounded pages by key — never one full-tree read. */
  async getStoresPage(afterKey = null, limit = 100) {
    const { ref, get, query, orderByKey, startAfter, limitToFirst } = this.D;
    const q = afterKey
      ? query(ref(this.db, 'stores'), orderByKey(), startAfter(afterKey), limitToFirst(limit))
      : query(ref(this.db, 'stores'), orderByKey(), limitToFirst(limit));
    const s = await get(q);
    const stores = s.val() || {};
    const keys = Object.keys(stores);
    return { stores, lastKey: keys.length ? keys[keys.length - 1] : afterKey, done: keys.length < limit };
  }
  /* Server-side product-name prefix search over product_index (RTDB
     prefix range on name_lc; substring search stays local to the
     loaded region). Bounded: ≤2 queries × limit. */
  async searchProductIndex(qNorm, limit = 50) {
    const q = normSearch(qNorm);
    if (!q) return [];
    const { ref, get, query, orderByChild, startAt, endAt, limitToFirst } = this.D;
    const prefixes = [q];
    const firstTok = q.split(' ')[0];
    if (firstTok && firstTok !== q && firstTok.length >= 2) prefixes.push(firstTok);
    const out = new Map();
    for (const p of prefixes) {
      try {
        const s = await get(query(ref(this.db, 'product_index'), orderByChild('name_lc'), startAt(p), endAt(p + '\uf8ff'), limitToFirst(limit)));
        for (const [pid, e] of Object.entries(s.val() || {})) if (!out.has(pid)) out.set(pid, { pid, ...e });
      } catch { /* index not readable yet (rules) → local search only */ }
    }
    return [...out.values()].slice(0, limit);
  }
  async countProductIndex(maxPages = 40) {
    const { ref, get, query, orderByKey, startAfter, limitToFirst } = this.D;
    const seen = new Set(); let after = null, capped = false;
    for (let i = 0; i < maxPages; i++) {
      const q = after ? query(ref(this.db, 'product_index'), orderByKey(), startAfter(after), limitToFirst(500)) : query(ref(this.db, 'product_index'), orderByKey(), limitToFirst(500));
      const s = await get(q).catch(() => null);
      const keys = Object.keys(s?.val() || {});
      keys.forEach(k => seen.add(k.split('__')[0])); // suffix entries share a pid
      if (keys.length < 500) return { count: seen.size, capped };
      after = keys[keys.length - 1];
      if (i === maxPages - 1) capped = true;
    }
    return { count: seen.size, capped };
  }
  async getProducts(storeId) {
    const { ref, get } = this.D;
    const s = await get(ref(this.db, `products/${storeId}`));
    return s.val() || {};
  }
  async saveStore(data, existingId) {
    const { ref, set, push } = this.D;
    let sid = existingId;
    if (!sid) sid = push(ref(this.db, 'stores')).key;
    // Geohash powers viewport queries (round 17); written on every save.
    if (data.location?.lat != null && data.location?.lng != null)
      data = { ...data, geohash: geohashEncode(data.location.lat, data.location.lng, 9) };
    await set(ref(this.db, `stores/${sid}`), data);
    await set(ref(this.db, `sellers/${data.owner}/stores/${sid}`), true);
    return sid;
  }
  async deleteStore(sid, ownerUid) {
    const { ref, remove, get, query, orderByKey, startAt, endAt, limitToFirst } = this.D;
    // Clean this store's product_index entries incl. suffix keys.
    try {
      const prods = await this.getProducts(sid);
      await Promise.all(Object.keys(prods).map(async pid => {
        const snap = await get(query(ref(this.db, 'product_index'), orderByKey(), startAt(pid), endAt(pid + '\uf8ff'), limitToFirst(8))).catch(() => null);
        const keys = [];
        snap?.forEach(c => { if (c.key === pid || c.key.startsWith(pid + '__')) keys.push(c.key); });
        await Promise.all(keys.map(k => remove(ref(this.db, `product_index/${k}`)).catch(() => {})));
      }));
    } catch { /* index cleanup is best-effort */ }
    await Promise.all([
      remove(ref(this.db, `stores/${sid}`)),
      remove(ref(this.db, `products/${sid}`)),
      remove(ref(this.db, `ratings/${sid}`)),
      ownerUid ? remove(ref(this.db, `sellers/${ownerUid}/stores/${sid}`)) : Promise.resolve()
    ]);
  }
  async _syncProductNames(storeId) {
    const { ref, update } = this.D;
    const prods = await this.getProducts(storeId);
    const names = Object.values(prods).map(p => p.name).filter(Boolean);
    await update(ref(this.db, `stores/${storeId}`), { product_names: names });
    return prods;
  }
  async saveProduct(storeId, data, existingId, prevPrice) {
    const { ref, set, push } = this.D;
    let pid = existingId;
    if (pid) await set(ref(this.db, `products/${storeId}/${pid}`), data);
    else pid = push(ref(this.db, `products/${storeId}`), data).key;
    const eff = data.offer_price && data.offer_price < data.price ? data.offer_price : data.price;
    if (!data.hide_price && eff > 0 && eff !== prevPrice) {
      await push(ref(this.db, `price_history/${storeId}/${pid}`), { price: eff, ts: Date.now() });
    }
    if (data.barcode && data.barcode.length > 4) {
      // Merchant photo replaces the index image; a save without a photo
      // keeps the best URL already known (round 12).
      let idxImg = data.image_url || null;
      if (!idxImg) {
        try { const prev = await this.D.get(this.D.ref(this.db, `barcode_index/${data.barcode}`)); idxImg = prev.val()?.image_url || null; } catch { /* keep null */ }
      }
      await set(ref(this.db, `barcode_index/${data.barcode}`),
        { name: data.name, image_url: idxImg, brand: data.brand || null, updated_at: Date.now() });
    }
    const all = await this._syncProductNames(storeId);
    // Global search index (round 17): name-suffix prefixes → store/product.
    try {
      await Promise.all(Object.entries(productIndexEntries(storeId, pid, data))
        .map(([k, e]) => set(ref(this.db, `product_index/${k}`), e)));
    } catch { /* index write best-effort until rules publish */ }
    return { pid, all };
  }
  async deleteProduct(storeId, pid) {
    const { ref, remove, get, query, orderByKey, startAt, endAt, limitToFirst } = this.D;
    await remove(ref(this.db, `products/${storeId}/${pid}`));
    try {
      const snap = await get(query(ref(this.db, 'product_index'), orderByKey(), startAt(pid), endAt(pid + '\uf8ff'), limitToFirst(8)));
      const keys = [];
      snap.forEach(c => { if (c.key === pid || c.key.startsWith(pid + '__')) keys.push(c.key); });
      await Promise.all(keys.map(k => remove(ref(this.db, `product_index/${k}`)).catch(() => {})));
    } catch { /* ignore */ }
    return this._syncProductNames(storeId);
  }
  async getPriceHistory(storeId, pid) {
    const { ref, get } = this.D;
    const s = await get(ref(this.db, `price_history/${storeId}/${pid}`));
    if (!s.exists()) return [];
    return Object.values(s.val()).sort((a, b) => a.ts - b.ts);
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
  async isAdmin(uid) {
    if (!uid || !this.D) return false;
    try {
      const s = await this.D.get(this.D.ref(this.db, `admins/${uid}`));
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
  onSellerStores(uid, cb) {
    this._whenReady(() => {
      const { ref, onValue } = this.D;
      onValue(ref(this.db, `sellers/${uid}/stores`), s => cb(Object.keys(s.val() || {})));
    });
  }
  async getRatings(storeId) {
    const { ref, get } = this.D;
    const s = await get(ref(this.db, `ratings/${storeId}`));
    return s.exists() ? s.val() : {};
  }
  async setRating(storeId, uid, data) {
    const me = await this.ensureAuth(); // rules: ratings/$sid/$uid requires auth.uid === $uid
    await this.D.set(this.D.ref(this.db, `ratings/${storeId}/${me}`), data);
  }
  async replyRating(storeId, uid, reply) {
    await this.D.update(this.D.ref(this.db, `ratings/${storeId}/${uid}`),
      { seller_reply: reply, seller_reply_ts: Date.now() });
  }
  async getGroupCount(gid) {
    const s = await this.D.get(this.D.ref(this.db, `community/${gid}`));
    return s.exists() ? Object.keys(s.val()).length : 0;
  }
  async loadPosts(gid) {
    const s = await this.D.get(this.D.ref(this.db, `community/${gid}`));
    const posts = s.val() || {};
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
    const countSnap = await get(ref(this.db, `${path}/likeCount`));
    const count = countSnap.val() || 0;
    if (liked) { await remove(ref(this.db, `${path}/likes/${uid}`)); await set(ref(this.db, `${path}/likeCount`), Math.max(0, count - 1)); }
    else { await set(ref(this.db, `${path}/likes/${uid}`), true); await set(ref(this.db, `${path}/likeCount`), count + 1); }
    return { liked: !liked, count: liked ? Math.max(0, count - 1) : count + 1 };
  }
  async barcodeLookup(code) {
    const s = await this.D.get(this.D.ref(this.db, `barcode_index/${code}`));
    return s.exists() ? s.val() : null;
  }
  get firebaseApp() { return this.app || null; }
  async saveAiCorrection(record) {
    await this.D.push(this.D.ref(this.db, 'ai_corrections'), { ...record, uid: this.auth?.currentUser?.uid || null });
  }
  async reportPrice(data) { return this.D.push(this.D.ref(this.db, 'reports'), data).key; }
  async getReports() {
    // Bounded: newest 200 reports only (round 17 — no unbounded node reads).
    const { ref, get, query, orderByChild, limitToLast } = this.D;
    const s = await get(query(ref(this.db, 'reports'), orderByChild('ts'), limitToLast(200)));
    if (!s.exists()) return [];
    return Object.entries(s.val()).map(([id, r]) => ({ id, ...r })).sort((a, b) => b.ts - a.ts);
  }
  async deleteReport(id) { await this.D.remove(this.D.ref(this.db, `reports/${id}`)); }
  /* ── price confirmations + report loop (round 12) ── */
  async confirmPrice(storeId, pid) {
    const uid = await this.ensureAuth();
    const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const path = `price_confirmations/${storeId}/${pid}/${uid}_${day}`;
    const s = await this.D.get(this.D.ref(this.db, path));
    if (s.exists()) return false; // once per device per product per day
    await this.D.set(this.D.ref(this.db, path), Date.now());
    return true;
  }
  async getConfirmations(storeId) {
    try {
      const s = await this.D.get(this.D.ref(this.db, storeId ? `price_confirmations/${storeId}` : 'price_confirmations'));
      return s.exists() ? s.val() : {};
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
    const all = await this.getReports();
    return all.filter(r => r.storeId === storeId);
  }
  async resolveReport(id, status) {
    await this.D.update(this.D.ref(this.db, `reports/${id}`), { status, resolved_at: Date.now() });
  }
  async incrementViews(storeId, pid) {
    const { ref, get, set } = this.D;
    try {
      const s = await get(ref(this.db, `views/${storeId}/${pid}`));
      await set(ref(this.db, `views/${storeId}/${pid}`), (s.val() || 0) + 1);
    } catch { /* non-critical */ }
  }
  async getViews(storeId) {
    const s = await this.D.get(this.D.ref(this.db, `views/${storeId}`));
    return s.exists() ? s.val() : {};
  }
  /* ── user-created groups (flagship design) ── */
  async getGroups() {
    const s = await this.D.get(this.D.ref(this.db, 'groups'));
    return s.exists() ? s.val() : {};
  }
  async createGroup(data) {
    const { ref, push, set } = this.D;
    return this._withAuthRetry(async () => {
      const me = await this.ensureAuth(); // rules: groups/$gid requires owner === auth.uid
      const gref = push(ref(this.db, 'groups'));
      await set(gref, { ...data, owner: me }); // awaited: members write must see the group
      await set(ref(this.db, `groups/${gref.key}/members/${me}`), true);
      return gref.key;
    });
  }
  async joinGroup(gid, uid) { const me = await this.ensureAuth(); await this.D.set(this.D.ref(this.db, `groups/${gid}/members/${uid || me}`), true); }
  async leaveGroup(gid, uid) { const me = await this.ensureAuth(); await this.D.remove(this.D.ref(this.db, `groups/${gid}/members/${uid || me}`)); }
  async deleteGroup(gid) {
    return this._withAuthRetry(async () => {
      await this.ensureAuth();
      await deleteGroupNodes(this.D, this.db, gid);
    });
  }
  async updateGroup(gid, patch) { return this._withAuthRetry(async () => { await this.ensureAuth(); await this.D.update(this.D.ref(this.db, `groups/${gid}`), patch); }); }
  async requestJoin(gid, uid, alias) { const me = await this.ensureAuth(); await this.D.set(this.D.ref(this.db, `groups/${gid}/joinRequests/${uid || me}`), { alias: alias || '', ts: Date.now() }); }
  async cancelJoinRequest(gid, uid) { const me = await this.ensureAuth(); await this.D.remove(this.D.ref(this.db, `groups/${gid}/joinRequests/${uid || me}`)); }
  async approveJoin(gid, uid) {
    await this.ensureAuth();
    await this.D.set(this.D.ref(this.db, `groups/${gid}/members/${uid}`), true);
    await this.D.remove(this.D.ref(this.db, `groups/${gid}/joinRequests/${uid}`));
  }
  async rejectJoin(gid, uid) { await this.ensureAuth(); await this.D.remove(this.D.ref(this.db, `groups/${gid}/joinRequests/${uid}`)); }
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
    // so a root read of /community is no longer permitted.
    const ids = gids || Object.keys(await this.getGroups().catch(() => ({})));
    const out = [];
    await Promise.all(ids.map(async gid => {
      try {
        const s = await this.D.get(this.D.ref(this.db, `community/${gid}`));
        const posts = s.val() || {};
        for (const [id, p] of Object.entries(posts)) out.push({ gid, id, ...p });
      } catch { /* private group the user cannot read */ }
    }));
    return out.sort((a, b) => b.ts - a.ts);
  }
  /* ── missing-product requests ── */
  async addRequest(data) { return this.D.push(this.D.ref(this.db, 'requests'), data).key; }
  async getRequests() {
    const s = await this.D.get(this.D.ref(this.db, 'requests'));
    if (!s.exists()) return [];
    return Object.entries(s.val()).map(([id, r]) => ({ id, ...r })).sort((a, b) => b.ts - a.ts);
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
    g_coffee: { name: 'عشاق القهوة في تيارت', desc: 'أفضل القهوة وأرخص الأسعار في تيارت', icon: 'coffee', category: 'food', city: 'تيارت', owner: 'u_c1', created_at: now - 12 * day, members: { u_c1: true, u_x: true, u_y: true } },
    g_furn: { name: 'أثاث منزلي رخيص', desc: 'عروض الأثاث المستعمل والجديد', icon: 'armchair', category: 'furniture', city: 'الجزائر العاصمة', owner: 'u_f1', created_at: now - 6 * day, members: { u_f1: true } }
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
    const prefixes = cells || [];
    const stores = {};
    let fetched = 0;
    for (const [id, s] of Object.entries(this.db.stores)) {
      if (!s.location) continue;
      const gh = s.geohash || geohashEncode(s.location.lat, s.location.lng, 9);
      if (!prefixes.some(c => gh.startsWith(c))) continue;
      fetched++;
      stores[id] = structuredClone(s);
    }
    let out = stores;
    const ids = Object.keys(stores);
    if (ids.length > cap) {
      const cLat = (bounds.south + bounds.north) / 2, cLng = (bounds.west + bounds.east) / 2;
      ids.sort((a, b) => calcDist(cLat, cLng, stores[a].location.lat, stores[a].location.lng) - calcDist(cLat, cLng, stores[b].location.lat, stores[b].location.lng));
      out = {};
      for (const id of ids.slice(0, cap)) out[id] = stores[id];
    }
    return { stores: out, queries: prefixes.length + 1, fetched };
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
    const prefixes = [q];
    const firstTok = q.split(' ')[0];
    if (firstTok && firstTok !== q && firstTok.length >= 2) prefixes.push(firstTok);
    const out = [], seen = new Set();
    for (const e of Object.values(this.db.product_index || {})) {
      if (prefixes.some(p => (e.name_lc || '').startsWith(p)) && !seen.has(e.pid)) { seen.add(e.pid); out.push(structuredClone(e)); }
      if (out.length >= limit) break;
    }
    return out;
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
    this.db.stores[sid] = { ...(this.db.stores[sid] || {}), ...data };
    this._save(); this._emitStores();
    return sid;
  }
  async deleteStore(sid) {
    if (this.db.product_index) {
      const pids = new Set(Object.keys(this.db.products[sid] || {}));
      for (const k of Object.keys(this.db.product_index)) if (pids.has(k.split('__')[0])) delete this.db.product_index[k];
    }
    delete this.db.stores[sid]; delete this.db.products[sid]; delete this.db.ratings[sid];
    this._save(); this._emitStores();
  }
  async saveProduct(storeId, data, existingId, prevPrice) {
    this.db.products[storeId] = this.db.products[storeId] || {};
    const pid = existingId || 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    this.db.products[storeId][pid] = data;
    const eff = data.offer_price && data.offer_price < data.price ? data.offer_price : data.price;
    if (!data.hide_price && eff > 0 && eff !== prevPrice) {
      this.db.history[storeId] = this.db.history[storeId] || {};
      this.db.history[storeId][pid] = [...(this.db.history[storeId][pid] || []), { price: eff, ts: Date.now() }];
    }
    if (data.barcode && data.barcode.length > 4)
      this.db.barcode_index[data.barcode] = { name: data.name, image_url: data.image_url || this.db.barcode_index[data.barcode]?.image_url || null, brand: data.brand || null, updated_at: Date.now() };
    if (this.db.stores[storeId])
      this.db.stores[storeId].product_names = Object.values(this.db.products[storeId]).map(p => p.name).filter(Boolean);
    this.db.product_index = this.db.product_index || {};
    Object.assign(this.db.product_index, productIndexEntries(storeId, pid, data));
    this._save(); this._emitStores();
    return { pid, all: structuredClone(this.db.products[storeId]) };
  }
  async deleteProduct(storeId, pid) {
    delete this.db.products[storeId]?.[pid];
    if (this.db.product_index) for (const k of Object.keys(this.db.product_index)) if (k === pid || k.startsWith(pid + '__')) delete this.db.product_index[k];
    if (this.db.stores[storeId])
      this.db.stores[storeId].product_names = Object.values(this.db.products[storeId] || {}).map(p => p.name).filter(Boolean);
    this._save(); this._emitStores();
    return structuredClone(this.db.products[storeId] || {});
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
  async setRating(sid, uid, data) { const me = await this.ensureAuth(); this.db.ratings[sid] = this.db.ratings[sid] || {}; this.db.ratings[sid][me] = data; this._save(); }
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
    if (g && g.privacy === 'private' && !g.members?.[me] && !this._canModerate(g, me)) this._deny();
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
    const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const key = `demo-uid_${day}`;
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
  async getGroups() { return structuredClone(this.db.groups || {}); }
  async createGroup(data) {
    const me = await this.ensureAuth(); // rules: owner must equal auth.uid
    const gid = 'g' + Date.now().toString(36);
    this.db.groups = this.db.groups || {};
    this.db.groups[gid] = { ...data, owner: me, members: { [me]: true } };
    this._save(); return gid;
  }
  async joinGroup(gid, uid) {
    const me = await this.ensureAuth(); const target = uid || me; const g = this.db.groups?.[gid]; if (!g) return;
    // rules: self-join only for public groups; owner/admin may add anyone
    const allowed = this._canModerate(g, me) || (target === me && (g.privacy !== 'private' || g.members?.[me]));
    if (!allowed) this._deny();
    g.members = g.members || {}; g.members[target] = true; this._save();
  }
  async leaveGroup(gid, uid) { const me = await this.ensureAuth(); const g = this.db.groups?.[gid]; if (g?.members) { if ((uid || me) !== me && !this._canModerate(g, me)) this._deny(); delete g.members[uid || me]; this._save(); } }
  async deleteGroup(gid) { const me = await this.ensureAuth(); if (!this._canModerate(this.db.groups?.[gid], me)) this._deny(); delete this.db.community[gid]; delete this.db.groups?.[gid]; this._save(); }
  async updateGroup(gid, patch) { const me = await this.ensureAuth(); const g = this.db.groups?.[gid]; if (!g) return; if (!this._canModerate(g, me)) this._deny(); Object.assign(g, patch); this._save(); }
  async requestJoin(gid, uid, alias) { const me = await this.ensureAuth(); const target = uid || me; const g = this.db.groups?.[gid]; if (!g) return; if (target !== me && !this._canModerate(g, me)) this._deny(); g.joinRequests = g.joinRequests || {}; g.joinRequests[target] = { alias: alias || '', ts: Date.now() }; this._save(); }
  async cancelJoinRequest(gid, uid) { const me = await this.ensureAuth(); const g = this.db.groups?.[gid]; if (g?.joinRequests) { if ((uid || me) !== me && !this._canModerate(g, me)) this._deny(); delete g.joinRequests[uid || me]; this._save(); } }
  async approveJoin(gid, uid) { const me = await this.ensureAuth(); const g = this.db.groups?.[gid]; if (!g) return; if (!this._canModerate(g, me)) this._deny(); g.members = g.members || {}; g.members[uid] = true; if (g.joinRequests) delete g.joinRequests[uid]; this._save(); }
  async rejectJoin(gid, uid) { const me = await this.ensureAuth(); const g = this.db.groups?.[gid]; if (!g) return; if (!this._canModerate(g, me)) this._deny(); if (g.joinRequests) delete g.joinRequests[uid]; this._save(); }
  async deletePost(gid, postId) { const me = await this.ensureAuth(); const p = this.db.community[gid]?.[postId]; if (p && p.userId !== me && !this._canModerate(this.db.groups?.[gid], me)) this._deny(); delete this.db.community[gid]?.[postId]; this._save(); }
  async loadComments(gid, postId) {
    const c = this.db.community[gid]?.[postId]?.comments || {};
    return Object.entries(c).map(([id, x]) => ({ id, ...structuredClone(x) })).sort((a, b) => a.ts - b.ts);
  }
  async addComment(gid, postId, data) {
    const me = await this.ensureAuth();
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
