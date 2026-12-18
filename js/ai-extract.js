// LanGo v2 — AI shelf-photo extraction (Firebase AI Logic / Gemini).
//
// Self-contained module: imports NO app files. Everything arrives via `opts`.
// No Gemini API key ever appears in browser code — calls go through Firebase
// AI Logic, protected by Firebase App Check (reCAPTCHA Enterprise).
//
// Exported API:
//   extractFromImage(file, opts)      -> Promise<{rows, source:'mock'|'ai', model?}>
//   fileToInlineData(file)            -> Promise<{data: base64, mimeType}>
//   buildCorrectionRecord(o, c, sid)  -> plain object for `ai_corrections`
//
// opts = {
//   demo: boolean,               // true -> deterministic local mock (offline)
//   firebaseApp: app | null,     // initialized FirebaseApp (live path)
//   appCheckSiteKey: string,     // reCAPTCHA Enterprise site key (public); '' = not set up yet
//   lang: 'ar' | 'en',           // prompt language (default 'ar')
//   model?: string,              // optional model override
//   sdkVersion?: string,         // optional gstatic SDK version override
//   onStage?: (stage) => void    // 'preparing' (image processing) |
//                                // 'reading' (model call) | 'retrying'
// }
//
// rows = [{ name, price: number|null, category, barcode: string|null,
//           confidence: number|null, priceVisible: boolean,
//           barcodeVisible: boolean }]
//
// Price/barcode enforcement (live failure 17 Dec 2026: gemini-3.8-flash
// invented prices 200/200/150 and barcodes 6130502001018… for a photo
// with NO price tags and NO readable barcodes, despite prompt hardening):
// the model must also emit price_visible / barcode_visible booleans, and
// normalization strips any price/barcode whose flag is not literally
// true. Prompt-only enforcement proved insufficient — the client is the
// authority.
//
// Live-path failures throw an Error with `.code` one of
// 'AI_NOT_CONFIGURED' | 'AI_UNAVAILABLE' | 'AI_PARSE' and a short Arabic
// `.userMessage` safe to show to the seller.

export const AI_CATEGORIES = ['food', 'clothing', 'beauty', 'pharmacy', 'electronics', 'appliances', 'furniture', 'home', 'cars', 'building', 'sports', 'kids', 'books', 'pets', 'services', 'general', 'other'];
// Model chain (round 12 — free-tier capacity strategy, Dec 2026 limits):
// gemini-3.5-flash-lite 500/day → gemini-3.1-flash-lite 500/day →
// gemma-4-31b-it 14,400/day (open-weights Gemma 4 on the Gemini API,
// multimodal; verified ID via Gemma docs) → gemini-3.8-flash 20/day
// (best quality: escalation when lite/Gemma rows come back empty or
// nameless, not just on errors) → gemini-2.5-flash-lite tail.
// ≈15,400 free extractions/day before any billing. Google deprecated
// the general-use 2.5 models for new projects (2 Nov 2026), so only
// the routed 2.5-flash-lite remains as a tail fallback.
export const DEFAULT_AI_MODEL = 'gemini-3.5-flash-lite';
export const ESCALATION_MODEL = 'gemini-3.8-flash';
export const AI_MODEL_CHAIN = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemma-4-31b-it', 'gemini-3.8-flash', 'gemini-2.5-flash-lite'];
export const MODEL_DAILY_LIMITS = { 'gemini-3.5-flash-lite': 500, 'gemini-3.1-flash-lite': 500, 'gemma-4-31b-it': 14400, 'gemini-3.8-flash': 20, 'gemini-2.5-flash-lite': 500 };

// firebase-ai.js does not exist in SDK 10.12.2 (only the old
// firebase-vertexai-preview.js). These gstatic versions ship firebase-ai.js
// with getAI()/GoogleAIBackend and were verified to resolve (HTTP 200).
const SDK_VERSIONS = ['12.2.1', '11.10.0'];
const GSTATIC = 'https://www.gstatic.com/firebasejs';
const MAX_ROWS = 50;
// Per-model timeout (round 10): 45s was too short on Lotfi's phone
// connection — gemini-3.8-flash timed out and ended everything. 60s per
// model, and a timeout now falls through to the next model (see
// runModelChain) with one automatic retry after the chain exhausts.
export const AI_TIMEOUT_MS = 60000;
// AI image payload caps (round 10): smaller payload for slow connections.
export const AI_MAX_DIM = 1280;
export const AI_JPEG_QUALITY = 0.8;
// External image-URL load-test timeout (seller product form).
export const IMG_URL_TIMEOUT_MS = 8000;

const USER_MESSAGES = {
  ar: {
    AI_NOT_CONFIGURED: 'الذكاء الاصطناعي غير مفعّل بعد. فعّله من إعدادات Firebase ثم حاول مجددًا.',
    AI_APPCHECK: 'تعذّر التحقق من أمان التطبيق (App Check). أعد المحاولة، وإن تكرر فالمشكلة في إعدادات Firebase.',
    AI_PERMISSION: 'رفضت خدمة الذكاء الاصطناعي الطلب (صلاحيات). المشكلة في إعدادات Firebase.',
    AI_REGION: 'خدمة الذكاء الاصطناعي غير متاحة في هذه المنطقة حاليًا.',
    AI_QUOTA: 'بلغ الذكاء الاصطناعي حدّه المؤقت. حاول بعد دقائق.',
    AI_MODEL: 'نموذج الذكاء الاصطناعي غير متاح حاليًا. حاول مجددًا.',
    AI_NETWORK: 'انقطع الاتصال أثناء الاستخراج. تحقق من الإنترنت وحاول مجددًا.',
    AI_UNAVAILABLE: 'الذكاء الاصطناعي غير متاح حاليًا. حاول مرة أخرى بعد قليل.',
    AI_PARSE: 'تعذّرت قراءة المنتجات من الصورة. جرّب صورة أوضح بإضاءة أفضل.'
  },
  en: {
    AI_NOT_CONFIGURED: 'AI is not enabled yet. Enable it in Firebase settings, then try again.',
    AI_APPCHECK: 'App security check (App Check) failed. Try again; if it repeats, the issue is in Firebase settings.',
    AI_PERMISSION: 'The AI service rejected the request (permissions). The issue is in Firebase settings.',
    AI_REGION: 'The AI service is not available in this region right now.',
    AI_QUOTA: 'The AI hit its temporary limit. Try again in a few minutes.',
    AI_MODEL: 'The AI model is unavailable right now. Try again.',
    AI_NETWORK: 'The connection dropped during extraction. Check your internet and try again.',
    AI_UNAVAILABLE: 'AI is unavailable right now. Try again shortly.',
    AI_PARSE: 'Could not read products from the photo. Try a clearer, well-lit photo.'
  }
};
// Language for user-facing messages; set from opts.lang in extractFromImage
// (module stays import-free). Seller UI maps codes to i18n strings anyway.
let msgLang = 'ar';

export function userMessageFor(code, lang = msgLang) {
  const table = USER_MESSAGES[lang === 'en' ? 'en' : 'ar'];
  return table[code] || table.AI_UNAVAILABLE;
}

/** Raw, diagnosable detail for a failure: stage + SDK code + HTTP status +
 *  the FULL message (no mid-sentence truncation — the UI detail area
 *  scrolls). When the error carries per-model attempts, they lead. */
export function errorDetail(err) {
  if (!err) return '';
  const status = httpStatus(err);
  const head = `${err.stage ? `stage=${err.stage} ` : ''}${err.code ? `[${err.code}] ` : ''}${status ? `HTTP ${status} ` : ''}${err.message || String(err)}`.replace(/\s+/g, ' ').trim();
  const attempts = formatAttempts(err.attempts);
  return attempts ? `${attempts}\n${head}` : head;
}

/** Compact per-model outcome line, e.g.
 *  "gemini-3.8-flash:404 · gemini-3.5-flash-lite:403 · gemini-2.5-flash:404" */
export function formatAttempts(attempts) {
  if (!Array.isArray(attempts) || !attempts.length) return '';
  return attempts.map(a => `${a.model}:${a.outcome}`).join(' · ');
}

/** True for our own per-model timeout and SDK timeout-shaped errors. */
export function isTimeoutError(err) {
  if (!err) return false;
  if (err.isTimeout === true) return true;
  const msg = `${err.code || ''} ${err.message || ''}`.toLowerCase();
  return msg.includes('timed out') || msg.includes('timeout') || msg.includes('deadline exceeded');
}

function makeTimeoutError(ms) {
  const e = new Error(`AI request timed out after ${Math.round(ms / 1000)}s.`);
  e.isTimeout = true;
  return e;
}

/** Race a promise against a timeout; rejects with an isTimeout error.
 *  The timer is always cleared once the race settles. */
export async function withTimeout(promise, ms) {
  let timer = null;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(makeTimeoutError(ms)), ms); })
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

function attemptOutcome(err) {
  // Quota gets its own token (gemini-3.8-flash:quota) — a bare 429 in
  // تفاصيل reads like a generic HTTP failure.
  if (classifyError(err) === 'AI_QUOTA') return 'quota';
  const status = httpStatus(err);
  if (status) return String(status);
  // Timeouts get their own outcome token (e.g. gemini-3.8-flash:timeout)
  // instead of collapsing into 'network', so تفاصيل stays diagnosable.
  if (isTimeoutError(err)) return 'timeout';
  const cls = classifyError(err);
  return cls.replace(/^AI_/, '').toLowerCase();
}

function aiError(code, detail, cause) {
  const e = new Error(detail || code);
  e.code = code;
  e.userMessage = userMessageFor(code);
  e.stage = cause?.stage || e.stage;
  if (Array.isArray(cause?.attempts)) e.attempts = cause.attempts;
  e.detail = cause !== undefined ? errorDetail(cause) : errorDetail(e);
  if (!e.detail) e.detail = `[${code}] ${e.message}`;
  if (cause !== undefined) e.cause = cause;
  return e;
}

function stageError(stage, cause) {
  const e = cause instanceof Error ? cause : new Error(String(cause || stage));
  if (!e.stage) e.stage = stage;
  return e;
}

/* ───────────────────────── demo mock ───────────────────────── */

// Fixed sample shelf (mirrors the demo seed store s1) so the whole
// review-and-save flow is testable offline with ?demo=1. Raw rows carry
// the visibility flags and pass through the same normalization as live
// output — every parse path is enforced, no exceptions.
const MOCK_ROWS = [
  { name: 'حليب كانديا 1ل', price: 130, price_visible: true, category: 'food', barcode: '6194002800011', barcode_visible: true, confidence: 0.96 },
  { name: 'زيت عافية 5ل', price: 950, price_visible: true, category: 'food', barcode: null, barcode_visible: false, confidence: 0.92 },
  { name: 'سكر أبيض 1كغ', price: 95, price_visible: true, category: 'food', barcode: null, barcode_visible: false, confidence: 0.89 },
  { name: 'قهوة فاكتو 250غ', price: 250, price_visible: true, category: 'food', barcode: null, barcode_visible: false, confidence: 0.94 },
  { name: 'منظف أرضية 1ل', price: 320, price_visible: true, category: 'general', barcode: null, barcode_visible: false, confidence: 0.85 }
];

async function extractMock(file) {
  await new Promise(r => setTimeout(r, 900)); // simulate analysis time
  const name = String(file?.name || '').toLowerCase();
  if (name.includes('empty')) return { rows: [], source: 'mock' };
  // Simulates the live tag-less-photo failure: model invents prices and
  // barcodes with honest false flags — normalization must strip them.
  if (name.includes('notags')) return { rows: normalizeRows([
    { name: 'شوكولاتة أمباسادور', price: 200, price_visible: false, category: 'food', barcode: '6130502001018', barcode_visible: false, confidence: 0.9 },
    { name: 'ماكسون كاراميل', price: 150, price_visible: false, category: 'food', barcode: '6130502004019', barcode_visible: false, confidence: 0.88 }
  ]), source: 'mock' };
  return { rows: normalizeRows(MOCK_ROWS), source: 'mock' };
}

/* ───────────────────────── sanitizing ───────────────────────── */

const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
function toLatinDigits(s) {
  return String(s).replace(/[٠-٩]/g, d => String(ARABIC_DIGITS.indexOf(d)));
}

function parsePrice(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? Math.round(v * 100) / 100 : null;
  let s = toLatinDigits(v)
    .replace(/د\.?\s?ج\.?|DZD|DA\b|dinars?/gi, '')
    .replace(/[\s\u00A0\u202F']/g, '')
    .trim();
  if (!s) return null;
  // "1.250" (thousands dot) vs "95.5" (decimal dot) vs "95,5" (decimal comma)
  if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  else if (/^\d+,\d{1,2}$/.test(s)) s = s.replace(',', '.');
  else s = s.replace(/,/g, '');
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
}

function parseBarcode(v) {
  if (v === null || v === undefined) return null;
  const digits = toLatinDigits(v).replace(/\D/g, '');
  return digits.length >= 6 && digits.length <= 14 ? digits : null;
}

function parseCategory(v) {
  const c = String(v || '').trim().toLowerCase();
  return AI_CATEGORIES.includes(c) ? c : 'general';
}

function parseConfidence(v) {
  let n = typeof v === 'string' ? Number(toLatinDigits(v).replace(',', '.')) : v;
  if (typeof n !== 'number' || !Number.isFinite(n)) return null;
  if (n > 1 && n <= 100) n = n / 100; // tolerate percent form
  return n >= 0 && n <= 1 ? Math.round(n * 100) / 100 : null;
}

function sanitizeRow(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const name = String(raw.name ?? '').trim().replace(/\s+/g, ' ').slice(0, 120);
  if (!name) return null;
  // Visibility enforcement: ONLY the literal boolean true keeps a value.
  // Missing flags, false, or truthy non-booleans ("true", 1) all strip —
  // a price/barcode the model cannot claim to have read does not exist.
  const priceVisible = raw.price_visible === true;
  const barcodeVisible = raw.barcode_visible === true;
  return {
    name,
    price: priceVisible ? parsePrice(raw.price) : null,
    priceVisible,
    category: parseCategory(raw.category),
    barcode: barcodeVisible ? parseBarcode(raw.barcode) : '',
    barcodeVisible,
    confidence: parseConfidence(raw.confidence)
  };
}

function sanitizeRows(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const raw of list) {
    const row = sanitizeRow(raw);
    if (row) out.push(row);
    if (out.length >= MAX_ROWS) break;
  }
  return out;
}

/**
 * Normalize raw model rows into review rows, enforcing price/barcode
 * visibility: price_visible !== true → price null; barcode_visible
 * !== true → barcode ''. Every parse path (schema, prompt-only JSON,
 * demo mock) goes through here.
 */
export function normalizeRows(list) { return sanitizeRows(list); }

/* ───────────────────────── image → inline data ───────────────────────── */

function bytesToBase64(bytes) {
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

/**
 * Prepare the image for Gemini: cap the longest side at AI_MAX_DIM
 * (1280px, aspect ratio preserved exactly), JPEG quality
 * AI_JPEG_QUALITY (0.8) — reduced in round 10 for slow connections.
 * EXIF orientation is honored via createImageBitmap imageOrientation.
 * Files already small (<300 KB and within the cap) are sent untouched.
 * Returns inline-data parts: { data: base64, mimeType }. Outside a
 * browser (no canvas) falls back to the raw file bytes.
 */
export async function fileToInlineData(file) {
  if (!file || (typeof file.arrayBuffer !== 'function' && typeof Blob === 'undefined')) {
    throw aiError('AI_PARSE', 'No readable image file was provided.');
  }
  const canCanvas = typeof document !== 'undefined' && typeof document.createElement === 'function';
  if (canCanvas && typeof file.arrayBuffer === 'function') {
    try {
      let bitmap;
      if (typeof createImageBitmap === 'function') {
        try { bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
        catch { bitmap = await createImageBitmap(file); }
      } else bitmap = await loadImageElement(file);
      const ow = bitmap.width, oh = bitmap.height;
      if (file.size < 300 * 1024 && Math.max(ow, oh) <= AI_MAX_DIM && /^image\/(jpeg|png|webp)$/.test(file.type || '')) {
        if (typeof bitmap.close === 'function') bitmap.close();
        const buf = await file.arrayBuffer();
        return { data: bytesToBase64(new Uint8Array(buf)), mimeType: file.type };
      }
      const scale = Math.min(1, AI_MAX_DIM / Math.max(ow, oh));
      const w = Math.max(1, Math.round(ow * scale));
      const h = Math.max(1, Math.round(oh * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      canvas.getContext('2d').drawImage(bitmap, 0, 0, w, h);
      if (typeof bitmap.close === 'function') bitmap.close();
      const url = canvas.toDataURL('image/jpeg', AI_JPEG_QUALITY);
      return { data: url.slice(url.indexOf(',') + 1), mimeType: 'image/jpeg' };
    } catch (e) {
      if (e && e.code) throw e;
      throw aiError('AI_PARSE', 'The image could not be decoded.', e);
    }
  }
  // Non-browser fallback (tests / tooling): raw bytes, no resize.
  try {
    const buf = await file.arrayBuffer();
    return { data: bytesToBase64(new Uint8Array(buf)), mimeType: file.type || 'image/jpeg' };
  } catch (e) {
    throw aiError('AI_UNAVAILABLE', 'The image bytes could not be read.', e);
  }
}

function loadImageElement(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = err => { URL.revokeObjectURL(url); reject(err); };
    img.src = url;
  });
}

/* ─────────────── external image-URL validation ─────────────── */
// Shared with the seller product form (round 10): a pasted share-page
// link (e.g. share.google/…) is NOT a direct image. The only reliable
// guard is an actual load test — no host/path blocklist. Lives here
// because this module already owns image preparation and is the
// node-testable surface (seller.js cannot be imported under node).

/** Classify a raw URL string without loading anything.
 *  -> { kind: 'empty'|'data'|'http'|'invalid', url } (url trimmed). */
export function classifyImageUrl(raw) {
  const url = String(raw ?? '').trim();
  if (!url) return { kind: 'empty', url };
  if (/^data:image\//i.test(url)) return { kind: 'data', url };
  let parsed;
  try { parsed = new URL(url); } catch { return { kind: 'invalid', url }; }
  if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return { kind: 'http', url };
  return { kind: 'invalid', url };
}

/**
 * Load-test an image URL. Never rejects; resolves to
 *   { ok: true, url, kind, width, height }          (real natural size)
 *   { ok: false, url, kind, reason }                reason one of
 *     'empty' | 'invalid' | 'load-error' | 'timeout'
 * opts: { timeoutMs = IMG_URL_TIMEOUT_MS, ImageCtor } — ImageCtor is
 * injectable for unit tests. crossOrigin is deliberately NOT set: we
 * need a load test + dimensions, not canvas pixels, and requiring CORS
 * would reject perfectly displayable hotlinked images.
 */
export function validateImageUrl(raw, opts = {}) {
  const { kind, url } = classifyImageUrl(raw);
  if (kind === 'empty') return Promise.resolve({ ok: false, url, kind, reason: 'empty' });
  if (kind === 'invalid') return Promise.resolve({ ok: false, url, kind, reason: 'invalid' });
  const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : IMG_URL_TIMEOUT_MS;
  const ImageCtor = opts.ImageCtor || (typeof Image !== 'undefined' ? Image : null);
  if (!ImageCtor) return Promise.resolve({ ok: false, url, kind, reason: 'load-error' });
  return new Promise(resolve => {
    const img = new ImageCtor();
    let settled = false;
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      img.onload = null; img.onerror = null;
      resolve(result);
    };
    const timer = setTimeout(() => finish({ ok: false, url, kind, reason: 'timeout' }), timeoutMs);
    img.onload = () => {
      const width = img.naturalWidth || 0, height = img.naturalHeight || 0;
      // A "loaded" image with no natural size is not a usable image.
      if (width > 0 && height > 0) finish({ ok: true, url, kind, width, height });
      else finish({ ok: false, url, kind, reason: 'load-error' });
    };
    img.onerror = () => finish({ ok: false, url, kind, reason: 'load-error' });
    img.src = url;
  });
}

/* ───────────────────────── prompt + schema ───────────────────────── */

export function buildPrompt(lang, rootKind, secondChance = false) {
  // Round 20 image search: identify ONE product for a price search.
  // No price/barcode fields exist in this mode — nothing to invent.
  if (rootKind === 'identify') {
    return lang === 'en'
      ? [
        'You are looking at a photo of a single product (packaging or the product itself) in Algeria.',
        'Identify the ONE main product. Return ONLY a JSON object: {"name": "...", "category": "...", "confidence": 0.0}.',
        '- name: brand + product + variant exactly as printed (Arabic or French), including size/weight when visible;',
        '- category: one of food, clothing, beauty, pharmacy, electronics, appliances, furniture, home, cars, building, sports, kids, books, pets, services, general, other;',
        '- confidence: your confidence, 0 to 1.',
        'Do NOT output any price or barcode. If no product is identifiable, return {"name": "", "category": "general", "confidence": 0}.',
        'Return ONLY the JSON object. No markdown, no explanation.'
      ].join('\n')
      : [
        'أنت تنظر إلى صورة منتج واحد (غلافه أو المنتج نفسه) في الجزائر.',
        'تعرّف على المنتج الرئيسي الواحد. أعد فقط كائن JSON: {"name": "...", "category": "...", "confidence": 0.0}.',
        '- name: العلامة + اسم المنتج + النوع كما هو مطبوع تمامًا (بالعربية أو الفرنسية)، مع الحجم/الوزن إن ظهرا؛',
        '- category: واحدة من food, clothing, beauty, pharmacy, electronics, appliances, furniture, home, cars, building, sports, kids, books, pets, services, general, other؛',
        '- confidence: درجة ثقتك، من 0 إلى 1.',
        'لا تُخرج أي سعر أو باركود. إن تعذّر التعرف على أي منتج فأعد {"name": "", "category": "general", "confidence": 0}.',
        'أعد كائن JSON فقط. دون markdown ودون شرح.'
      ].join('\n');
  }
  const tail = rootKind === 'object'
    ? 'Return ONLY a JSON object of the form {"products": [ ... ]}. No markdown, no explanation.'
    : 'Return ONLY a JSON array of product objects. No markdown, no explanation.';
  if (lang === 'en') {
    return [
      'You are reading a photo of products in a shop in Algeria. The photo may show a shelf, stacked products, or product packaging — price tags may or may not be visible.',
      'Extract EVERY identifiable product, even when no price is visible anywhere in the photo. A missing price is never a reason to skip a product: set price to null and let the merchant fill it in. NEVER return an empty list when any product packaging or product name is visible.',
      'For each distinct product return:',
      '- name: brand + product + variant exactly as printed (Arabic or French), e.g. "Ambassador chocolate", "Maxon Caramel", including size/weight when visible. Stacked identical units count as ONE row;',
      '- price: ONLY a number you can literally read on a price tag, shelf label or price sticker visible in the photo for that product. If no price tag for that product is clearly visible, price MUST be null. NEVER estimate, guess, round, or recall a typical/market price from your knowledge of the product, its brand, its size, or from other products in the photo. A price whose digits you cannot see printed in the photo does not exist — output null;',
      '- price_visible: true ONLY if you can literally read that price\'s digits printed on a price tag, shelf label or sticker in the photo. If you cannot see the digits, price_visible MUST be false and price MUST be null. The app discards any price whose price_visible is not true, so an invented price is useless as well as wrong;',
      '- category: one of food, clothing, beauty, pharmacy, electronics, appliances, furniture, home, cars, building, sports, kids, books, pets, services, general, other;',
      '- barcode: the barcode digits only if every digit is clearly readable, otherwise null. Never invent or recall barcode digits;',
      '- barcode_visible: true ONLY if you can literally read every barcode digit in the photo. If any digit is not readable, barcode_visible MUST be false and barcode MUST be null. The app discards any barcode whose barcode_visible is not true;',
      '- confidence: your confidence in this row, 0 to 1.',
      'Read text on packaging spines and sides too, not only front labels. Ignore people, shelving and background. Do not invent products or prices — an invented price is a serious error, and null is always the correct answer when no price tag is visible.',
      'Before answering, check every price and barcode: can you see its digits printed in the photo? If not, set the value to null and its _visible flag to false.',
      ...(secondChance ? ['Look again carefully: list every product whose brand or name you can read anywhere in the photo, even partially.'] : []),
      tail
    ].join('\n');
  }
  return [
    'أنت تقرأ صورة منتجات في محل تجاري في الجزائر. قد تُظهر الصورة رفًّا أو منتجات مكدّسة أو أغلفة منتجات — وقد تظهر بطاقات الأسعار أو لا تظهر.',
    'استخرج كل منتج يمكن التعرف عليه، حتى إن لم يظهر أي سعر في الصورة. غياب السعر ليس سببًا أبدًا لتخطي منتج: ضع price بقيمة null وسيملؤه التاجر بنفسه. لا تُعد قائمة فارغة أبدًا ما دام أي غلاف منتج أو اسم منتج ظاهرًا.',
    'لكل منتج مميّز أعد:',
    '- name: العلامة + اسم المنتج + النوع كما هو مطبوع تمامًا (بالعربية أو الفرنسية)، مثل «شوكولاتة أمباسادور» و«ماكسون كاراميل» و«أمباسادور أسود»، مع الحجم/الوزن إن ظهرا. الوحدات المكدّسة المتماثلة تُحسب صفًا واحدًا؛',
    '- price: رقم تقرؤه حرفيًا فقط على بطاقة سعر أو ملصق سعر ظاهر في الصورة لذلك المنتج. إن لم تظهر بطاقة سعر ذلك المنتج بوضوح، يجب أن يكون price بقيمة null. لا تقدّر ولا تخمّن ولا تقرّب ولا تستحضر سعرًا معتادًا أو سعريًا من معرفتك بالمنتج أو علامته أو حجمه أو من منتجات أخرى في الصورة أبدًا. السعر الذي لا ترى أرقامه مطبوعة في الصورة غير موجود — أخرج null؛',
    '- price_visible: قيمة true فقط إن كنت تقرأ أرقام ذلك السعر حرفيًا مطبوعة على بطاقة سعر أو ملصق سعر في الصورة. إن لم ترَ الأرقام، يجب أن يكون price_visible بقيمة false وأن يكون price بقيمة null. التطبيق يحذف أي سعر لا يكون price_visible له true، فالسعر المخترع عديم الفائدة فضلًا عن كونه خطأ؛',
    '- category: واحدة من food (مواد غذائية)، clothing (ملابس)، beauty (تجميل)، pharmacy (صيدلية)، electronics (إلكترونيات)، appliances (أجهزة كهرومنزلية)، furniture (أثاث)، home (منزل)، cars (سيارات)، building (مواد بناء)، sports (رياضة)، kids (أطفال)، books (كتب)، pets (حيوانات)، services (خدمات)، general (عام)، other (أخرى)؛',
    '- barcode: أرقام الباركود فقط إن كانت كل الأرقام واضحة تمامًا، وإلا null. لا تخترع أرقام باركود ولا تستحضرها أبدًا؛',
    '- barcode_visible: قيمة true فقط إن كنت تقرأ كل أرقام الباركود حرفيًا في الصورة. إن تعذّرت قراءة أي رقم، يجب أن يكون barcode_visible بقيمة false وأن يكون barcode بقيمة null. التطبيق يحذف أي باركود لا يكون barcode_visible له true؛',
    '- confidence: درجة ثقتك في هذا الصف، من 0 إلى 1.',
    'اقرأ النصوص على جوانب الأغلفة وحوافها أيضًا، لا الواجهات فقط. تجاهل الأشخاص والرفوف والخلفية. لا تخترع منتجات أو أسعارًا — اختراع سعر خطأ جسيم، وnull هي الإجابة الصحيحة دائمًا عند غياب بطاقة سعر ظاهرة.',
    'قبل الإجابة، راجع كل سعر وباركود: هل ترى أرقامه مطبوعة في الصورة؟ إن لم ترها فاجعل القيمة null وعلم _visible بقيمة false.',
    ...(secondChance ? ['انظر مجددًا بعناية: اذكر كل منتج تستطيع قراءة علامته أو اسمه في أي موضع من الصورة، ولو جزئيًا.'] : []),
    tail
  ].join('\n');
}

export function buildResponseSchema(aiMod, rootKind) {
  // The price description is a hard instruction, not documentation: the
  // model must emit null unless the price digits are literally visible
  // on a tag/label in the photo (live failure 17 Dec 2026: invented
  // 300/300/100/1000 prices on a photo with no price tags). The
  // *_visible booleans are REQUIRED (not optional) so the model must
  // decide explicitly; normalization strips any value whose flag is
  // not true (live failure later that day: invented 200/200/150 +
  // barcodes despite the prompt — enforcement now lives client-side).
  const PRICE_DESC = 'Shelf price in DZD ONLY if its digits are literally readable on a price tag, shelf label or sticker visible in the photo for this product. If no price tag is clearly visible, this MUST be null. Never estimate, guess, or recall a typical price from product knowledge.';
  const PRICE_VISIBLE_DESC = 'true ONLY if you can literally read this price\'s digits printed on a price tag, shelf label or sticker in the photo. If you cannot see the digits, this MUST be false and price MUST be null.';
  const BARCODE_DESC = 'Barcode digits ONLY if every digit is literally readable in the photo; otherwise null. Never invent or recall barcode digits.';
  const BARCODE_VISIBLE_DESC = 'true ONLY if you can literally read every barcode digit in the photo. If any digit is not readable, this MUST be false and barcode MUST be null.';
  const Schema = aiMod?.Schema;
  const ST = aiMod?.SchemaType;
  if (rootKind === 'identify') {
    if (Schema && typeof Schema.object === 'function') {
      return Schema.object({
        properties: {
          name: Schema.string(),
          category: typeof Schema.enumString === 'function'
            ? Schema.enumString({ enum: AI_CATEGORIES })
            : Schema.string(),
          confidence: Schema.number()
        },
        optionalProperties: ['confidence']
      });
    }
    if (ST) {
      return {
        type: ST.OBJECT,
        properties: {
          name: { type: ST.STRING },
          category: { type: ST.STRING, enum: AI_CATEGORIES },
          confidence: { type: ST.NUMBER }
        },
        optionalProperties: ['confidence']
      };
    }
    return undefined;
  }
  if (Schema && typeof Schema.object === 'function') {
    const item = Schema.object({
      properties: {
        name: Schema.string(),
        price: Schema.number({ description: PRICE_DESC, nullable: true }),
        price_visible: Schema.boolean({ description: PRICE_VISIBLE_DESC }),
        category: typeof Schema.enumString === 'function'
          ? Schema.enumString({ enum: AI_CATEGORIES })
          : Schema.string(),
        barcode: Schema.string({ description: BARCODE_DESC }),
        barcode_visible: Schema.boolean({ description: BARCODE_VISIBLE_DESC }),
        confidence: Schema.number()
      },
      optionalProperties: ['price', 'barcode', 'confidence']
    });
    return rootKind === 'object'
      ? Schema.object({ properties: { products: Schema.array({ items: item }) } })
      : Schema.array({ items: item });
  }
  if (ST) { // plain-object schema (older SDK surface)
    const item = {
      type: ST.OBJECT,
      properties: {
        name: { type: ST.STRING },
        price: { type: ST.NUMBER, description: PRICE_DESC, nullable: true },
        price_visible: { type: ST.BOOLEAN, description: PRICE_VISIBLE_DESC },
        category: { type: ST.STRING, enum: AI_CATEGORIES },
        barcode: { type: ST.STRING, description: BARCODE_DESC },
        barcode_visible: { type: ST.BOOLEAN, description: BARCODE_VISIBLE_DESC },
        confidence: { type: ST.NUMBER }
      },
      optionalProperties: ['price', 'barcode', 'confidence']
    };
    return rootKind === 'object'
      ? { type: ST.OBJECT, properties: { products: { type: ST.ARRAY, items: item } } }
      : { type: ST.ARRAY, items: item };
  }
  return undefined; // rely on prompt + tolerant parsing
}

/* ───────────────────────── live Firebase AI Logic ───────────────────────── */

const moduleCache = new Map();   // version -> Promise<{aiMod, acMod}>
const appCheckByApp = new WeakMap(); // app -> AppCheck instance
let modelCache = null;           // {key, promise}

function loadSdk(version) {
  if (!moduleCache.has(version)) {
    moduleCache.set(version, (async () => {
      const [aiMod, acMod] = await Promise.all([
        import(`${GSTATIC}/${version}/firebase-ai.js`),
        import(`${GSTATIC}/${version}/firebase-app-check.js`)
      ]);
      return { aiMod, acMod };
    })());
  }
  return moduleCache.get(version);
}

function initAppCheckOnce(acMod, app, siteKey) {
  if (!siteKey) return null;
  if (appCheckByApp.has(app)) return appCheckByApp.get(app);
  // App Check registration uses reCAPTCHA Enterprise (Fraud Defense);
  // Classic v3 is deprecated in the console.
  const Provider = acMod.ReCaptchaEnterpriseProvider;
  if (typeof Provider !== 'function') {
    throw stageError('appcheck-init', new Error('ReCaptchaEnterpriseProvider is not exported by this firebase-app-check build.'));
  }
  const instance = acMod.initializeAppCheck(app, {
    provider: new Provider(siteKey),
    isTokenAutoRefreshEnabled: true
  });
  appCheckByApp.set(app, instance);
  return instance;
}

/**
 * Exchange a real App Check token BEFORE the first model call, with
 * retry+backoff. This eliminates two live failure modes: (a) the model
 * call racing the reCAPTCHA script load / first token exchange, and
 * (b) token-exchange errors being reported as opaque model failures.
 * Failures throw stage-tagged ('appcheck-token') so the UI تفاصيل line
 * names the exact stage, SDK code and HTTP status.
 */
async function prefetchAppCheckToken(acMod, app, siteKey) {
  const instance = initAppCheckOnce(acMod, app, siteKey);
  if (!instance || typeof acMod.getToken !== 'function') return;
  const delays = [0, 400, 1200];
  let lastErr = null;
  for (const delay of delays) {
    if (delay) await new Promise(r => setTimeout(r, delay));
    try {
      const res = await acMod.getToken(instance, false); // standard token warms the exchange
      if (res?.token) return;
      lastErr = new Error('App Check returned an empty token.');
    } catch (e) { lastErr = e; }
  }
  throw stageError('appcheck-token', lastErr || new Error('App Check token exchange failed.'));
}

function makeModel(aiMod, app, modelName, schema, useLimitedUseTokens) {
  const ai = aiMod.getAI(app, {
    backend: new aiMod.GoogleAIBackend(),
    useLimitedUseAppCheckTokens: !!useLimitedUseTokens
  });
  // Gemini 3.x ignores temperature/topK/topP; send none of them so no
  // model in the chain can reject the config.
  const generationConfig = {};
  if (schema !== undefined) {
    generationConfig.responseMimeType = 'application/json';
    generationConfig.responseSchema = schema;
  }
  return aiMod.getGenerativeModel(ai, { model: modelName, generationConfig });
}

async function buildModel(opts, modelName, rootKind, useLimitedUseTokens) {
  const versions = opts.sdkVersion ? [opts.sdkVersion] : SDK_VERSIONS;
  let lastErr = null;
  for (const version of versions) {
    try {
      const { aiMod, acMod } = await loadSdk(version);
      const schema = (rootKind === 'none' || rootKind === 'identify-none') ? undefined : buildResponseSchema(aiMod, rootKind);
      try {
        await prefetchAppCheckToken(acMod, opts.firebaseApp, opts.appCheckSiteKey);
        return makeModel(aiMod, opts.firebaseApp, modelName, schema, useLimitedUseTokens);
      } catch (directErr) {
        // A token-stage failure is not a module-copy problem — do not mask
        // it behind the secondary-app fallback; surface it as-is.
        if (directErr?.stage === 'appcheck-token') throw directErr;
        // The gstatic bundles import their own same-version firebase-app.js,
        // so their components cannot register on an app created by a
        // different module copy (e.g. the vendored 10.12.2). Fall back to a
        // named secondary app built from the same config/options — AI Logic
        // + App Check work identically on it (same web appId).
        const appMod = await import(`${GSTATIC}/${version}/firebase-app.js`);
        let secondary;
        try { secondary = appMod.getApp('lango-ai'); }
        catch { secondary = appMod.initializeApp(opts.firebaseApp.options, 'lango-ai'); }
        await prefetchAppCheckToken(acMod, secondary, opts.appCheckSiteKey);
        return makeModel(aiMod, secondary, modelName, schema, useLimitedUseTokens);
      }
    } catch (e) {
      lastErr = e;
      moduleCache.delete(version); // allow a later retry to reload
      if (e?.stage === 'appcheck-token') break; // token exchange is version-independent
    }
  }
  throw stageError(lastErr?.stage || 'sdk-load', lastErr || new Error('Firebase AI SDK failed to load.'));
}

function getModel(opts, modelName, rootKind, useLimitedUseTokens) {
  const key = [opts.sdkVersion || SDK_VERSIONS[0], modelName, rootKind, opts.appCheckSiteKey ? 'ac' : 'noac', useLimitedUseTokens ? 'lut' : 'std'].join('|');
  if (!modelCache || modelCache.key !== key) {
    modelCache = { key, promise: buildModel(opts, modelName, rootKind, useLimitedUseTokens) };
    modelCache.promise.catch(() => { if (modelCache?.key === key) modelCache = null; });
  }
  return modelCache.promise;
}

function httpStatus(err) {
  const m = `${err?.message || ''}`.match(/\[(\d{3})\]|status[:\s]+(\d{3})|HTTP\s?(\d{3})/i);
  return m ? Number(m[1] || m[2] || m[3]) : null;
}

export function classifyError(err) {
  const msg = `${err?.code || ''} ${err?.message || err || ''}`.toLowerCase();
  const status = httpStatus(err);
  // App Check first: token failures can carry 401/403/404 noise.
  if (err?.stage === 'appcheck-token' || err?.stage === 'appcheck-init'
    || msg.includes('app-check') || msg.includes('appcheck') || msg.includes('app check') || msg.includes('recaptcha')
    || msg.includes('token exchange') || msg.includes('invalid site key')
    || msg.includes('fetch-status-error') || msg.includes('fetch status') || msg.includes('initial-throttle')) return 'AI_APPCHECK';
  if (msg.includes('user location is not supported') || msg.includes('location is not supported') || msg.includes('not available in your country')) return 'AI_REGION';
  if (msg.includes('service_disabled') || msg.includes('has not been used') || msg.includes('api has not been enabled')
    || msg.includes('api key not valid') || msg.includes('api_key_invalid') || msg.includes('api key not found')
    || msg.includes('not configured') || msg.includes('no api key')) return 'AI_NOT_CONFIGURED';
  if (msg.includes('429') || msg.includes('resource_exhausted') || msg.includes('quota') || msg.includes('rate limit')) return 'AI_QUOTA';
  if (isModelError(err)) return 'AI_MODEL';
  if (status === 403 || msg.includes('permission_denied') || msg.includes('permission denied') || msg.includes('unauthenticated') || status === 401) return 'AI_PERMISSION';
  if (isTimeoutError(err) || msg.includes('failed to fetch') || msg.includes('network')
    || msg.includes('load failed') || msg.includes('err_internet') || msg.includes('offline')) return 'AI_NETWORK';
  if (status === 503 || status === 500 || msg.includes('overloaded') || msg.includes('unavailable')) return 'AI_UNAVAILABLE';
  return 'AI_UNAVAILABLE';
}

function isModelError(err) {
  const msg = `${err?.code || ''} ${err?.message || ''}`.toLowerCase();
  const status = httpStatus(err);
  // Any 404 from a model call means that model id is not served for this
  // project (e.g. "[404] This model models/gemini-2.5-pro is no longer
  // available to new users") — the chain must fall through to the next id.
  if (status === 404) return true;
  const modelCtx = msg.includes('models/') || msg.includes('model');
  return modelCtx && (msg.includes('not found') || msg.includes('not supported') || msg.includes('no longer available')
    || msg.includes('not available') || msg.includes('unavailable') || msg.includes('does not exist'))
    || msg.includes('model not found') || msg.includes('unsupported model') || msg.includes('invalid model')
    || msg.includes('is not supported for generatecontent') || msg.includes('unknown model');
}

function isTransientServerError(err) {
  const status = httpStatus(err);
  const msg = `${err?.message || ''}`.toLowerCase();
  return status === 503 || status === 500 || msg.includes('overloaded') || msg.includes('try again later');
}

function isSchemaError(err) {
  const msg = `${err?.code || ''} ${err?.message || ''}`.toLowerCase();
  return msg.includes('schema') || msg.includes('invalid_argument') || msg.includes('invalid argument');
}

export function parseAiText(text) {
  if (typeof text !== 'string' || !text.trim()) throw aiError('AI_PARSE', 'Empty AI response.');
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let data;
  try { data = JSON.parse(cleaned); }
  catch (e) { throw aiError('AI_PARSE', 'AI response was not valid JSON.', e); }
  const list = Array.isArray(data) ? data : (data?.products || data?.items || data?.rows);
  if (!Array.isArray(list)) throw aiError('AI_PARSE', 'AI JSON did not contain a product array.');
  return normalizeRows(list);
}

export function parseIdentifyText(text) {
  if (typeof text !== 'string' || !text.trim()) throw aiError('AI_PARSE', 'Empty AI response.');
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let data;
  try { data = JSON.parse(cleaned); }
  catch (e) { throw aiError('AI_PARSE', 'AI response was not valid JSON.', e); }
  const obj = Array.isArray(data) ? data[0] : data;
  const name = String(obj?.name || '').trim().slice(0, 120);
  const category = AI_CATEGORIES.includes(obj?.category) ? obj.category : 'general';
  const confidence = Math.max(0, Math.min(1, Number(obj?.confidence) || 0));
  // Chain-compatible shape: a one-row list (empty name = unusable row).
  return name ? [{ name, category, confidence }] : [];
}

async function callModel(opts, modelName, rootKind, inline, useLimitedUseTokens, secondChance = false) {
  const model = await getModel(opts, modelName, rootKind, useLimitedUseTokens);
  const prompt = buildPrompt(opts.lang === 'en' ? 'en' : 'ar', rootKind.startsWith('identify') ? 'identify' : (rootKind === 'object' ? 'object' : 'array'), secondChance);
  let result;
  try {
    result = await withTimeout(model.generateContent([prompt, { inlineData: inline }]), AI_TIMEOUT_MS);
  } catch (e) {
    throw stageError('model-call', e);
  }
  const text = result?.response?.text?.();
  return rootKind.startsWith('identify') ? parseIdentifyText(text) : parseAiText(text);
}

async function extractWithModel(opts, modelName, inline, useLimitedUseTokens) {
  let rows;
  try {
    rows = await callModel(opts, modelName, 'array', inline, useLimitedUseTokens);
  } catch (e) {
    if (e?.code === 'AI_PARSE' || !isSchemaError(e)) throw e;
    try {
      rows = await callModel(opts, modelName, 'object', inline, useLimitedUseTokens);
    } catch (e2) {
      if (e2?.code === 'AI_PARSE' || !isSchemaError(e2)) throw e2;
      // Schema rejected twice: last resort is prompt-only JSON (no schema).
      rows = await callModel(opts, modelName, 'none', inline, useLimitedUseTokens);
    }
  }
  if (!rows.length) {
    // Products may be visible without prices — never accept an empty
    // list on the first pass; ask once more with a look-again prompt.
    try { rows = await callModel(opts, modelName, 'array', inline, useLimitedUseTokens, true); } catch { /* keep empty */ }
  }
  return rows;
}

/* ── Quota pacing + daily counters (round 12) ──
   Free-tier limits reset at midnight Pacific (≈08:00 Algeria). Counts
   live in localStorage per model per Pacific day so exhausted models
   are skipped proactively instead of burning a doomed request. */
export function pacificDayKey(now = new Date()) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  } catch { return now.toISOString().slice(0, 10); }
}
const memQuotaStore = new Map();
function quotaStore() {
  try {
    const ls = globalThis.localStorage;
    if (ls) return { get: k => ls.getItem(k), set: (k, v) => ls.setItem(k, v) };
  } catch { /* private mode / node tests */ }
  return { get: k => memQuotaStore.get(k) ?? null, set: (k, v) => memQuotaStore.set(k, v) };
}
export function quotaCount(model, store = quotaStore()) {
  const n = Number(store.get(`lango_ai_quota_${model}_${pacificDayKey()}`));
  return Number.isFinite(n) && n > 0 ? n : 0;
}
export function bumpQuota(model, store = quotaStore()) {
  const key = `lango_ai_quota_${model}_${pacificDayKey()}`;
  const n = quotaCount(model, store) + 1;
  try { store.set(key, String(n)); } catch { /* best effort */ }
  return n;
}
export function quotaExhausted(model, store = quotaStore()) {
  const limit = MODEL_DAILY_LIMITS[model];
  return limit != null && quotaCount(model, store) >= limit;
}
/** Seconds to wait from a 429 body: "retryDelay": "37s" or "retry in 37.5s". */
export function parseRetryDelay(err) {
  const msg = `${err?.message || err || ''}`;
  const m = msg.match(/"retryDelay"\s*:\s*"([\d.]+)s"/i) || msg.match(/retry in ([\d.]+)\s*s/i) || msg.match(/retryDelay[:\s]+([\d.]+)/i);
  if (!m) return null;
  const s = Math.ceil(Number(m[1]));
  return Number.isFinite(s) && s > 0 ? Math.min(120, Math.max(5, s)) : null;
}
/* Client pacing: ≥3s between extraction starts per device so rapid
   retries don't burst the per-minute limit. */
let lastExtractStart = 0;
export async function paceGate(paceMs = 3000, nowFn = Date.now) {
  const wait = lastExtractStart + paceMs - nowFn();
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  lastExtractStart = nowFn();
}
const rowsUsable = rows => Array.isArray(rows) && rows.some(r => String(r?.name || '').trim());

/**
 * Walk the model chain: attempt(modelName) resolves to rows or throws.
 * Falls through to the next model on ANY model-availability failure
 * (404 / model-unavailable fetch-errors), on transient 500/503s, on
 * timeouts/network failures, and (round 12) on 429 quota — each model
 * has its own free-tier quota. Models at their local daily cap are
 * skipped proactively (outcome 'quota-skip'). A lite/Gemma result with
 * zero usable rows escalates to gemini-3.8-flash (quality) before
 * giving up. App Check failures abort the chain immediately (the
 * caller retries the whole chain with the other token mode).
 *
 * Retries: (a) if the chain exhausts with a timeout/network failure,
 * the FIRST such model is retried once; (b) if EVERY model failed on
 * quota (or was quota-skipped), wait the parsed retryDelay (default
 * 60s) with 1s countdown ticks via opts.onQuotaWait(remainingSec),
 * cancelable via opts.isCancelled(), then retry the chain once.
 * opts: { retry, quotaRetry, quotaWaitMs (test override), onStage,
 *         onQuotaWait, isCancelled, skipExhausted, quotaStore }.
 * When every model fails, the LAST error is reported.
 */
export async function runModelChain(modelChain, attempt, opts = {}) {
  const attempts = [];
  const store = opts.quotaStore || quotaStore();
  const chainPass = async () => {
    let lastErr = null, retryModel = null, quotaSeen = 0, quotaDelay = null, tried = 0;
    for (const modelName of modelChain) {
      if (opts.skipExhausted !== false && quotaExhausted(modelName, store)) {
        attempts.push({ model: modelName, outcome: 'quota-skip' });
        quotaSeen++;
        continue;
      }
      tried++;
      bumpQuota(modelName, store);
      try {
        const rows = await attempt(modelName);
        if (!rowsUsable(rows) && modelName !== ESCALATION_MODEL && modelChain.includes(ESCALATION_MODEL)
          && modelChain.indexOf(ESCALATION_MODEL) > modelChain.indexOf(modelName)) {
          // Quality escalation: lite/Gemma read nothing usable — the
          // 20/day flagship gets its shot before we give up.
          attempts.push({ model: modelName, outcome: 'empty' });
          continue;
        }
        return { rows, model: modelName, attempts };
      } catch (e) {
        if (e?.code === 'AI_PARSE') throw e;
        attempts.push({ model: modelName, outcome: attemptOutcome(e) });
        e.attempts = attempts.slice();
        lastErr = e;
        const cls = classifyError(e);
        if (cls === 'AI_APPCHECK') throw e; // caller retries with other token mode
        if (cls === 'AI_QUOTA') {
          quotaSeen++;
          const d = parseRetryDelay(e);
          if (d != null) quotaDelay = Math.max(quotaDelay || 0, d);
          continue; // next model has its own quota
        }
        if (cls === 'AI_NETWORK' && retryModel === null) retryModel = modelName;
        if (cls === 'AI_MODEL' || httpStatus(e) === 404 || isTransientServerError(e) || cls === 'AI_NETWORK') continue; // next model
        throw aiError(cls, e?.message || 'Firebase AI Logic request failed.', e);
      }
    }
    return { lastErr, retryModel, quotaSeen, quotaDelay, tried };
  };
  let pass = await chainPass();
  if (pass.rows) return pass;
  // All-quota: countdown, then one full-chain retry.
  const allQuota = pass.quotaSeen > 0 && pass.quotaSeen >= modelChain.length;
  if (allQuota && opts.quotaRetry !== false) {
    const waitSec = opts.quotaWaitMs != null ? Math.max(0, Math.round(opts.quotaWaitMs / 1000)) : (pass.quotaDelay || 60);
    try { opts.onStage?.('quota-wait'); } catch { /* UI must never break extraction */ }
    for (let s = waitSec; s > 0; s--) {
      if (opts.isCancelled?.()) break;
      try { opts.onQuotaWait?.(s); } catch { /* ignore */ }
      await new Promise(r => setTimeout(r, 1000));
    }
    if (!opts.isCancelled?.()) {
      try { opts.onStage?.('retrying'); } catch { /* ignore */ }
      pass = await chainPass();
      if (pass.rows) return { ...pass, retried: true };
    }
  }
  if (pass.retryModel !== null && opts.retry !== false) {
    try { opts.onStage?.('retrying'); } catch { /* progress UI must never break extraction */ }
    try {
      const rows = await attempt(pass.retryModel);
      return { rows, model: pass.retryModel, attempts, retried: true };
    } catch (e) {
      if (e?.code === 'AI_PARSE') throw e;
      attempts.push({ model: `${pass.retryModel} (retry)`, outcome: attemptOutcome(e) });
      e.attempts = attempts.slice();
      pass.lastErr = e;
      if (classifyError(e) === 'AI_APPCHECK') throw e;
    }
  }
  const lastErr = pass.lastErr;
  if (!lastErr) {
    // Every model was quota-skipped without a single request.
    const e = aiError('AI_QUOTA', 'All AI models reached their local daily free-tier cap.');
    e.attempts = attempts.slice();
    throw e;
  }
  throw aiError(classifyError(lastErr), lastErr?.message || 'Firebase AI Logic request failed.', lastErr);
}

function fireStage(opts, stage) {
  try { opts.onStage?.(stage); } catch { /* progress UI must never break extraction */ }
}

async function extractLive(file, opts) {
  if (!opts.firebaseApp) {
    throw aiError('AI_NOT_CONFIGURED', 'No Firebase app was provided for the live AI path.');
  }
  if (!opts.inlineData) fireStage(opts, 'preparing');
  const inline = opts.inlineData || await fileToInlineData(file);
  await paceGate(opts.paceMs ?? 3000);
  fireStage(opts, 'reading');
  const primary = opts.model || DEFAULT_AI_MODEL;
  const modelChain = [primary, ...AI_MODEL_CHAIN].filter((m, i, a) => a.indexOf(m) === i);
  // Standard App Check tokens first (matches Basic enforcement and the
  // prefetched exchange); if the token path itself is rejected, retry the
  // whole chain once with limited-use tokens.
  const tokenModes = opts.appCheckSiteKey ? [false, true] : [false];
  let lastErr = null;
  const allAttempts = [];
  for (const useLimitedUseTokens of tokenModes) {
    try {
      const { rows, model } = await runModelChain(modelChain, async modelName => {
        try {
          return await extractWithModel(opts, modelName, inline, useLimitedUseTokens);
        } catch (e) {
          console.error('[LanGo AI] model', modelName, useLimitedUseTokens ? '(limited-use tokens)' : '(standard tokens)', 'failed:', errorDetail(e));
          throw e;
        }
      }, { onStage: opts.onStage, onQuotaWait: opts.onQuotaWait, isCancelled: opts.isCancelled });
      return { rows, source: 'ai', model };
    } catch (e) {
      lastErr = e;
      // Keep every model's outcome across token modes for the تفاصيل line.
      for (const a of (e.attempts || [])) {
        allAttempts.push({ model: useLimitedUseTokens ? `${a.model} (lut)` : a.model, outcome: a.outcome });
      }
      e.attempts = allAttempts.slice();
      e.detail = errorDetail(e);
      if (classifyError(e) !== 'AI_APPCHECK') throw e; // chain already reported its last model
      // App Check-class failure: fall through to the other token mode.
    }
  }
  throw aiError('AI_APPCHECK', lastErr?.message || 'App Check token exchange failed.', lastErr);
}

/* ───────────────────────── public API ───────────────────────── */

/**
 * Extract product rows from a shelf photo.
 * Demo mode returns a deterministic mock; live mode calls Gemini through
 * Firebase AI Logic with App Check. See file header for opts/rows/errors.
 */
export async function extractFromImage(file, opts = {}) {
  const o = {
    demo: !!opts.demo,
    firebaseApp: opts.firebaseApp || null,
    appCheckSiteKey: opts.appCheckSiteKey || '',
    lang: opts.lang === 'en' ? 'en' : 'ar',
    model: opts.model || undefined,
    sdkVersion: opts.sdkVersion || undefined,
    inlineData: opts.inlineData || undefined,
    onStage: typeof opts.onStage === 'function' ? opts.onStage : undefined,
    onQuotaWait: typeof opts.onQuotaWait === 'function' ? opts.onQuotaWait : undefined,
    isCancelled: typeof opts.isCancelled === 'function' ? opts.isCancelled : undefined,
    paceMs: opts.paceMs
  };
  msgLang = o.lang;
  if (o.demo) {
    fireStage(o, 'preparing');
    const pending = extractMock(file);
    fireStage(o, 'reading');
    return pending;
  }
  return extractLive(file, o);
}

async function identifyWithModel(opts, modelName, inline, useLimitedUseTokens) {
  try {
    return await callModel(opts, modelName, 'identify', inline, useLimitedUseTokens);
  } catch (e) {
    if (e?.code === 'AI_PARSE' || !isSchemaError(e)) throw e;
    return callModel(opts, modelName, 'identify-none', inline, useLimitedUseTokens);
  }
}

/**
 * Identify ONE product from a photo for image search (round 20).
 * Returns { name, category, confidence, source, model } — name is ''
 * when nothing is identifiable. Never returns prices or barcodes:
 * the identify schema has no such fields, so there is nothing to
 * invent. Demo mode returns a deterministic mock product.
 */
export async function identifyFromImage(file, opts = {}) {
  const o = {
    demo: !!opts.demo,
    firebaseApp: opts.firebaseApp || null,
    appCheckSiteKey: opts.appCheckSiteKey || '',
    lang: opts.lang === 'en' ? 'en' : 'ar',
    model: opts.model || undefined,
    sdkVersion: opts.sdkVersion || undefined,
    inlineData: opts.inlineData || undefined,
    onStage: typeof opts.onStage === 'function' ? opts.onStage : undefined,
    onQuotaWait: typeof opts.onQuotaWait === 'function' ? opts.onQuotaWait : undefined,
    isCancelled: typeof opts.isCancelled === 'function' ? opts.isCancelled : undefined,
    paceMs: opts.paceMs
  };
  msgLang = o.lang;
  if (o.demo) {
    await new Promise(r => setTimeout(r, 700));
    const name = String(file?.name || '').toLowerCase();
    if (name.includes('empty')) return { name: '', category: 'general', confidence: 0, source: 'mock' };
    return { name: 'حليب كانديا 1ل', category: 'food', confidence: 0.95, source: 'mock' };
  }
  if (!o.firebaseApp) throw aiError('AI_NOT_CONFIGURED', 'No Firebase app was provided for the live AI path.');
  const inline = o.inlineData || await fileToInlineData(file);
  await paceGate(o.paceMs ?? 3000);
  const primary = o.model || DEFAULT_AI_MODEL;
  const modelChain = [primary, ...AI_MODEL_CHAIN].filter((m, i, a) => a.indexOf(m) === i);
  const tokenModes = o.appCheckSiteKey ? [false, true] : [false];
  let lastErr = null;
  for (const useLimitedUseTokens of tokenModes) {
    try {
      const { rows, model } = await runModelChain(modelChain, async modelName => {
        try { return await identifyWithModel(o, modelName, inline, useLimitedUseTokens); }
        catch (e) {
          console.error('[LanGo AI] identify model', modelName, 'failed:', errorDetail(e));
          throw e;
        }
      }, { onStage: o.onStage, onQuotaWait: o.onQuotaWait, isCancelled: o.isCancelled });
      const top = rows[0] || { name: '', category: 'general', confidence: 0 };
      return { ...top, source: 'ai', model };
    } catch (e) {
      lastErr = e;
      if (classifyError(e) !== 'AI_APPCHECK') throw e;
    }
  }
  throw aiError('AI_APPCHECK', lastErr?.message || 'App Check token exchange failed.', lastErr);
}

/**
 * Build a plain record for the `ai_corrections` node describing how the
 * seller edited one AI-extracted row. `changed` lists the field names whose
 * normalized values differ between the original and corrected rows.
 */
export function buildCorrectionRecord(originalRow, correctedRow, storeId) {
  const norm = r => ({
    name: String(r?.name ?? '').trim().replace(/\s+/g, ' '),
    price: parsePrice(r?.price),
    category: parseCategory(r?.category),
    barcode: parseBarcode(r?.barcode)
  });
  const original = norm(originalRow);
  const corrected = norm(correctedRow);
  const changed = ['name', 'price', 'category', 'barcode'].filter(f => original[f] !== corrected[f]);
  return { storeId: storeId ?? null, ts: Date.now(), original, corrected, changed };
}
