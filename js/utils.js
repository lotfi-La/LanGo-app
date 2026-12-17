// LanGo v2 — utilities
import { icon } from './icons.js';
import { toastIn } from './motion.js';
export const $ = id => document.getElementById(id);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Bidi-safe wrappers for HTML templates: bdi() isolates mixed text (names, prices),
// num() forces LTR order for pure-numeric runs (times, phones, ratings, percents).
export const bdi = s => `<bdi>${esc(s)}</bdi>`;
export const num = s => `<span class="num" dir="ltr">${esc(s)}</span>`;
export const safeImg = u => {
  if (!u || typeof u !== 'string') return '';
  return /^(https?:\/\/|data:image\/)/i.test(u.trim()) ? u.trim() : '';
};
export const debounce = (fn, ms = 250) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

export function calcDist(lat1, lon1, lat2, lon2) {
  const R = 6371, d2r = Math.PI / 180;
  const dLat = (lat2 - lat1) * d2r, dLon = (lon2 - lon1) * d2r;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * d2r) * Math.cos(lat2 * d2r) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
export const fmtDist = (km, lang = 'ar') => km == null || !isFinite(km) ? '' : lang !== 'ar'
  ? (km < 1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(1)} km`)
  : (km < 1 ? `${Math.round(km * 1000)} م` : `${km.toFixed(1)} كم`);
export const walkEta = (km, lang = 'ar') => km == null ? '' : lang !== 'ar'
  ? (km < 0.15 ? '1 min walk' : `${Math.max(1, Math.round(km / 5 * 60))} min walk`)
  : (km < 0.15 ? 'دقيقة مشيًا' : `${Math.max(1, Math.round(km / 5 * 60))} د مشيًا`);
export const driveEta = (km, lang = 'ar') => km == null ? '' : lang !== 'ar'
  ? `${Math.max(1, Math.round(km / 35 * 60))} min drive`
  : `${Math.max(1, Math.round(km / 35 * 60))} د بالسيارة`;

export function timeSince(ts, lang = 'ar') {
  if (!ts) return '';
  const m = Math.floor((Date.now() - ts) / 60000);
  if (m < 1) return lang === 'ar' ? 'الآن' : 'just now';
  if (m < 60) return lang === 'ar' ? (m === 1 ? 'قبل دقيقة' : m === 2 ? 'قبل دقيقتين' : `قبل ${m} د`) : `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return lang === 'ar' ? (h === 1 ? 'قبل ساعة' : h === 2 ? 'قبل ساعتين' : `قبل ${h} س`) : `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 30) return lang === 'ar' ? (d === 1 ? 'قبل يوم واحد' : d === 2 ? 'قبل يومين' : `قبل ${d} يوم`) : `${d}d ago`;
  return new Date(ts).toLocaleDateString(lang === 'ar' ? 'ar-DZ' : 'en-GB');
}
export const exactDate = ts => ts ? new Date(ts).toLocaleString('ar-DZ', { dateStyle: 'medium', timeStyle: 'short' }) : '';

// Correct Arabic pluralization for store counts (audit fix: "1 محلات متاحة" → "محل واحد متاح")
// Round 17: counts are viewport-scoped — stores load per map region, so the
// copy says «في هذه المنطقة» / "in this area", never a global total.
export function storesAvailText(n, lang = 'ar') {
  if (lang !== 'ar') return n === 0 ? 'No stores in this area' : `${n} store${n === 1 ? '' : 's'} in this area`;
  if (n === 0) return 'لا محلات في هذه المنطقة';
  if (n === 1) return 'محل واحد في هذه المنطقة';
  if (n === 2) return 'محلان في هذه المنطقة';
  if (n <= 10) return `${n} محلات في هذه المنطقة`;
  return `${n} محلًا في هذه المنطقة`;
}

/* ── search normalization (shared: product_index writer + query side) ──
   Lowercase, strip Latin accents + Arabic diacritics/tatweel, unify
   ة/ه، ى/ي، hamza forms — index keys and queries must normalize
   identically or prefix search misses. */
export const normSearch = s => String(s ?? '')
  .toLowerCase()
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
  .replace(/[إأآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي')
  .replace(/\s+/g, ' ').trim();

/* ── geohash (round 17 viewport loading) ──
   Stores carry a full-precision geohash; viewport loads query RTDB by
   geohash prefix cells covering the padded bounds, so the client never
   downloads the whole stores tree. */
const GH32 = '0123456789bcdefghjkmnpqrstuvwxyz';
export function geohashEncode(lat, lng, precision = 9) {
  let la = [-90, 90], lo = [-180, 180], hash = '', bit = 0, ch = 0, even = true;
  while (hash.length < precision) {
    if (even) { const mid = (lo[0] + lo[1]) / 2; if (lng >= mid) { ch |= 1 << (4 - bit); lo[0] = mid; } else lo[1] = mid; }
    else { const mid = (la[0] + la[1]) / 2; if (lat >= mid) { ch |= 1 << (4 - bit); la[0] = mid; } else la[1] = mid; }
    even = !even;
    if (bit < 4) bit++; else { hash += GH32[ch]; bit = 0; ch = 0; }
  }
  return hash;
}
export function geohashCellBounds(cell) {
  let la = [-90, 90], lo = [-180, 180], even = true;
  for (const c of cell) {
    const cd = GH32.indexOf(c);
    for (let mask = 16; mask > 0; mask >>= 1) {
      if (even) { const mid = (lo[0] + lo[1]) / 2; if (cd & mask) lo[0] = mid; else lo[1] = mid; }
      else { const mid = (la[0] + la[1]) / 2; if (cd & mask) la[0] = mid; else la[1] = mid; }
      even = !even;
    }
  }
  return { south: la[0], north: la[1], west: lo[0], east: lo[1] };
}
/* Geohash prefixes covering {south,north,west,east} at a precision chosen
   by zoom (cell ≈ viewport/4). Capped at 64 cells: precision drops until
   the cover fits, so a world view queries a handful of big cells. */
export function cellsForBounds(b, zoom = 12) {
  let precision = zoom >= 15 ? 6 : zoom >= 11 ? 5 : zoom >= 8 ? 4 : zoom >= 5 ? 3 : 2;
  const cover = p => {
    const cells = new Set();
    // step by cell size derived from a sample cell at this precision
    const sample = geohashCellBounds(geohashEncode(b.south, b.west, p));
    const dLat = Math.max(1e-9, sample.north - sample.south), dLng = Math.max(1e-9, sample.east - sample.west);
    const latSteps = Math.min(40, Math.ceil((b.north - b.south) / dLat) + 1);
    const lngSteps = Math.min(40, Math.ceil((b.east - b.west) / dLng) + 1);
    for (let i = 0; i <= latSteps; i++) {
      const lat = Math.min(89.999, b.south + i * dLat);
      for (let j = 0; j <= lngSteps; j++) {
        let lng = b.west + j * dLng;
        if (lng > 180) lng -= 360;
        cells.add(geohashEncode(lat, lng, p));
        if (cells.size > 64) return cells;
      }
    }
    return cells;
  };
  let cells = cover(precision);
  while (cells.size > 64 && precision > 1) { precision--; cells = cover(precision); }
  return [...cells];
}
export const boundsContain = (b, lat, lng) => !!b && lat >= b.south && lat <= b.north &&
  (b.west <= b.east ? (lng >= b.west && lng <= b.east) : (lng >= b.west || lng <= b.east));
export function padBounds(b, ratio = 0.3) {
  const dLat = (b.north - b.south) * ratio, dLng = (b.east - b.west) * ratio;
  return {
    south: Math.max(-85, b.south - dLat), north: Math.min(85, b.north + dLat),
    west: b.west - dLng, east: b.east + dLng
  };
}
export function postsText(n, lang = 'ar') {
  if (lang !== 'ar') return `${n} post${n === 1 ? '' : 's'}`;
  if (n === 0) return 'لا منشورات';
  if (n === 1) return 'منشور واحد';
  if (n === 2) return 'منشوران';
  if (n <= 10) return `${n} منشورات`;
  return `${n} منشورًا`;
}

let toastTimer, toastGen = 0;
/* Round 14 toast lifecycle: exactly one toast element (a new toast
   replaces the old), auto-dismiss is timer-guaranteed (never keyed to
   animationend/WAAPI finish, which may never resolve at ×0), hiding
   cancels any WAAPI animation so no fill can pin it visible, and a
   tap on the toast dismisses it.
   Round 16 (live r15 verification failure): the favourite toast's
   2000ms duration expired before it could be seen/interacted with,
   and hideToast left the message in the DOM — the role=status text
   lingered indefinitely and elementFromPoint at the (invisible)
   toast's centre returned the card beneath it. Root fixes: toast
   durations are long enough to perceive (≤4s total), hideToast
   clears the text once the fade ends (generation-guarded so a
   replacement toast is never wiped), and the toast node is portaled
   to the end of <body> so its stacking can never be trapped by a
   future ancestor. */
function portalToast(el) {
  if (el && el.parentElement !== document.body) document.body.appendChild(el);
  else if (el && document.body.lastElementChild !== el) document.body.appendChild(el);
}
function hideToast() {
  const el = $('toast'); if (!el) return;
  clearTimeout(toastTimer);
  const gen = ++toastGen;
  el.classList.remove('show');
  el.style.bottom = '';
  el.getAnimations?.().forEach(a => { try { a.cancel(); } catch { /* ignore */ } });
  // Clear the live-region text after the fade so no stale message
  // lingers in the accessibility tree (r16); a newer toast (higher
  // generation) cancels this clear.
  setTimeout(() => {
    if (gen !== toastGen) return;
    el.textContent = '';
    el.classList.remove('toast-success');
  }, 320);
}
/* Round 15: while a sheet is open the toast must ride above the
   sheet's sticky footer actions — a fixed offset covered the group
   form's submit button (r4 regression). Measure the footer top and
   sit 12px above it; sheets without a footer keep a 96px lift.
   Repositioned again when sheets open/close/expand (ui.js). */
function positionToast(el) {
  const sheet = document.querySelector('.sheet.open');
  if (!sheet) { el.style.bottom = ''; return; }
  // Anchor above the sheet's action zone: the sticky footer when one
  // exists, else the highest visible primary button (the group form's
  // submit is a plain in-flow .btn-primary.big, not a sticky footer).
  let anchorTop = null;
  const foot = sheet.querySelector('.sheet-actions');
  if (foot) anchorTop = foot.getBoundingClientRect().top;
  else {
    const btns = [...sheet.querySelectorAll('.btn-primary.big, .btn-primary')]
      .map(b => b.getBoundingClientRect())
      .filter(r => r.height > 0 && r.bottom > 0 && r.top < innerHeight);
    if (btns.length) anchorTop = Math.min(...btns.map(r => r.top));
  }
  // Cap keeps the toast below the header chrome (r16: the old 64px
  // cap parked it at y≈22–64, over the status/header zone).
  el.style.bottom = anchorTop != null
    ? Math.min(innerHeight - anchorTop + 12, innerHeight - 120) + 'px'
    : 'calc(96px + env(safe-area-inset-bottom))';
}
export function repositionToast() {
  const el = $('toast');
  if (el && el.classList.contains('show')) positionToast(el);
}
function armToast(el, dur) {
  clearTimeout(toastTimer);
  toastGen++; // invalidate any pending text-clear from a prior hide
  portalToast(el);
  el.getAnimations?.().forEach(a => { try { a.cancel(); } catch { /* ignore */ } });
  positionToast(el);
  el.classList.add('show'); toastIn(el);
  toastTimer = setTimeout(hideToast, Math.min(dur, 4000));
  if (!el.dataset.tapBound) {
    el.dataset.tapBound = '1';
    el.addEventListener('click', e => { if (!e.target.closest('.toast-action')) hideToast(); });
  }
}
export function toast(msg, dur = 3200) {
  const el = $('toast'); if (!el) return;
  el.textContent = msg;
  armToast(el, dur);
}
// Toast with a single action button (e.g. «تراجع» undo). Icon + message + action.
export function toastAction(msg, actionLabel, onAction, dur = 4000) {
  const el = $('toast'); if (!el) return;
  el.innerHTML = '';
  const span = document.createElement('span'); span.textContent = msg;
  const btn = document.createElement('button'); btn.className = 'toast-action'; btn.textContent = actionLabel;
  btn.addEventListener('click', () => { hideToast(); onAction && onAction(); });
  el.append(span, btn);
  armToast(el, dur);
}
/* Round 14: a toast shown in the previous language must not survive a
   language switch (live defect: Arabic location toast persisted in EN).
   Dismiss every visible toast; new toasts always use the current t(). */
export function dismissToasts() {
  hideToast(); clearTimeout(netTimer);
  $('net-toast')?.classList.remove('show');
}
let netTimer;
export function netToast(msg, online, dur = 0) {
  const el = $('net-toast'); if (!el) return;
  el.textContent = msg; el.className = `net-toast show ${online ? 'online' : 'offline'}`;
  clearTimeout(netTimer);
  // «back online» is transient (auto-hide); «offline» persists until the
  // online event replaces it — never a stuck green bar (r14 audit).
  const hideAfter = dur || (online ? 3000 : 0);
  if (hideAfter) netTimer = setTimeout(() => el.classList.remove('show'), hideAfter);
}

export function getUserId() {
  let uid = localStorage.getItem('lango_uid');
  if (!uid) { uid = 'u_' + Math.random().toString(36).slice(2, 11) + Date.now().toString(36); localStorage.setItem('lango_uid', uid); }
  return uid;
}
export function getAlias() {
  let a = localStorage.getItem('lango_alias');
  if (!a) {
    const p = ['زبون', 'مستخدم', 'عضو', 'شخص'];
    a = p[Math.floor(Math.random() * p.length)] + '_' + Math.floor(Math.random() * 9999);
    localStorage.setItem('lango_alias', a);
  }
  return a;
}

/* ── Image processing (Lotfi, 16 Dec 2026: «الصور تنظغط بحجم و نقاس كيفي») ──
   Rules: aspect ratio is NEVER changed (one uniform scale factor, no
   stretch/crop); longest side capped (1200px product/cover/community,
   1600px AI); JPEG quality 0.82; files already small (<300 KB and within
   the cap) pass through untouched; PNG/WebP transparency is preserved
   (transparent images stay PNG); if the encoded result is still huge,
   quality steps down — dimensions never shrink a second time. The preview
   always shows this exact processed result. */
export const IMG_MAX_DIM = 1200;
export const IMG_QUALITY = 0.82;
export const IMG_SKIP_BYTES = 300 * 1024;

async function decodeImage(file) {
  if (typeof createImageBitmap === 'function') {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); }
    catch { return await createImageBitmap(file); }
  }
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); res(img); };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('load failed')); };
    img.src = url;
  });
}

function canvasHasAlpha(ctx, w, h) {
  try {
    const d = ctx.getImageData(0, 0, w, h).data;
    for (let i = 3; i < d.length; i += 16) if (d[i] < 250) return true;
    return false;
  } catch { return false; }
}

function fileToDataUrl(file) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = () => rej(new Error('read failed'));
    r.readAsDataURL(file);
  });
}

/** Process an uploaded image per the rules above.
 *  Returns {dataUrl, width, height, bytes, recompressed}. */
export async function processImageFile(file, { maxDim = IMG_MAX_DIM, quality = IMG_QUALITY } = {}) {
  const bmp = await decodeImage(file);
  const ow = bmp.width, oh = bmp.height;
  const withinCap = Math.max(ow, oh) <= maxDim;
  if (file.size < IMG_SKIP_BYTES && withinCap && /^image\/(jpeg|png|webp)$/.test(file.type || '')) {
    if (typeof bmp.close === 'function') bmp.close();
    return { dataUrl: await fileToDataUrl(file), width: ow, height: oh, bytes: file.size, recompressed: false };
  }
  const scale = Math.min(1, maxDim / Math.max(ow, oh));
  const w = Math.max(1, Math.round(ow * scale));
  const h = Math.max(1, Math.round(oh * scale));
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.drawImage(bmp, 0, 0, w, h);
  if (typeof bmp.close === 'function') bmp.close();
  const transparent = /png|webp/.test(file.type || '') && canvasHasAlpha(ctx, w, h);
  let dataUrl;
  if (transparent) {
    dataUrl = c.toDataURL('image/png');
  } else {
    dataUrl = c.toDataURL('image/jpeg', quality);
    // RTDB stores base64 inline: only if still enormous, step QUALITY down
    // (dimensions stay exactly as capped — never a second arbitrary shrink).
    let q = quality;
    while (dataUrl.length > 900000 && q > 0.65) {
      q = Math.round((q - 0.07) * 100) / 100;
      dataUrl = c.toDataURL('image/jpeg', q);
    }
  }
  return { dataUrl, width: w, height: h, bytes: Math.round(dataUrl.length * 0.75), recompressed: true };
}

export async function compressToBase64(file, maxDim = IMG_MAX_DIM, quality = IMG_QUALITY) {
  return (await processImageFile(file, { maxDim, quality })).dataUrl;
}

export function sparklineSVG(points, w = 260, h = 54) {
  if (!points || points.length < 2) return '';
  const prices = points.map(p => p.price);
  const min = Math.min(...prices), max = Math.max(...prices), range = (max - min) || 1;
  const stepX = w / (points.length - 1);
  const coords = points.map((p, i) => [i * stepX, h - 5 - ((p.price - min) / range) * (h - 12)]);
  const path = coords.map((c, i) => `${i ? 'L' : 'M'}${c[0].toFixed(1)},${c[1].toFixed(1)}`).join(' ');
  const last = coords[coords.length - 1];
  return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" preserveAspectRatio="none" aria-hidden="true">
    <path d="${path} L${w},${h} L0,${h} Z" fill="rgba(235,91,56,.13)"/>
    <path d="${path}" fill="none" stroke="#EB5B38" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>
    <circle cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="3.4" fill="#EB5B38" stroke="#fff" stroke-width="1.6"/>
  </svg>`;
}

export function starsHTML(avg, size = 13) {
  const full = Math.floor(avg), half = avg - full >= 0.5;
  const st = `style="width:${size}px;height:${size}px"`;
  let h = '';
  for (let i = 1; i <= 5; i++) {
    if (i <= full) h += `<span class="stars-ic" ${st}>${icon('star-filled')}</span>`;
    else if (i === full + 1 && half) h += `<span class="star-half" ${st}>${icon('star')}<span class="star-half-fill">${icon('star-filled')}</span></span>`;
    else h += `<span class="stars-ic dim" ${st}>${icon('star')}</span>`;
  }
  return h;
}

export async function shareText(title, text, url) {
  const full = url ? `${text}\n${url}` : text;
  if (navigator.share) { try { await navigator.share({ title, text: full }); return true; } catch { return false; } }
  window.open(`https://wa.me/?text=${encodeURIComponent(full)}`, '_blank');
  return true;
}
