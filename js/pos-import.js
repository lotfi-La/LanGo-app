// LanGo v2 — POS (laser-scanner cash-register) product import: parsing + planning.
// Pure functions only: no DOM, no app imports. The seller UI (parent) wires these
// into Data.saveProduct(storeId, data, existingId, prevPrice).
//
// Pipeline:
//   const { headers, rows } = await parsePosFile(file);
//   const mapping = detectMapping(headers);            // show mapping UI if confidence 'low'
//   const preview = buildPreview(rows, mapping, existingByBarcode);
//   const plan = planImport(preview, 'update');        // or 'skip'
//   for (const item of plan.creates) await Data.saveProduct(storeId, toProductData(item));
//   for (const item of plan.updates) await Data.saveProduct(storeId, {...existing, ...toProductData(item)}, item.existingId, prevEffectivePrice);
//
// .xlsx support needs the vendored parser (vendor/read-excel-file.min.js, exposes
// globalThis.readXlsxFile) loaded before parsePosFile is called, or injected via
// setXlsxParser(fn). Without it, .xlsx files throw an Error with .code 'XLSX_UNSUPPORTED'.

export const CATEGORIES = ['food', 'clothing', 'beauty', 'pharmacy', 'electronics', 'appliances', 'furniture', 'home', 'cars', 'building', 'sports', 'kids', 'books', 'pets', 'services', 'general', 'other'];

// ---------------------------------------------------------------- text utils

const ARABIC_DIGITS = { '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9', '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9' };
const toWesternDigits = s => String(s ?? '').replace(/[٠-٩۰-۹]/g, d => ARABIC_DIGITS[d] || d);

// Normalize a header / keyword for matching: lowercase, strip Latin accents and
// Arabic diacritics, unify Arabic letter variants (ة/ه, ى/ي, أإآ/ا, ؤ/و, ئ/ي),
// separators become spaces.
export function normalizeHeader(h) {
  let s = toWesternDigits(String(h ?? ''));
  s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, ''); // Latin diacritics
  s = s.replace(/[\u064b-\u065f\u0670\u0640]/g, ''); // Arabic harakat + tatweel
  s = s.replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/[أإآ]/g, 'ا').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي');
  s = s.toLowerCase().replace(/[-_/\\.,;:()[\]{}'"«»|]+/g, ' ');
  return s.replace(/\s+/g, ' ').trim();
}

const tokensOf = norm => (norm ? norm.split(' ') : []);
// true when patternTokens appear as a contiguous run inside headerTokens
function tokenRun(headerTokens, patternTokens) {
  if (!patternTokens.length || patternTokens.length > headerTokens.length) return false;
  outer: for (let i = 0; i + patternTokens.length <= headerTokens.length; i++) {
    for (let j = 0; j < patternTokens.length; j++) if (headerTokens[i + j] !== patternTokens[j]) continue outer;
    return true;
  }
  return false;
}

// ---------------------------------------------------------------- CSV parsing

function countOutsideQuotes(line, delim) {
  let n = 0, inQ = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') { if (inQ && line[i + 1] === '"') i++; else inQ = !inQ; }
    else if (c === delim && !inQ) n++;
  }
  return n;
}

// Pick ',', ';' or '\t' from the first non-empty line (French Excel exports use ';').
export function detectDelimiter(text) {
  const lines = String(text ?? '').replace(/^\uFEFF/, '').split(/\r\n|\r|\n/).filter(l => l.trim() !== '');
  if (!lines.length) return ',';
  const candidates = [';', '\t', ','];
  let best = ',', bestScore = -1;
  for (const d of candidates) {
    const first = countOutsideQuotes(lines[0], d);
    const total = lines.slice(0, 5).reduce((a, l) => a + countOutsideQuotes(l, d), 0);
    const score = first * 1000 + total; // header line dominates; total breaks ties; candidate order breaks final ties
    if (score > bestScore) { bestScore = score; best = d; }
  }
  return bestScore > 0 ? best : ',';
}

// Full CSV state machine: quoted fields, "" escapes, quoted newlines, CRLF/CR/LF, BOM.
export function parseCsvText(text) {
  const src = String(text ?? '').replace(/^\uFEFF/, '');
  const delimiter = detectDelimiter(src);
  const rows = [];
  let row = [], field = '', inQuotes = false, fieldQuoted = false;
  const pushField = () => { row.push(field.trim()); field = ''; fieldQuoted = false; };
  const pushRow = () => { pushField(); rows.push(row); row = []; };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else if (c === '"' && field.trim() === '' && !fieldQuoted) {
      inQuotes = true; fieldQuoted = true; field = '';
    } else if (c === delimiter) pushField();
    else if (c === '\r') { if (src[i + 1] === '\n') i++; pushRow(); }
    else if (c === '\n') pushRow();
    else field += c;
  }
  if (field !== '' || row.length) pushRow();
  const clean = rows.filter(r => r.some(c => c !== ''));
  if (!clean.length) return { headers: [], rows: [], delimiter };
  const headers = clean[0];
  const body = clean.slice(1).map(r => {
    const out = r.slice();
    while (out.length < headers.length) out.push('');
    return out;
  });
  return { headers, rows: body, delimiter };
}

function decodeTextBuffer(buf) {
  const bytes = new Uint8Array(buf);
  if (bytes[0] === 0xFF && bytes[1] === 0xFE) return new TextDecoder('utf-16le').decode(buf); // Excel "Unicode text"
  if (bytes[0] === 0xFE && bytes[1] === 0xFF) return new TextDecoder('utf-16be').decode(buf);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); }
  catch { return new TextDecoder('windows-1252').decode(buf); } // legacy French POS exports
}

// ---------------------------------------------------------------- file parsing

let injectedXlsxParser = null;
export function setXlsxParser(fn) { injectedXlsxParser = typeof fn === 'function' ? fn : null; }

function cellToString(v) {
  if (v == null) return '';
  if (v instanceof Date) return isNaN(v) ? '' : v.toISOString().slice(0, 10);
  if (typeof v === 'number') return Number.isInteger(v) ? v.toFixed(0) : String(v); // keep EAN-13 digits intact
  return String(v).trim();
}

function xlsxRowsToTable(rawRows) {
  const table = (rawRows || []).map(r => (Array.isArray(r) ? r.map(cellToString) : [cellToString(r)]));
  const clean = table.filter(r => r.some(c => c !== ''));
  if (!clean.length) return { headers: [], rows: [] };
  const headers = clean[0];
  const rows = clean.slice(1).map(r => {
    const out = r.slice();
    while (out.length < headers.length) out.push('');
    return out;
  });
  return { headers, rows };
}

const codedError = (code, message) => { const e = new Error(message); e.code = code; return e; };

// file: a browser File/Blob (or duck-typed {name, arrayBuffer()|text()}).
// Returns {headers: string[], rows: string[][]}. Throws coded errors:
// 'XLSX_UNSUPPORTED' (no parser / legacy .xls), 'XLSX_PARSE_FAILED', 'EMPTY_FILE'.
export async function parsePosFile(file) {
  if (!file) throw codedError('EMPTY_FILE', 'No file provided');
  const name = String(file.name || '').toLowerCase();
  let buf = null;
  const getBuffer = async () => {
    if (buf) return buf;
    if (typeof file.arrayBuffer === 'function') buf = await file.arrayBuffer();
    else if (typeof file.text === 'function') buf = new TextEncoder().encode(await file.text()).buffer;
    else throw codedError('EMPTY_FILE', 'File cannot be read');
    return buf;
  };
  let kind = null;
  if (/\.(xlsx|xlsm)$/.test(name)) kind = 'xlsx';
  else if (/\.xls$/.test(name)) throw codedError('XLSX_UNSUPPORTED', 'Legacy .xls files are not supported — re-save as .xlsx or .csv');
  else if (/\.(csv|txt|tsv)$/.test(name)) kind = 'csv';
  else { // sniff ZIP magic (xlsx is a zip) when the extension is unknown
    const b = new Uint8Array(await getBuffer());
    kind = (b[0] === 0x50 && b[1] === 0x4B) ? 'xlsx' : 'csv';
  }
  if (kind === 'xlsx') {
    const parser = injectedXlsxParser || (typeof globalThis !== 'undefined' ? globalThis.readXlsxFile : null);
    if (typeof parser !== 'function') throw codedError('XLSX_UNSUPPORTED', 'XLSX parser not loaded (vendor/read-excel-file.min.js)');
    let raw;
    try {
      const input = (typeof Blob !== 'undefined' && file instanceof Blob) ? file : await getBuffer();
      raw = await parser(input);
    } catch (err) {
      throw codedError('XLSX_PARSE_FAILED', 'Could not read this .xlsx file: ' + (err && err.message ? err.message : err));
    }
    const table = xlsxRowsToTable(raw);
    if (!table.headers.length) throw codedError('EMPTY_FILE', 'The spreadsheet is empty');
    return table;
  }
  const text = decodeTextBuffer(await getBuffer());
  const { headers, rows } = parseCsvText(text);
  if (!headers.length) throw codedError('EMPTY_FILE', 'The file is empty');
  return { headers, rows };
}

// ---------------------------------------------------------------- header mapping

const FIELD_PATTERNS = {
  barcode: ['barcode', 'code barres', 'code barre', 'codebarres', 'code ean', 'ean13', 'ean', 'upc', 'gtin', 'code article', 'reference', 'ref', 'code', 'الباركود', 'باركود', 'كود الباركود', 'رمز الباركود', 'الكود', 'كود', 'رمز'],
  name: ['name', 'nom', 'designation', 'libelle', 'article', 'produit', 'product', 'nom article', 'nom du produit', 'الاسم', 'اسم', 'المنتج', 'اسم المنتج', 'التسمية', 'البيان', 'اسم السلعة', 'السلعة'],
  price: ['price', 'prix', 'prix de vente', 'prix vente', 'prix unitaire', 'prix ht', 'prix ttc', 'pv', 'pu', 'montant', 'السعر', 'سعر', 'الثمن', 'سعر البيع', 'سعر الوحدة', 'ثمن البيع'],
  offerPrice: ['promo', 'prix promo', 'prix promotionnel', 'promotion', 'prix solde', 'solde', 'offer', 'offer price', 'prix offre', 'سعر العرض', 'سعر التخفيض', 'التخفيض', 'العرض', 'سعر الخصم', 'الخصم'],
  category: ['category', 'categorie', 'famille', 'rayon', 'groupe', 'class', 'classe', 'الفئة', 'الصنف', 'التصنيف', 'القسم', 'المجموعة', 'العائلة'],
  quantity: ['qty', 'quantity', 'quantite', 'qte', 'stock', 'quantite en stock', 'الكمية', 'المخزون', 'الكمية المتوفرة', 'العدد', 'كمية'],
};
const FIELD_PRIORITY = ['offerPrice', 'barcode', 'name', 'price', 'quantity', 'category'];

function patternScore(normHeader, headerTokens, pattern) {
  const p = normalizeHeader(pattern);
  if (!p) return 0;
  if (normHeader === p) return 100;
  const pTokens = tokensOf(p);
  if (tokenRun(headerTokens, pTokens)) return 80;
  const compactH = normHeader.replace(/ /g, ''), compactP = p.replace(/ /g, '');
  if (compactH === compactP) return 90;
  if (compactP.length >= 4 && compactH.includes(compactP)) return 60;
  if (p.length >= 4 && normHeader.includes(p)) return 40;
  return 0;
}

// headers → {barcode, name, price, offerPrice, category, quantity, confidence, scores}
// Indices are null when unmatched. confidence is 'high' iff name and price matched.
export function detectMapping(headers) {
  const norms = (headers || []).map(h => normalizeHeader(h));
  const tokenLists = norms.map(tokensOf);
  const candidates = [];
  for (const field of Object.keys(FIELD_PATTERNS)) {
    norms.forEach((nh, idx) => {
      let best = 0;
      for (const pat of FIELD_PATTERNS[field]) best = Math.max(best, patternScore(nh, tokenLists[idx], pat));
      if (best > 0) candidates.push({ field, idx, score: best });
    });
  }
  candidates.sort((a, b) => b.score - a.score || FIELD_PRIORITY.indexOf(a.field) - FIELD_PRIORITY.indexOf(b.field) || a.idx - b.idx);
  const mapping = { barcode: null, name: null, price: null, offerPrice: null, category: null, quantity: null };
  const scores = { barcode: null, name: null, price: null, offerPrice: null, category: null, quantity: null };
  const usedHeaders = new Set();
  for (const c of candidates) {
    if (mapping[c.field] !== null || usedHeaders.has(c.idx)) continue;
    mapping[c.field] = c.idx; scores[c.field] = c.score; usedHeaders.add(c.idx);
  }
  const confidence = (mapping.name !== null && mapping.price !== null) ? 'high' : 'low';
  return { ...mapping, confidence, scores };
}

// ---------------------------------------------------------------- value parsing

// Parse a POS price/quantity number: French formats ('1 200,50', '1.200', '1200.50'),
// Arabic-Indic digits, currency suffixes (DA, DZD, دج). Returns null when unparseable.
export function parsePrice(raw) {
  if (raw == null) return null;
  if (typeof raw === 'number') return isFinite(raw) ? Math.round(raw * 100) / 100 : null;
  let s = toWesternDigits(String(raw)).replace(/٫/g, '.').replace(/٬/g, '');
  s = s.replace(/(دج|دينار|dzd|da|€|\$)/gi, '').replace(/[\s\u00a0\u202f\u2009]/g, '').trim();
  if (s === '') return null;
  const hasDot = s.includes('.'), hasComma = s.includes(',');
  if (hasDot && hasComma) {
    const dec = s.lastIndexOf('.') > s.lastIndexOf(',') ? '.' : ',';
    s = s.split(dec === '.' ? ',' : '.').join('').replace(dec, '.');
  } else if (hasComma) {
    if (/^-?\d{1,3}(,\d{3})+$/.test(s)) s = s.replace(/,/g, '');
    else if ((s.match(/,/g) || []).length === 1) s = s.replace(',', '.');
    else return null;
  } else if (hasDot) {
    if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
    else if ((s.match(/\./g) || []).length > 1) return null;
  }
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  const n = parseFloat(s);
  return isFinite(n) ? Math.round(n * 100) / 100 : null;
}

export function normalizeBarcode(raw) {
  return toWesternDigits(String(raw ?? '')).replace(/[\s\-]/g, '').trim();
}

const CATEGORY_KEYWORDS = {
  cars: ['voiture', 'auto', 'automobile', 'pneu', 'moto', 'vehicule', 'سيارة', 'سيارات', 'عجلة', 'إطار', 'قطع غيار', 'دراجة نارية'],
  appliances: ['electromenager', 'refrigerateur', 'frigo', 'machine a laver', 'climatiseur', 'four', 'congelateur', 'appliance', 'ثلاجة', 'غسالة', 'مكيف', 'فرن', 'كهرومنزلي', 'مجمد'],
  furniture: ['meuble', 'furniture', 'canape', 'armoire', 'bureau', 'أثاث', 'أريكة', 'خزانة', 'مكتب', 'سرير'],
  building: ['construction', 'ciment', 'peinture', 'plomberie', 'brique', 'building', 'إسمنت', 'دهان', 'سباكة', 'طوب', 'بناء'],
  sports: ['sport', 'velo', 'fitness', 'رياضة', 'دراجة', 'لياقة'],
  kids: ['jouet', 'bebe', 'toy', 'baby', 'لعبة', 'ألعاب', 'أطفال', 'رضيع'],
  books: ['livre', 'papeterie', 'book', 'كتاب', 'كتب', 'قرطاسية'],
  pets: ['animal', 'pet', 'حيوان', 'حيوانات'],
  services: ['service', 'reparation', 'خدمة', 'خدمات', 'إصلاح'],
  pharmacy: ['pharmacie', 'medicament', 'vitamine', 'sante', 'medical', 'pharmacy', 'صيدلية', 'دواء', 'أدوية', 'فيتامين', 'صحة', 'طبي', 'معقم'],
  electronics: ['electronique', 'informatique', 'telephone', 'phone', 'ordinateur', 'televiseur', 'cable', 'chargeur', 'ecouteur', 'electronics', 'إلكترونيات', 'هاتف', 'حاسوب', 'تلفاز', 'شاحن', 'سماعات'],
  clothing: ['vetement', 'textile', 'chaussure', 'robe', 'pantalon', 'chemise', 'tshirt', 'jean', 'clothing', 'ملابس', 'حذاء', 'أحذية', 'قميص', 'سروال', 'فستان', 'جينز', 'ألبسة'],
  beauty: ['beaute', 'cosmetique', 'parfum', 'maquillage', 'shampooing', 'shampoing', 'savon', 'creme', 'hygiene', 'beauty', 'تجميل', 'عطر', 'عطور', 'مكياج', 'شامبو', 'صابون', 'كريم', 'نظافة', 'عناية'],
  home: ['maison', 'menage', 'detergent', 'nettoyage', 'cuisine', 'vaisselle', 'home', 'منزل', 'تنظيف', 'منظف', 'مطبخ', 'أواني', 'منزلي'],
  food: ['alimentaire', 'epicerie', 'boisson', 'lait', 'pain', 'huile', 'sucre', 'cafe', 'the', 'riz', 'pates', 'fromage', 'yaourt', 'chocolat', 'biscuit', 'jus', 'farine', 'semoule', 'conserve', 'snack', 'food', 'حليب', 'خبز', 'زيت', 'سكر', 'قهوة', 'شاي', 'أرز', 'جبن', 'زبادي', 'شوكولاتة', 'بسكويت', 'عصير', 'أغذية', 'مواد غذائية', 'غذائي', 'مشروبات', 'حلويات', 'سميد', 'دقيق'],
};
const CATEGORY_ORDER = ['cars', 'appliances', 'furniture', 'building', 'pharmacy', 'electronics', 'clothing', 'beauty', 'sports', 'kids', 'books', 'pets', 'services', 'home', 'food'];

function matchCategoryIn(text) {
  const norm = normalizeHeader(text);
  if (!norm) return null;
  if (CATEGORIES.includes(norm)) return norm;
  const toks = tokensOf(norm);
  for (const cat of CATEGORY_ORDER) {
    for (const kw of CATEGORY_KEYWORDS[cat]) {
      const p = normalizeHeader(kw);
      if (tokenRun(toks, tokensOf(p))) return cat;
      if (p.length >= 4 && norm.includes(p)) return cat;
    }
  }
  return null;
}

// Category cell text → LanGo whitelist. Falls back to product-name keywords, then 'general'.
export function mapCategory(categoryText, nameText) {
  return matchCategoryIn(categoryText) || matchCategoryIn(nameText) || 'general';
}

// ---------------------------------------------------------------- preview & plan

function existingLookup(existingByBarcode) {
  const map = new Map();
  if (!existingByBarcode) return map;
  const entries = existingByBarcode instanceof Map ? existingByBarcode.entries() : Object.entries(existingByBarcode);
  for (const [code, id] of entries) {
    const key = normalizeBarcode(code);
    if (!key) continue;
    map.set(key, typeof id === 'string' ? id : (id && typeof id === 'object' && id.id ? String(id.id) : null));
  }
  return map;
}

const cellAt = (row, idx) => (idx == null || idx < 0 || idx >= row.length ? '' : String(row[idx] ?? ''));

// rows + mapping + existingByBarcode (Map|object of barcode → productId) →
// {items: [{rowIndex, barcode, name, price, offerPrice, category, quantity, inStock,
//            status, issues, existingId, isDuplicate}],
//  stats: {total, ok, warn, error, duplicates}}
// rowIndex is 0-based into rows (CSV line number = rowIndex + 2). Fully-empty rows are skipped.
export function buildPreview(rows, mapping, existingByBarcode) {
  const m = mapping || {};
  const existing = existingLookup(existingByBarcode);
  const seenBarcodes = new Set();
  const items = [];
  (rows || []).forEach((row, rowIndex) => {
    const cells = Array.isArray(row) ? row : [row];
    if (!cells.some(c => String(c ?? '').trim() !== '')) return;
    const issues = [];
    let hasError = false;
    const err = msg => { issues.push(msg); hasError = true; };
    const warn = msg => issues.push(msg);

    const name = cellAt(cells, m.name).trim();
    if (!name) err('missing name');

    const priceRaw = cellAt(cells, m.price);
    let price = parsePrice(priceRaw);
    // Price-optional policy (round 19): a missing/invalid price warns
    // and imports as unpriced — it never blocks the row.
    if (price === null) warn(priceRaw.trim() === '' ? 'missing price' : 'invalid price');
    else if (price < 0) { warn('invalid price'); price = null; }
    else if (price === 0) { warn('price zero'); price = null; }

    let offerPrice = null;
    const offerRaw = cellAt(cells, m.offerPrice);
    if (offerRaw.trim() !== '') {
      offerPrice = parsePrice(offerRaw);
      if (offerPrice === null || offerPrice <= 0) { warn('invalid offer price'); offerPrice = null; }
      else if (price !== null && price > 0 && offerPrice >= price) { warn('offer price not lower than price'); offerPrice = null; }
    }

    const barcode = normalizeBarcode(cellAt(cells, m.barcode));
    if (!barcode) warn('missing barcode');
    else if (!/^\d+$/.test(barcode)) warn('invalid barcode');
    else if (barcode.length < 8 || barcode.length > 14) warn('barcode length');

    let isDuplicate = false;
    if (barcode) {
      if (seenBarcodes.has(barcode)) { isDuplicate = true; warn('duplicate barcode in file'); }
      else seenBarcodes.add(barcode);
    }

    const category = mapCategory(cellAt(cells, m.category), name);

    let quantity = null;
    const qtyRaw = cellAt(cells, m.quantity);
    if (qtyRaw.trim() !== '') {
      const q = parsePrice(qtyRaw);
      if (q === null) warn('invalid quantity');
      else { quantity = Math.round(q); if (quantity < 0) warn('negative quantity'); }
    }
    const inStock = quantity === null ? true : quantity > 0;

    const existingId = barcode && existing.has(barcode) ? existing.get(barcode) : null;
    const status = hasError ? 'error' : (issues.length ? 'warn' : 'ok');
    items.push({ rowIndex, barcode, name, price, offerPrice, category, quantity, inStock, status, issues, existingId, isDuplicate });
  });
  const stats = {
    total: items.length,
    ok: items.filter(i => i.status === 'ok').length,
    warn: items.filter(i => i.status === 'warn').length,
    error: items.filter(i => i.status === 'error').length,
    duplicates: items.filter(i => i.isDuplicate).length,
  };
  return { items, stats };
}

// preview + mode ('update' | 'skip' for barcodes already in the store) →
// {creates, updates, skipped}. Error items and in-file duplicates are always skipped;
// skipped entries are copies carrying a skipReason. Warn items are imported.
export function planImport(preview, mode = 'update') {
  const creates = [], updates = [], skipped = [];
  for (const item of (preview && preview.items) || []) {
    if (item.status === 'error') skipped.push({ ...item, skipReason: 'error' });
    else if (item.isDuplicate) skipped.push({ ...item, skipReason: 'duplicate in file' });
    else if (item.existingId) {
      if (mode === 'skip') skipped.push({ ...item, skipReason: 'already exists' });
      else updates.push(item);
    } else creates.push(item);
  }
  return { creates, updates, skipped };
}

// Preview item → LanGo product fields owned by the import (merge over the existing
// product on updates so image_url/description survive). price 0 → hide_price (app convention).
export function toProductData(item) {
  // Unpriced rows import with price: null (round 19 price-optional).
  const price = (item.price != null && item.price > 0) ? item.price : null;
  return {
    name: item.name,
    price,
    offer_price: (price != null && item.offerPrice && item.offerPrice > 0 && item.offerPrice < price) ? item.offerPrice : null,
    category: CATEGORIES.includes(item.category) ? item.category : 'general',
    in_stock: item.inStock !== false,
    hide_price: false,
    barcode: item.barcode || null,
  };
}
