// LanGo v2 — barcode subsystem: ZXing scanning, photo decode, multi-source lookup.
// Dependency-free ES module. ZXing (vendor/zxing.min.js) is lazy-loaded on first use.
//
// Why ZXing instead of html5-qrcode: html5-qrcode wraps an older ZXing build with a
// cropped qrbox + low fps, which misses 1D codes at angles / in poor light. This module
// uses the full-frame TRY_HARDER decode path, high-res camera constraints, continuous
// autofocus + torch where available, a photo-upload fallback, and a 4-source lookup
// chain (local index → Open Food Facts → Open Products Facts → UPCitemdb).

const RECENT_KEY = 'lango_recent_scans';
const RECENT_MAX = 10;

let zxingPromise = null;

/** Lazy-load vendor/zxing.min.js once. Resolves with the global ZXing namespace. */
export function loadZXing() {
  if (typeof window !== 'undefined' && window.ZXing?.BrowserMultiFormatReader) {
    return Promise.resolve(window.ZXing);
  }
  if (zxingPromise) return zxingPromise;
  zxingPromise = new Promise((resolve, reject) => {
    const sc = document.createElement('script');
    sc.src = new URL('vendor/zxing.min.js', document.baseURI).href;
    sc.onload = () => {
      if (window.ZXing?.BrowserMultiFormatReader) resolve(window.ZXing);
      else { zxingPromise = null; reject(new Error('ZXing loaded but BrowserMultiFormatReader missing')); }
    };
    sc.onerror = () => { zxingPromise = null; reject(new Error('Failed to load vendor/zxing.min.js')); };
    document.head.appendChild(sc);
  });
  return zxingPromise;
}

function buildHints(ZXing) {
  const F = ZXing.BarcodeFormat;
  const formats = [F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E, F.CODE_128, F.CODE_39, F.ITF, F.QR_CODE, F.DATA_MATRIX];
  const hints = new Map();
  hints.set(ZXing.DecodeHintType.POSSIBLE_FORMATS, formats);
  hints.set(ZXing.DecodeHintType.TRY_HARDER, true);
  // ALSO_INVERTED exists in newer ZXing builds; @zxing/library 0.21.3 does not expose it.
  // Guard it, and rely on the manual inverted retry in decodeImageFile() instead.
  if (ZXing.DecodeHintType.ALSO_INVERTED !== undefined) {
    hints.set(ZXing.DecodeHintType.ALSO_INVERTED, true);
  }
  return hints;
}

function formatName(ZXing, result) {
  try { return ZXing.BarcodeFormat[result.getBarcodeFormat()] || 'UNKNOWN'; }
  catch { return 'UNKNOWN'; }
}

function isFrameMiss(ZXing, err) {
  return err instanceof ZXing.NotFoundException
    || err instanceof ZXing.ChecksumException
    || err instanceof ZXing.FormatException;
}

/**
 * Start continuous camera scanning into `videoEl`.
 * @param {{videoEl: HTMLVideoElement,
 *          onResult: (code: string, format: string) => void,
 *          onState?: (state: 'scanning'|'found'|'error', detail?: any) => void}} opts
 * @returns {{stop: () => void, setTorch: (on: boolean) => Promise<boolean>, isTorchSupported: () => boolean}}
 *   The controller is returned synchronously; camera start is async (watch onState).
 *   The same code is re-reported at most once per 2s so the caller may keep scanning
 *   (e.g. rapid multi-product entry) or stop() on first result.
 */
export function createScanner({ videoEl, onResult, onState } = {}) {
  if (!videoEl) throw new Error('createScanner: videoEl is required');
  let reader = null;
  let stopped = false;
  let lastCode = '';
  let lastAt = 0;

  const state = (s, d) => { try { onState?.(s, d); } catch { /* listener errors must not kill scanning */ } };

  const getTrack = () => {
    const stream = videoEl.srcObject;
    return stream?.getVideoTracks?.()[0] || null;
  };

  const controller = {
    stop() {
      stopped = true;
      try { reader?.reset(); } catch { /* ignore */ }
      reader = null;
      try { getTrack()?.stop(); } catch { /* ignore */ }
      try { videoEl.srcObject = null; } catch { /* ignore */ }
    },
    isTorchSupported() {
      try {
        const caps = getTrack()?.getCapabilities?.();
        return !!caps && 'torch' in caps;
      } catch { return false; }
    },
    async setTorch(on) {
      const track = getTrack();
      if (!track || !controller.isTorchSupported()) return false;
      try {
        await track.applyConstraints({ advanced: [{ torch: !!on }] });
        return true;
      } catch { return false; }
    },
  };

  (async () => {
    try {
      const ZXing = await loadZXing();
      if (stopped) return;
      videoEl.setAttribute('playsinline', '');
      videoEl.muted = true;
      videoEl.autoplay = true;
      reader = new ZXing.BrowserMultiFormatReader(buildHints(ZXing), 120);
      const constraints = {
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
          advanced: [{ focusMode: 'continuous' }],
        },
        audio: false,
      };
      await reader.decodeFromConstraints(constraints, videoEl, (result, err) => {
        if (stopped) return;
        if (result) {
          const code = result.getText();
          const now = Date.now();
          if (code === lastCode && now - lastAt < 2000) return; // dedupe repeats
          lastCode = code; lastAt = now;
          const format = formatName(ZXing, result);
          state('found', { code, format });
          try { onResult?.(code, format); } catch { /* ignore */ }
        } else if (err && !isFrameMiss(ZXing, err)) {
          state('error', { name: err.name || 'DecodeError', message: err.message || String(err) });
        }
      });
      if (stopped) { controller.stop(); return; }
      // Best-effort continuous autofocus (advanced constraints are non-fatal if unsupported).
      try { await getTrack()?.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }); } catch { /* ignore */ }
      state('scanning', { torch: controller.isTorchSupported() });
    } catch (err) {
      if (!stopped) state('error', { name: err?.name || 'Error', message: err?.message || String(err) });
    }
  })();

  return controller;
}

async function loadImageSource(fileOrUrl) {
  if (typeof fileOrUrl === 'string') {
    return await new Promise((resolve, reject) => {
      const img = new Image();
      if (!fileOrUrl.startsWith('data:') && !fileOrUrl.startsWith('blob:')) img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('image load failed'));
      img.src = fileOrUrl;
    });
  }
  if (fileOrUrl instanceof Blob) {
    if (typeof createImageBitmap === 'function') {
      try { return await createImageBitmap(fileOrUrl); } catch { /* fall through */ }
    }
    const url = URL.createObjectURL(fileOrUrl);
    try { return await loadImageSource(url); }
    finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
  }
  if (fileOrUrl && (fileOrUrl instanceof HTMLImageElement || fileOrUrl instanceof HTMLCanvasElement)) return fileOrUrl;
  throw new Error('decodeImageFile: expected File, Blob, URL string, or image element');
}

function tryDecodeCanvas(ZXing, canvas, invert) {
  const reader = new ZXing.MultiFormatReader();
  reader.setHints(buildHints(ZXing));
  let source = new ZXing.HTMLCanvasElementLuminanceSource(canvas);
  if (invert && typeof source.invert === 'function') source = source.invert();
  const bitmap = new ZXing.BinaryBitmap(new ZXing.HybridBinarizer(source));
  const result = reader.decode(bitmap);
  return { code: result.getText(), format: formatName(ZXing, result) };
}

/**
 * Decode a barcode from a photo (file picker / gallery fallback).
 * Tries: full-res → inverted → half-scale → half-scale inverted.
 * @param {File|Blob|string|HTMLImageElement} fileOrUrl
 * @returns {Promise<{code: string, format: string}|null>}
 */
export async function decodeImageFile(fileOrUrl) {
  const ZXing = await loadZXing();
  const src = await loadImageSource(fileOrUrl);
  const w = src.naturalWidth || src.width;
  const h = src.naturalHeight || src.height;
  if (!w || !h) return null;

  const attempts = [];
  const draw = scale => {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * scale));
    c.height = Math.max(1, Math.round(h * scale));
    c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
    return c;
  };
  const full = draw(Math.min(1, 2400 / Math.max(w, h)));
  attempts.push([full, false], [full, true]);
  if (Math.max(w, h) > 900) {
    const half = draw(Math.min(0.5, 1200 / Math.max(w, h)));
    attempts.push([half, false], [half, true]);
  }
  for (const [canvas, invert] of attempts) {
    try { return tryDecodeCanvas(ZXing, canvas, invert); }
    catch { /* NotFound etc. → next attempt */ }
  }
  return null;
}

/* ═══════════ LOOKUP ═══════════ */

const CATEGORY_RULES = [
  ['cars', ['automotive', 'vehicle', 'car-part', 'tire', 'motorcycle']],
  ['appliances', ['appliance', 'refrigerator', 'washing-machine', 'air-conditioner', 'oven', 'freezer']],
  ['furniture', ['furniture', 'sofa', 'wardrobe', 'mattress']],
  ['building', ['construction', 'cement', 'paint', 'plumbing', 'building-material']],
  ['sports', ['sport', 'fitness', 'bicycle', 'cycling']],
  ['kids', ['toy', 'baby', 'kids', 'children']],
  ['books', ['book', 'stationery', 'office-suppl']],
  ['pets', ['pet', 'animal']],
  ['pharmacy', ['pharmac', 'medicine', 'medicament', 'dietary-supplement', 'vitamin', 'first-aid', 'medical-supplies', 'drug']],
  ['beauty', ['beauty', 'personal-care', 'hair-care', 'skin-care', 'cosmetic', 'shampoo', 'soap', 'hygiene', 'fragrance', 'makeup', 'make-up', 'perfume', 'deodorant', 'toothpaste']],
  ['electronics', ['electronic', 'cell-phone', 'smartphone', 'computer', 'audio', 'television', 'batter']],
  ['clothing', ['cloth', 'apparel', 'fashion', 'shoe', 'textile', 'garment', 'footwear']],
  ['home', ['household', 'cleaning', 'kitchen', 'detergent', 'laundry', 'home-care', 'dishwash', 'paper-product']],
  ['food', ['food', 'beverage', 'snack', 'dairy', 'meat', 'breakfast', 'dessert', 'spread', 'meal', 'drink', 'juice', 'coffee', 'tea', 'cereal', 'pasta', 'rice', 'oil', 'sauce', 'cheese', 'milk', 'yogurt', 'bread', 'biscuit', 'chocolate', 'candy', 'confection', 'frozen', 'canned', 'fruit', 'vegetable', 'grocer', 'plant-based']],
];

/** Map OFF/OPF categories_tags or a free-text category to a LanGo category id. */
export function guessCategory(tagsOrText, fallback = 'general') {
  const hay = (Array.isArray(tagsOrText) ? tagsOrText.join(' ') : String(tagsOrText || '')).toLowerCase();
  if (!hay) return fallback;
  for (const [cat, keys] of CATEGORY_RULES) {
    if (keys.some(k => hay.includes(k))) return cat;
  }
  return fallback;
}

async function fetchJSON(url, timeoutMs = 6000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
    if (!res.ok) return null; // 404 = not found; 429 = rate-limited → skip source
    return await res.json();
  } catch { return null; } // CORS / network / timeout → skip source
  finally { clearTimeout(timer); }
}

const firstBrand = s => String(s || '').split(',')[0].trim();

async function fromOpenFacts(base, code, sourceId) {
  const fields = 'product_name,product_name_ar,product_name_fr,brands,image_front_url,categories_tags';
  const data = await fetchJSON(`${base}/api/v2/product/${encodeURIComponent(code)}.json?fields=${fields}`);
  const p = data?.status === 1 ? data.product : null;
  if (!p) return null;
  return {
    source: sourceId,
    name: (p.product_name_ar || p.product_name_fr || p.product_name || '').trim(),
    brand: firstBrand(p.brands),
    image_url: (p.image_front_url || '').replace(/\.(200|small|thumb)\./g, '.400.'),
    categoryGuess: guessCategory(p.categories_tags, sourceId === 'openfoodfacts' ? 'food' : 'general'),
  };
}

async function fromUPCitemdb(code) {
  const data = await fetchJSON(`https://api.upcitemdb.com/prod/trial/lookup?upc=${encodeURIComponent(code)}`);
  const item = data?.code === 'OK' ? data.items?.[0] : null;
  if (!item) return null;
  return {
    source: 'upcitemdb',
    name: (item.title || '').trim(),
    brand: (item.brand || '').trim(),
    image_url: item.images?.[0] || '',
    categoryGuess: guessCategory(item.category, 'general'),
  };
}

/**
 * Look up a barcode: local index first, then Open Food Facts → Open Products Facts →
 * UPCitemdb, merging fields (first non-empty value wins per field; a 'general'
 * category guess does not block a later, more specific one). Sources that fail
 * (404 / 429 / CORS / offline) are skipped silently.
 * @param {string} code
 * @param {(code: string) => Promise<{name?: string, image_url?: string, brand?: string, category?: string}|null>} [localLookupFn]
 * @returns {Promise<{found: boolean, source: string|null, sources: string[], name: string,
 *                    brand: string, image_url: string, categoryGuess: string, code: string}>}
 *   `source` is the first source that contributed data; `sources` lists every contributor.
 *   categoryGuess ∈ food|clothing|beauty|pharmacy|electronics|home|general.
 */
export async function lookupBarcode(code, localLookupFn) {
  const clean = String(code || '').trim();
  const out = { found: false, source: null, sources: [], name: '', brand: '', image_url: '', categoryGuess: 'general', code: clean };
  if (!clean) return out;

  const merge = hit => {
    if (!hit) return;
    let contributed = false;
    for (const f of ['name', 'brand', 'image_url']) {
      if (!out[f] && hit[f]) { out[f] = hit[f]; contributed = true; }
    }
    if (out.categoryGuess === 'general' && hit.categoryGuess && hit.categoryGuess !== 'general') {
      out.categoryGuess = hit.categoryGuess; contributed = true;
    }
    if (contributed || hit.name || hit.image_url) {
      if (!out.source) out.source = hit.source;
      if (!out.sources.includes(hit.source)) out.sources.push(hit.source);
    }
  };
  const complete = () => !!(out.name && out.brand && out.image_url && out.categoryGuess !== 'general');

  if (typeof localLookupFn === 'function') {
    try {
      const d = await localLookupFn(clean);
      if (d) merge({
        source: 'local',
        name: (d.name || '').trim(),
        brand: (d.brand || '').trim(),
        image_url: d.image_url || '',
        categoryGuess: d.categoryGuess || d.category || 'general',
      });
    } catch { /* local index unavailable → remote chain */ }
  }
  if (!complete()) merge(await fromOpenFacts('https://world.openfoodfacts.org', clean, 'openfoodfacts'));
  if (!complete()) merge(await fromOpenFacts('https://world.openproductsfacts.org', clean, 'openproductsfacts'));
  if (!complete()) merge(await fromUPCitemdb(clean));

  out.found = !!(out.name || out.brand || out.image_url);
  return out;
}

/* ═══════════ RECENT SCANS ═══════════ */

/** @returns {Array<{code: string, name: string, ts: number}>} newest first, max 10. */
export function loadRecentScans() {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    return Array.isArray(raw) ? raw.filter(r => r && r.code).slice(0, RECENT_MAX) : [];
  } catch { return []; }
}

/** Add a scan (dedupe by code, newest first). Returns the updated list. */
export function pushRecentScan({ code, name = '', ts = Date.now() } = {}) {
  if (!code) return loadRecentScans();
  const list = loadRecentScans().filter(r => r.code !== code);
  list.unshift({ code: String(code), name: String(name || ''), ts });
  const trimmed = list.slice(0, RECENT_MAX);
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(trimmed)); } catch { /* storage full/blocked */ }
  return trimmed;
}
