// LanGo v2 — utilities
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
export function storesAvailText(n, lang = 'ar') {
  if (lang !== 'ar') return `${n} store${n === 1 ? '' : 's'} available`;
  if (n === 0) return 'لا محلات متاحة';
  if (n === 1) return 'محل واحد متاح';
  if (n === 2) return 'محلان متاحان';
  if (n <= 10) return `${n} محلات متاحة`;
  return `${n} محلًا متاحًا`;
}
export function postsText(n, lang = 'ar') {
  if (lang !== 'ar') return `${n} post${n === 1 ? '' : 's'}`;
  if (n === 0) return 'لا منشورات';
  if (n === 1) return 'منشور واحد';
  if (n === 2) return 'منشوران';
  if (n <= 10) return `${n} منشورات`;
  return `${n} منشورًا`;
}

let toastTimer;
export function toast(msg, dur = 2800) {
  const el = $('toast'); if (!el) return;
  el.textContent = msg; el.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), dur);
}
// Toast with a single action button (e.g. «تراجع» undo). Icon + message + action.
export function toastAction(msg, actionLabel, onAction, dur = 4500) {
  const el = $('toast'); if (!el) return;
  el.innerHTML = '';
  const span = document.createElement('span'); span.textContent = msg;
  const btn = document.createElement('button'); btn.className = 'toast-action'; btn.textContent = actionLabel;
  btn.addEventListener('click', () => { el.classList.remove('show'); clearTimeout(toastTimer); onAction && onAction(); });
  el.append(span, btn);
  el.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), dur);
}
let netTimer;
export function netToast(msg, type, dur = 0) {
  const el = $('net-toast'); if (!el) return;
  el.textContent = msg; el.className = `net-toast show ${type}`;
  if (dur) { clearTimeout(netTimer); netTimer = setTimeout(() => el.classList.remove('show'), dur); }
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

export async function compressToBase64(file, maxDim = 700, quality = 0.8) {
  return new Promise((res, rej) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        if (width > height) { height = Math.round(height * maxDim / width); width = maxDim; }
        else { width = Math.round(width * maxDim / height); height = maxDim; }
      }
      const c = document.createElement('canvas'); c.width = width; c.height = height;
      c.getContext('2d').drawImage(img, 0, 0, width, height);
      let dataUrl = c.toDataURL('image/jpeg', quality);
      if (dataUrl.length > 550000) {
        const c2 = document.createElement('canvas');
        const s = Math.sqrt(400000 / dataUrl.length);
        c2.width = Math.round(width * s); c2.height = Math.round(height * s);
        c2.getContext('2d').drawImage(img, 0, 0, c2.width, c2.height);
        dataUrl = c2.toDataURL('image/jpeg', 0.72);
      }
      res(dataUrl);
    };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('load failed')); };
    img.src = url;
  });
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
  let h = '';
  for (let i = 1; i <= 5; i++) {
    if (i <= full) h += `<span style="font-size:${size}px">⭐</span>`;
    else if (i === full + 1 && half) h += `<span style="font-size:${size}px">🌟</span>`;
    else h += `<span style="font-size:${size}px;opacity:.25">⭐</span>`;
  }
  return h;
}

export async function shareText(title, text, url) {
  const full = url ? `${text}\n${url}` : text;
  if (navigator.share) { try { await navigator.share({ title, text: full }); return true; } catch { return false; } }
  window.open(`https://wa.me/?text=${encodeURIComponent(full)}`, '_blank');
  return true;
}
