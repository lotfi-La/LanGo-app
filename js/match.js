// LanGo v2 — token-based fuzzy product-name matching (round 21).
//
// Why: AI extraction / image search produce LONG names («شوكولاتة
// بالحليب والبندق 100غ علبة فاخرة») while store product names are
// short («شوكولاتة بندق»). Substring search then finds nothing.
// This module is the ONE matcher used by every product-name search:
// comparison, manual search, drawer search, scan fallback, image
// search, basket matching, «also available», heatmap term search.
//
// Method: normalize (Arabic-aware, same rules as normSearch plus
// punctuation + Arabic-Indic digits) → split size/weight/count and
// packaging tokens into attributes → drop stopwords → weighted core
// tokens (first token = brand-like, weight 2) → score by weighted
// token overlap with prefix (≥3 chars) and edit-distance-1 partial
// matches. Exact and substring matches keep their old top tiers;
// barcode matching never goes through here (exact, unchanged).
// Sizes never exclude: equal size is a small bonus, different size
// a small penalty, and the candidate's size is shown in results.
//
// Pure module (no DOM, no imports) so Node tests import it directly.

import { SYNONYM_GROUPS, RELATED } from './synonyms.js';

export const normName = s => String(s ?? '')
  .toLowerCase()
  .replace(/œ/g, 'oe').replace(/æ/g, 'ae')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
  .replace(/[إأآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي')
  .replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d))
  .replace(/[^\p{L}\p{N}]+/gu, ' ')
  .replace(/\s+/g, ' ').trim();

/* Light Arabic stemming: definite/preposition prefixes glued to a
   word («بالحليب», «والبندق», «الشوكولاتة») must meet their bare
   store-name form («حليب», «بندق»). Only when ≥3 chars remain. */
function stemToken(t) {
  for (const p of ['بال', 'وال', 'لل', 'ال']) {
    if (t.startsWith(p) && t.length - p.length >= 3) return t.slice(p.length);
  }
  return t;
}

const STOP = new Set([
  // Arabic generic/descriptive words (normalized + stemmed forms)
  'منتج', 'منتجات', 'جديد', 'جديده', 'اصلي', 'اصليه', 'فاخر', 'فاخره',
  'ممتاز', 'ممتازه', 'حجم', 'كبير', 'كبيره', 'صغير', 'صغيره', 'عائلي',
  'اقتصادي', 'افضل', 'جوده', 'عاليه', 'خاص', 'خاصه', 'عرض', 'تخفيض',
  'طبيعي', 'طازج', 'لذيذ', 'رائع', 'نوع', 'انواع', 'تشكيله', 'متنوع',
  'مع', 'في', 'من', 'الى', 'علي', 'عند', 'او', 'و', 'ذو', 'ذات',
  'مطحون', 'مطحونه', // preparation adjectives rarely in store names
  // French
  'le', 'la', 'les', 'de', 'du', 'des', 'au', 'aux', 'et', 'en', 'un', 'une',
  'premium', 'nouveau', 'nouvelle', 'original', 'originale', 'qualite',
  'super', 'extra', 'format', 'familial', 'economique', 'meilleur', 'moulu',
  // English
  'the', 'and', 'with', 'new', 'quality', 'fresh', 'best', 'large',
  'small', 'family', 'economy', 'ground'
]);

/* Packaging words are attributes, not identity: «علبة» in an extracted
   name must not block a match, but it is recorded like a size. */
const PACK = new Set([
  'علبه', 'علب', 'عبوه', 'كيس', 'قاروره', 'زجاجه', 'برطمان', 'حبه', 'حبات',
  'قطعه', 'قطع', 'بار', 'لوح', 'pack', 'paquet', 'boite', 'bouteille',
  'sachet', 'bar', 'box', 'bottle', 'bag'
]);

const UNIT = {
  // weight → grams
  'غ': ['g', 1], 'g': ['g', 1], 'غرام': ['g', 1], 'gramme': ['g', 1], 'grammes': ['g', 1], 'gram': ['g', 1], 'grams': ['g', 1],
  'كغ': ['g', 1000], 'kg': ['g', 1000], 'كيلو': ['g', 1000], 'كيلوغرام': ['g', 1000],
  // volume → ml
  'مل': ['ml', 1], 'ml': ['ml', 1], 'cl': ['ml', 10],
  'ل': ['ml', 1000], 'l': ['ml', 1000], 'لتر': ['ml', 1000], 'litre': ['ml', 1000], 'litres': ['ml', 1000], 'liter': ['ml', 1000]
};
const NUM_RE = /^(\d+(?:[.,]\d+)?)(.*)$/;

/* Parse a product name into core tokens (weighted), canonical sizes
   ('g100', 'ml1000', 'x12') and packaging attributes. */
export function parseName(name) {
  const norm = normName(name);
  const raw = norm.split(' ').filter(Boolean);
  const core = [], sizes = new Set(), packs = new Set();
  let sizeText = '';
  const pushCore = tok => {
    const t = stemToken(tok);
    if (!t || STOP.has(t) || STOP.has(tok)) return;
    if (PACK.has(t) || PACK.has(tok)) { packs.add(t); return; }
    core.push({ t, w: core.length === 0 ? 2 : 1 });
  };
  for (let i = 0; i < raw.length; i++) {
    const tok = raw[i];
    // count forms: x12, 12x, 6x100غ handled below as number+unit
    let m = tok.match(/^x(\d+)$/) || tok.match(/^(\d+)x$/);
    if (m) { sizes.add('x' + m[1]); if (!sizeText) sizeText = tok; continue; }
    m = tok.match(NUM_RE);
    if (m) {
      const num = parseFloat(m[1].replace(',', '.'));
      const rest = m[2] || '';
      if (rest && UNIT[rest]) {
        const [kind, mult] = UNIT[rest];
        sizes.add(kind + Math.round(num * mult));
        if (!sizeText) sizeText = tok;
        continue;
      }
      if (!rest) {
        // separate unit token: «100 غ», «1 لتر», «12 قطعة»
        const next = raw[i + 1] ? stemToken(raw[i + 1]) : '';
        if (next && UNIT[next]) {
          const [kind, mult] = UNIT[next];
          sizes.add(kind + Math.round(num * mult));
          if (!sizeText) sizeText = `${tok} ${raw[i + 1]}`;
          i++; continue;
        }
        if (next && PACK.has(next)) { sizes.add('x' + Math.round(num)); packs.add(next); if (!sizeText) sizeText = `${tok} ${raw[i + 1]}`; i++; continue; }
        // bare number (model/variant): attribute, never core
        sizes.add('n' + Math.round(num));
        continue;
      }
      // number glued to a word («100غشوكولاتة» is not a thing; «b12»):
      // keep the word part as core when it is long enough.
      if (rest.length >= 3) { pushCore(rest); continue; }
      sizes.add('n' + Math.round(num));
      continue;
    }
    pushCore(tok);
  }
  return { norm, core, sizes, packs, sizeText };
}

function editDist1(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else { i++; j++; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

/* ── Synonym index (round 21) ──
   token → group ids, built from single-token dictionary terms
   (multi-word terms match compositionally token by token:
   «huile d'olive» meets «زيت زيتون» via huile↔زيت + olive↔زيتون).
   Same group = same product term in another language (sim 0.92);
   RELATED groups match at reduced weight (لبن vs حليب). */
const TOKEN_GROUPS = new Map(); // token -> Set<gid>
const GROUP_TERMS = [];         // gid -> [normalized terms]
SYNONYM_GROUPS.forEach((terms, gid) => {
  const normed = [];
  for (const raw of terms) {
    const n = normName(raw);
    if (!n) continue;
    normed.push(n);
    const toks = n.split(' ').filter(Boolean);
    if (toks.length !== 1) continue;
    const t = stemToken(toks[0]);
    if (!TOKEN_GROUPS.has(t)) TOKEN_GROUPS.set(t, new Set());
    TOKEN_GROUPS.get(t).add(gid);
    if (t !== toks[0]) {
      if (!TOKEN_GROUPS.has(toks[0])) TOKEN_GROUPS.set(toks[0], new Set());
      TOKEN_GROUPS.get(toks[0]).add(gid);
    }
  }
  GROUP_TERMS[gid] = normed;
});
const groupsOf = t => TOKEN_GROUPS.get(t) || TOKEN_GROUPS.get(stemToken(t)) || null;
const RELATED_PAIRS = new Map(); // "gidA|gidB" -> weight
for (const [a, b, w] of RELATED) {
  const ga = groupsOf(normName(a).split(' ')[0]), gb = groupsOf(normName(b).split(' ')[0]);
  if (!ga || !gb) continue;
  for (const x of ga) for (const y of gb) if (x !== y) RELATED_PAIRS.set(x < y ? `${x}|${y}` : `${y}|${x}`, w);
}
function synonymSim(a, b) {
  const ga = groupsOf(a), gb = groupsOf(b);
  if (!ga || !gb) return null;
  for (const g of ga) if (gb.has(g)) return 0.92;
  let best = 0;
  for (const x of ga) for (const y of gb) {
    const w = RELATED_PAIRS.get(x < y ? `${x}|${y}` : `${y}|${x}`);
    if (w) best = Math.max(best, 0.92 * w);
  }
  return best || -1; // both known, unrelated groups
}
export const groupTermsOf = t => {
  const g = groupsOf(normName(t).split(' ')[0] || '');
  if (!g) return [];
  const out = [];
  for (const gid of g) for (const term of GROUP_TERMS[gid] || []) if (!out.includes(term)) out.push(term);
  return out;
};
export const SYNONYM_COUNT = SYNONYM_GROUPS.length;
export const allSynonymTerms = () => {
  const out = [];
  for (const terms of GROUP_TERMS) for (const t of terms || []) if (!out.includes(t)) out.push(t);
  return out;
};

/* Similarity between two core tokens: exact 1; same synonym group
   (cross-language) 0.92; related group 0.92×weight; prefix/suffix
   containment (min 3 chars) 0.75; one typo (edit distance 1,
   min 4 chars) 0.65. Two tokens the dictionary knows as DIFFERENT
   products («زيت» vs «زيتون») are capped at 0.3 so prefix
   containment can never merge them. */
export function tokenSim(a, b) {
  if (a === b) return 1;
  const syn = synonymSim(a, b);
  if (syn != null && syn > 0) return syn;
  const mn = Math.min(a.length, b.length);
  let sim = 0;
  if (mn >= 3 && (a.startsWith(b) || b.startsWith(a) || a.endsWith(b) || b.endsWith(a))) sim = 0.75;
  else if (mn >= 4 && editDist1(a, b)) sim = 0.65;
  if (syn === -1) sim = Math.min(sim, 0.3);
  return sim;
}

const ACCEPT_SCORE = 0.45;

/* Match a query name against a candidate name.
   Returns { ok, score, tier, matched, qCov, cCov, sizeEq, sizeText }.
   tier 0 = exact normalized equality, 1 = substring containment,
   2 = token overlap. Exact/barcode paths never reach tier 2. */
export function matchName(query, candidate) {
  const q = parseName(query), c = parseName(candidate);
  const sizeEq = q.sizes.size && c.sizes.size
    ? [...q.sizes].some(s => c.sizes.has(s)) : null;
  const base = { matched: 0, qCov: 0, cCov: 0, sizeEq, sizeText: c.sizeText };
  if (!q.norm || !c.norm) return { ok: false, score: 0, tier: 3, ...base };
  if (q.norm === c.norm) return { ok: true, score: 1, tier: 0, matched: q.core.length, qCov: 1, cCov: 1, sizeEq, sizeText: c.sizeText };
  // Tier 1: whole-token containment (never raw substring — «زيت»
  // must not tier-match «زيتون» through a shared character run).
  const qToks = new Set(q.norm.split(' ')), cToks = new Set(c.norm.split(' '));
  if ([...qToks].every(t => cToks.has(t)) || (cToks.size && [...cToks].every(t => qToks.has(t))))
    return { ok: true, score: 0.95, tier: 1, matched: q.core.length, qCov: 1, cCov: 1, sizeEq, sizeText: c.sizeText };
  if (!q.core.length || !c.core.length) return { ok: false, score: 0, tier: 3, ...base };

  let qWeighted = 0, qTotal = 0, matched = 0;
  for (const qt of q.core) {
    qTotal += qt.w;
    let best = 0;
    for (const ct of c.core) best = Math.max(best, tokenSim(qt.t, ct.t));
    qWeighted += qt.w * best;
    if (best >= 0.5) matched++;
  }
  let cSum = 0;
  for (const ct of c.core) {
    let best = 0;
    for (const qt of q.core) best = Math.max(best, tokenSim(qt.t, ct.t));
    cSum += best;
  }
  const qCov = qTotal ? qWeighted / qTotal : 0;
  const cCov = c.core.length ? cSum / c.core.length : 0;
  let score = 0.62 * qCov + 0.38 * cCov;
  if (sizeEq === true) score += 0.06;
  else if (sizeEq === false) score -= 0.04;
  score = Math.max(0, Math.min(1, score));
  // Category guard: when both lead tokens are dictionary-known
  // product terms that do not match each other («حليب كانديا» vs
  // «جبن كانديا» — shared brand, different product), a brand-only
  // overlap must not accept.
  const qFirst = q.core[0]?.t, cFirst = c.core[0]?.t;
  let categoryClash = false;
  if (qFirst && cFirst && synonymSim(qFirst, cFirst) != null && tokenSim(qFirst, cFirst) < 0.5) {
    const qFirstMatched = c.core.some(ct => tokenSim(qFirst, ct.t) >= 0.55);
    const cFirstMatched = q.core.some(qt => tokenSim(cFirst, qt.t) >= 0.55);
    categoryClash = !qFirstMatched && !cFirstMatched;
  }
  const ok = !categoryClash && matched >= 1
    && (score >= ACCEPT_SCORE || (score >= 0.38 && qCov >= 0.5))
    && !(matched === 1 && qCov < 0.4 && cCov < 0.6);
  return { ok, score, tier: 2, matched, qCov, cCov, sizeEq, sizeText: c.sizeText };
}

/* Same-product confidence (basket lines, «also available», market
   report): stricter than search acceptance so different brands of
   one category do not merge into one basket line. */
export const sameProduct = (a, b) => {
  const m = matchName(a, b);
  return m.ok && (m.tier <= 1 || m.score >= 0.75);
};

/* Server-index prefixes for a query (RTDB prefix ranges only):
   the full normalized query, each core token (raw + stemmed),
   every synonym-group term of each core token (cross-language
   widening: «حليب» also queries lait/milk prefixes), and 4-char
   prefixes of longer tokens for typo tolerance. The index stores
   one suffix entry per name token, so any of these prefixes can
   reach the product; results are then ranked by matchName. */
export function searchPrefixes(query) {
  const norm = normName(query);
  if (!norm) return [];
  const out = [];
  const add = p => { if (p && p.length >= 2 && !out.includes(p)) out.push(p); };
  add(norm);
  const raw = norm.split(' ').filter(Boolean);
  const { core } = parseName(query);
  for (const { t } of core) {
    add(t);
    if (t.length >= 5) add(t.slice(0, 4));
  }
  for (const tok of raw) { add(tok); add(stemToken(tok)); }
  // Synonym expansion (all languages) — after the query's own
  // tokens so its language wins the bounded prefix budget.
  for (const { t } of core) {
    for (const term of groupTermsOf(t)) {
      for (const tok of term.split(' ')) add(tok);
    }
  }
  return out.slice(0, 14);
}

/* Rank candidate entries ({name} or {name_lc}) for a query:
   accepted matches only, exact tier first, then score. */
export function rankMatches(query, entries, getName = e => e?.name || e?.name_lc || '') {
  return entries
    .map(e => ({ e, m: matchName(query, getName(e)) }))
    .filter(x => x.m.ok)
    .sort((a, b) => a.m.tier - b.m.tier || b.m.score - a.m.score);
}

/* ── Autocomplete suggestions (round 21) ──
   Pure generator: given the typed query and pools of product and
   store names (loaded/nearby data), produce ≤8 suggestions from
   product names, dictionary terms (all languages) and store
   names. Matching uses the same normalization + synonym groups:
   typing «حلي» suggests حليب products; typing "lai" suggests lait
   and حليب products. Each suggestion carries the highlight range
   [start, len] inside its normalized label. */
export function suggestTerms(query, pools = {}, max = 8) {
  const norm = normName(query);
  const toks = norm.split(' ').filter(Boolean);
  const last = toks[toks.length - 1] || '';
  const latinOnly = !/[\u0600-\u06FF]/.test(last);
  if (!last || (latinOnly ? last.length < 2 : last.length < 1)) return [];
  const lastStem = stemToken(last);
  // Groups reachable from the typed prefix: any dictionary term
  // starting with it contributes its whole group (cross-language).
  const reachGroups = new Set();
  const termHits = [];
  for (const [tok, gids] of TOKEN_GROUPS) {
    if (tok.startsWith(lastStem) || tok.startsWith(last)) {
      for (const g of gids) reachGroups.add(g);
      termHits.push(tok);
    }
  }
  const tokenScore = tok => {
    if (tok.startsWith(lastStem) || tok.startsWith(last)) return 3;
    const g = groupsOf(tok);
    if (g && [...g].some(x => reachGroups.has(x))) return 2;
    if (tokenSim(lastStem, tok) >= 0.65) return 1;
    return 0;
  };
  const labelScore = label => {
    const ln = normName(label);
    if (!ln) return null;
    let best = 0, hl = null;
    for (const tok of ln.split(' ').filter(Boolean)) {
      const s = tokenScore(stemToken(tok));
      if (s > best) {
        best = s;
        const ix = ln.indexOf(tok);
        hl = s === 3 ? [ix, Math.min(last.length, tok.length)] : [ix, tok.length];
      }
    }
    if (toks.length > 1 && matchName(query, label).ok) best = Math.max(best, 2);
    return best ? { score: best, hl } : null;
  };
  const out = [], seen = new Set();
  const push = (label, kind, score, hl, value) => {
    const key = normName(label) + '|' + kind;
    if (!label || seen.has(key)) return;
    seen.add(key);
    out.push({ label, kind, score, hl, value: value ?? label });
  };
  for (const name of pools.products || []) {
    const r = labelScore(name);
    if (r) push(name, 'product', r.score + 0.3, r.hl);
  }
  // Dictionary term completions: replace the last typed token.
  const head = toks.slice(0, -1).join(' ');
  const termSet = new Set(termHits);
  for (const g of reachGroups) for (const term of GROUP_TERMS[g] || []) {
    const tt = term.split(' ')[0];
    if (tt) termSet.add(tt);
  }
  for (const term of termSet) {
    const completed = head ? `${head} ${term}` : term;
    const direct = term.startsWith(lastStem) || term.startsWith(last);
    push(completed, 'term', direct ? 2.6 : 1.8, [completed.length - term.length, Math.min(last.length, term.length)], completed);
  }
  for (const name of pools.stores || []) {
    const r = labelScore(name);
    if (r) push(name, 'store', r.score, r.hl);
  }
  return out.sort((a, b) => b.score - a.score).slice(0, max);
}
