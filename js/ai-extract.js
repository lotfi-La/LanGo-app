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
//   sdkVersion?: string          // optional gstatic SDK version override
// }
//
// rows = [{ name, price: number|null, category, barcode: string|null,
//           confidence: number|null }]
//
// Live-path failures throw an Error with `.code` one of
// 'AI_NOT_CONFIGURED' | 'AI_UNAVAILABLE' | 'AI_PARSE' and a short Arabic
// `.userMessage` safe to show to the seller.

export const AI_CATEGORIES = ['food', 'clothing', 'beauty', 'pharmacy', 'electronics', 'appliances', 'furniture', 'home', 'cars', 'building', 'sports', 'kids', 'books', 'pets', 'services', 'general', 'other'];
export const DEFAULT_AI_MODEL = 'gemini-2.5-flash';

// firebase-ai.js does not exist in SDK 10.12.2 (only the old
// firebase-vertexai-preview.js). These gstatic versions ship firebase-ai.js
// with getAI()/GoogleAIBackend and were verified to resolve (HTTP 200).
const SDK_VERSIONS = ['12.2.1', '11.10.0'];
const GSTATIC = 'https://www.gstatic.com/firebasejs';
const MAX_ROWS = 50;
const AI_TIMEOUT_MS = 45000;

const USER_MESSAGES = {
  AI_NOT_CONFIGURED: 'الذكاء الاصطناعي غير مفعّل بعد. فعّله من إعدادات Firebase ثم حاول مجددًا.',
  AI_UNAVAILABLE: 'الذكاء الاصطناعي غير متاح حاليًا. حاول مرة أخرى بعد قليل.',
  AI_PARSE: 'تعذّرت قراءة المنتجات من الصورة. جرّب صورة أوضح بإضاءة أفضل.'
};

function aiError(code, detail, cause) {
  const e = new Error(detail || code);
  e.code = code;
  e.userMessage = USER_MESSAGES[code] || USER_MESSAGES.AI_UNAVAILABLE;
  if (cause !== undefined) e.cause = cause;
  return e;
}

/* ───────────────────────── demo mock ───────────────────────── */

// Fixed sample shelf (mirrors the demo seed store s1) so the whole
// review-and-save flow is testable offline with ?demo=1.
const MOCK_ROWS = [
  { name: 'حليب كانديا 1ل', price: 130, category: 'food', barcode: '6194002800011', confidence: 0.96 },
  { name: 'زيت عافية 5ل', price: 950, category: 'food', barcode: null, confidence: 0.92 },
  { name: 'سكر أبيض 1كغ', price: 95, category: 'food', barcode: null, confidence: 0.89 },
  { name: 'قهوة فاكتو 250غ', price: 250, category: 'food', barcode: null, confidence: 0.94 },
  { name: 'منظف أرضية 1ل', price: 320, category: 'general', barcode: null, confidence: 0.85 }
];

async function extractMock(file) {
  await new Promise(r => setTimeout(r, 900)); // simulate analysis time
  const name = String(file?.name || '').toLowerCase();
  if (name.includes('empty')) return { rows: [], source: 'mock' };
  return { rows: MOCK_ROWS.map(r => ({ ...r })), source: 'mock' };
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
  return {
    name,
    price: parsePrice(raw.price),
    category: parseCategory(raw.category),
    barcode: parseBarcode(raw.barcode),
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
 * Resize the image to max 1280px (longest side) and encode as JPEG 0.85,
 * returning Gemini inline-data parts: { data: base64, mimeType }.
 * Outside a browser (no canvas) falls back to the raw file bytes.
 */
export async function fileToInlineData(file) {
  if (!file || (typeof file.arrayBuffer !== 'function' && typeof Blob === 'undefined')) {
    throw aiError('AI_PARSE', 'No readable image file was provided.');
  }
  const canCanvas = typeof document !== 'undefined' && typeof document.createElement === 'function';
  if (canCanvas && typeof file.arrayBuffer === 'function') {
    try {
      const bitmap = typeof createImageBitmap === 'function'
        ? await createImageBitmap(file)
        : await loadImageElement(file);
      const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
      const w = Math.max(1, Math.round(bitmap.width * scale));
      const h = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      canvas.getContext('2d').drawImage(bitmap, 0, 0, w, h);
      if (typeof bitmap.close === 'function') bitmap.close();
      const url = canvas.toDataURL('image/jpeg', 0.85);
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

/* ───────────────────────── prompt + schema ───────────────────────── */

function buildPrompt(lang, rootKind) {
  const tail = rootKind === 'object'
    ? 'Return ONLY a JSON object of the form {"products": [ ... ]}. No markdown, no explanation.'
    : 'Return ONLY a JSON array of product objects. No markdown, no explanation.';
  if (lang === 'en') {
    return [
      'You are reading a photo of a shop shelf / price tags in Algeria.',
      'Extract every distinct product visible. For each product return:',
      '- name: the product name exactly as printed (Arabic or French), including brand and size/weight when visible;',
      '- price: the shelf price in Algerian dinars (DZD) as a plain number, or null if unreadable;',
      '- category: one of food, clothing, beauty, pharmacy, electronics, home, general;',
      '- barcode: the barcode digits only if every digit is clearly readable, otherwise null;',
      '- confidence: your confidence in this row, 0 to 1.',
      'One row per distinct product. Ignore people, shelving and background. Do not invent products or prices.',
      tail
    ].join('\n');
  }
  return [
    'أنت تقرأ صورة لرفّ محل تجاري / بطاقات أسعار في الجزائر.',
    'استخرج كل منتج مميّز ظاهر في الصورة. لكل منتج أعد:',
    '- name: اسم المنتج كما هو مطبوع تمامًا (بالعربية أو الفرنسية)، مع العلامة والحجم/الوزن إن ظهرا؛',
    '- price: سعر الرف بالدينار الجزائري (DZD) كرقم فقط، أو null إن تعذّرت قراءته؛',
    '- category: واحدة من food (مواد غذائية)، clothing (ملابس)، beauty (تجميل)، pharmacy (صيدلية)، electronics (إلكترونيات)، home (منزل)، general (عام)؛',
    '- barcode: أرقام الباركود فقط إن كانت كل الأرقام واضحة تمامًا، وإلا null؛',
    '- confidence: درجة ثقتك في هذا الصف، من 0 إلى 1.',
    'صف واحد لكل منتج مميّز. تجاهل الأشخاص والرفوف والخلفية. لا تخترع منتجات أو أسعارًا.',
    tail
  ].join('\n');
}

function buildResponseSchema(aiMod, rootKind) {
  const Schema = aiMod?.Schema;
  const ST = aiMod?.SchemaType;
  if (Schema && typeof Schema.object === 'function') {
    const item = Schema.object({
      properties: {
        name: Schema.string(),
        price: Schema.number(),
        category: typeof Schema.enumString === 'function'
          ? Schema.enumString({ enum: AI_CATEGORIES })
          : Schema.string(),
        barcode: Schema.string(),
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
        price: { type: ST.NUMBER },
        category: { type: ST.STRING, enum: AI_CATEGORIES },
        barcode: { type: ST.STRING },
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
const appCheckDone = new WeakSet();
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
  if (!siteKey || appCheckDone.has(app)) return;
  // App Check registration uses reCAPTCHA Enterprise (Fraud Defense);
  // Classic v3 is deprecated in the console.
  const Provider = acMod.ReCaptchaEnterpriseProvider;
  if (typeof Provider !== 'function') {
    throw new Error('ReCaptchaEnterpriseProvider is not exported by this firebase-app-check build.');
  }
  acMod.initializeAppCheck(app, {
    provider: new Provider(siteKey),
    isTokenAutoRefreshEnabled: true
  });
  appCheckDone.add(app);
}

function makeModel(aiMod, app, modelName, schema) {
  const ai = aiMod.getAI(app, {
    backend: new aiMod.GoogleAIBackend(),
    useLimitedUseAppCheckTokens: true
  });
  return aiMod.getGenerativeModel(ai, {
    model: modelName,
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: schema,
      temperature: 0.1
    }
  });
}

async function buildModel(opts, modelName, rootKind) {
  const versions = opts.sdkVersion ? [opts.sdkVersion] : SDK_VERSIONS;
  let lastErr = null;
  for (const version of versions) {
    try {
      const { aiMod, acMod } = await loadSdk(version);
      const schema = buildResponseSchema(aiMod, rootKind);
      try {
        initAppCheckOnce(acMod, opts.firebaseApp, opts.appCheckSiteKey);
        return makeModel(aiMod, opts.firebaseApp, modelName, schema);
      } catch (directErr) {
        // The gstatic bundles import their own same-version firebase-app.js,
        // so their components cannot register on an app created by a
        // different module copy (e.g. the vendored 10.12.2). Fall back to a
        // named secondary app built from the same config/options — AI Logic
        // + App Check work identically on it (same web appId).
        const appMod = await import(`${GSTATIC}/${version}/firebase-app.js`);
        let secondary;
        try { secondary = appMod.getApp('lango-ai'); }
        catch { secondary = appMod.initializeApp(opts.firebaseApp.options, 'lango-ai'); }
        initAppCheckOnce(acMod, secondary, opts.appCheckSiteKey);
        return makeModel(aiMod, secondary, modelName, schema);
      }
    } catch (e) {
      lastErr = e;
      moduleCache.delete(version); // allow a later retry to reload
    }
  }
  throw lastErr || new Error('Firebase AI SDK failed to load.');
}

function getModel(opts, modelName, rootKind) {
  const key = [opts.sdkVersion || SDK_VERSIONS[0], modelName, rootKind, opts.appCheckSiteKey ? 'ac' : 'noac'].join('|');
  if (!modelCache || modelCache.key !== key) {
    modelCache = { key, promise: buildModel(opts, modelName, rootKind) };
    modelCache.promise.catch(() => { if (modelCache?.key === key) modelCache = null; });
  }
  return modelCache.promise;
}

function classifyError(err) {
  const msg = `${err?.code || ''} ${err?.message || err || ''}`.toLowerCase();
  if (msg.includes('app-check') || msg.includes('appcheck') || msg.includes('app check')) return 'AI_NOT_CONFIGURED';
  if (msg.includes('service_disabled') || msg.includes('has not been used') || msg.includes('api has not been enabled')
    || msg.includes('permission_denied') || msg.includes('permission denied') || msg.includes('not configured')) return 'AI_NOT_CONFIGURED';
  if (msg.includes('429') || msg.includes('resource_exhausted') || msg.includes('quota') || msg.includes('rate limit')) return 'AI_UNAVAILABLE';
  return 'AI_UNAVAILABLE';
}

function isModelError(err) {
  const msg = `${err?.code || ''} ${err?.message || ''}`.toLowerCase();
  return msg.includes('404') || msg.includes('not found') || msg.includes('not supported')
    || msg.includes('unsupported model') || msg.includes('invalid model');
}

function isSchemaError(err) {
  const msg = `${err?.code || ''} ${err?.message || ''}`.toLowerCase();
  return msg.includes('schema') || msg.includes('invalid_argument') || msg.includes('invalid argument');
}

function parseAiText(text) {
  if (typeof text !== 'string' || !text.trim()) throw aiError('AI_PARSE', 'Empty AI response.');
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let data;
  try { data = JSON.parse(cleaned); }
  catch (e) { throw aiError('AI_PARSE', 'AI response was not valid JSON.', e); }
  const list = Array.isArray(data) ? data : (data?.products || data?.items || data?.rows);
  if (!Array.isArray(list)) throw aiError('AI_PARSE', 'AI JSON did not contain a product array.');
  return sanitizeRows(list);
}

async function callModel(opts, modelName, rootKind, inline) {
  const model = await getModel(opts, modelName, rootKind);
  const prompt = buildPrompt(opts.lang === 'en' ? 'en' : 'ar', rootKind);
  const result = await Promise.race([
    model.generateContent([prompt, { inlineData: inline }]),
    new Promise((_, reject) => setTimeout(() => reject(new Error('AI request timed out.')), AI_TIMEOUT_MS))
  ]);
  const text = result?.response?.text?.();
  return parseAiText(text);
}

async function extractLive(file, opts) {
  if (!opts.firebaseApp) {
    throw aiError('AI_NOT_CONFIGURED', 'No Firebase app was provided for the live AI path.');
  }
  const inline = await fileToInlineData(file);
  const primary = opts.model || DEFAULT_AI_MODEL;
  const modelChain = [primary, 'gemini-2.5-flash-lite', 'gemini-2.0-flash']
    .filter((m, i, a) => a.indexOf(m) === i);
  let lastErr = null;
  for (const modelName of modelChain) {
    try {
      let rows;
      try {
        rows = await callModel(opts, modelName, 'array', inline);
      } catch (e) {
        if (e?.code === 'AI_PARSE' || !isSchemaError(e)) throw e;
        rows = await callModel(opts, modelName, 'object', inline); // array-root schema rejected: retry object-root
      }
      return { rows, source: 'ai', model: modelName };
    } catch (e) {
      if (e?.code === 'AI_PARSE') throw e;
      lastErr = e;
      if (!isModelError(e)) break; // only model-availability errors fall through to the next model
    }
  }
  throw aiError(classifyError(lastErr), lastErr?.message || 'Firebase AI Logic request failed.', lastErr);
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
    sdkVersion: opts.sdkVersion || undefined
  };
  if (o.demo) return extractMock(file);
  return extractLive(file, o);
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
