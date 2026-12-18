// LanGo v2 — UI primitives: sheet manager (✕ / backdrop / Escape / swipe-down),
// screens, switches, stars. Audit fix: v1 sheets often could not be closed and
// closed sheets kept blocking clicks — here closed = visibility:hidden + no hit area.
import { $, $$, esc, repositionToast } from './utils.js';
import { emit } from './state.js';
import { t } from './i18n.js';
import { icon as iconSvg, ICON_NAMES } from './icons.js';
import { sheetIn, sheetOut, tabIn, motionEnabled } from './motion.js';

const openStack = [];
// Sheets whose header is rendered dynamically (store drawer, product)
// get their desktop chevron injected on open (round 14).
function ensureChevron(sheet) {
  const head = sheet.querySelector('.sheet-head');
  if (!head || head.querySelector('.sheet-chevron')) return;
  const chevron = document.createElement('button');
  chevron.className = 'sheet-chevron'; chevron.type = 'button';
  chevron.innerHTML = iconSvg('chevron-down', 18);
  chevron.dataset.i18nAria = 'expandSheet'; chevron.dataset.i18nTitle = 'expandSheet';
  chevron.setAttribute('aria-label', t.expandSheet); chevron.title = t.expandSheet;
  chevron.addEventListener('click', e => { e.stopPropagation(); sheet.classList.toggle('full'); sheet.style.height = ''; });
  const x = head.querySelector('.sheet-x');
  if (x) head.insertBefore(chevron, x); else head.appendChild(chevron);
}
export function openSheet(id) {
  const el = $(id); if (!el) return;
  ensureChevron(el);
  el.classList.remove('full'); el.style.height = ''; // always start at half height
  el.hidden = false;
  requestAnimationFrame(() => { el.classList.add('open'); sheetIn(el); });
  if (!openStack.includes(id)) openStack.push(id);
  // Map chrome (FABs, zoom, attribution) hides while a sheet covers the
  // map — CSS keys off body.sheet-open (round 17).
  document.body.classList.add('sheet-open');
  const bd = $('sheet-backdrop');
  bd.hidden = false; requestAnimationFrame(() => bd.classList.add('show'));
  document.body.style.overflow = 'hidden';
  // Toast rides above the sheet footer once the open animation settles (r15).
  setTimeout(repositionToast, 340);
  emit('sheet:open', id);
}
export function closeSheet(id) {
  const el = $(id); if (!el) return;
  sheetOut(el);
  el.classList.remove('open');
  const i = openStack.indexOf(id); if (i >= 0) openStack.splice(i, 1);
  setTimeout(() => { if (!el.classList.contains('open')) el.hidden = true; }, 360);
  if (!openStack.length) {
    document.body.classList.remove('sheet-open');
    const bd = $('sheet-backdrop');
    bd.classList.remove('show');
    setTimeout(() => { if (!openStack.length) bd.hidden = true; }, 260);
    document.body.style.overflow = '';
  }
  repositionToast();
  emit('sheet:close', id);
}
export function closeTopSheet() {
  const top = openStack[openStack.length - 1];
  if (top) closeSheet(top);
  return !!top;
}
export const isSheetOpen = id => openStack.includes(id);
export const anySheetOpen = () => openStack.length > 0;

export function initSheets() {
  // Delegated image-error fallback (round 19 CSP: no inline handlers).
  document.addEventListener('error', e => {
    const img = e.target;
    if (!img || img.tagName !== 'IMG') return;
    const mode = img.dataset?.imgFallback;
    if (mode === 'parent') img.parentElement?.remove();
    else if (mode === 'sibling') { img.style.display = 'none'; if (img.nextElementSibling) img.nextElementSibling.hidden = false; }
    else if (!img.id) img.remove(); // template thumbs; id'd previews are app-managed
  }, true);
  // Keep a visible toast clear of sheet actions while the sheet scrolls (r15).
  $$('.sheet-scroll').forEach(sc => sc.addEventListener('scroll', repositionToast, { passive: true }));
  $('sheet-backdrop').addEventListener('click', closeTopSheet);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeTopSheet(); });
  $$('.sheet').forEach(sheet => {
    sheet.addEventListener('click', e => { if (e.target.closest('[data-close]')) closeSheet(sheet.id); });
    // Drag gestures (mobile): drag UP expands the sheet to full screen,
    // drag DOWN from full returns to half height, drag down from half
    // dismisses (Lotfi, 16 Dec 2026). Snap points animate via CSS.
    // Double-tap on the grabber or the ⤢ button toggles full/half too.
    const handles = [sheet.querySelector('[data-grab]'), sheet.querySelector('.sheet-head')].filter(Boolean);
    if (!handles.length) return;
    // Round 14: floating ⤢/⤡ arrows removed (Lotfi: «مزعج جدا»).
    // Expand/collapse = grabber drag + double-tap/double-click header;
    // desktop gets one subtle chevron in the header corner.
    const setFull = full => {
      sheet.classList.toggle('full', full);
      sheet.style.height = '';
      setTimeout(repositionToast, 340); // footer moved with the sheet (r15)
      const lbl = full ? 'collapseSheet' : 'expandSheet';
      chevron.dataset.i18nAria = lbl; chevron.dataset.i18nTitle = lbl;
      chevron.setAttribute('aria-label', t[lbl]); chevron.title = t[lbl];
    };
    const chevron = document.createElement('button');
    chevron.className = 'sheet-chevron'; chevron.type = 'button';
    chevron.innerHTML = iconSvg('chevron-down', 18);
    chevron.dataset.i18nAria = 'expandSheet'; chevron.dataset.i18nTitle = 'expandSheet';
    chevron.setAttribute('aria-label', t.expandSheet); chevron.title = t.expandSheet;
    chevron.addEventListener('click', e => { e.stopPropagation(); setFull(!sheet.classList.contains('full')); });
    const head = sheet.querySelector('.sheet-head');
    if (head) {
      const x = head.querySelector('.sheet-x');
      if (x) head.insertBefore(chevron, x); else head.appendChild(chevron);
      head.addEventListener('dblclick', e => { if (!e.target.closest('button')) setFull(!sheet.classList.contains('full')); });
    }
    sheet.querySelector('[data-grab]')?.addEventListener('dblclick', () => setFull(!sheet.classList.contains('full')));
    // Delegated dblclick covers dynamically rendered headers too.
    sheet.addEventListener('dblclick', e => {
      if (e.target.closest('.sheet-head') && !e.target.closest('button')) setFull(!sheet.classList.contains('full'));
    });
    let startY = null, dy = 0, startH = 0, wasFull = false, lastTap = 0;
    const onStart = e => {
      if (matchMedia('(min-width:768px)').matches) return; // desktop: ⤢ button only
      startY = e.touches[0].clientY; dy = 0;
      startH = sheet.offsetHeight; wasFull = sheet.classList.contains('full');
      sheet.classList.add('dragging');
      const now = Date.now();
      if (now - lastTap < 320) setFull(!wasFull);
      lastTap = now;
    };
    const onMove = e => {
      if (startY == null) return;
      dy = e.touches[0].clientY - startY;
      const vh = innerHeight;
      const h = Math.max(120, Math.min(vh, startH - dy));
      sheet.style.height = h + 'px';
      sheet.classList.toggle('full', h > vh * 0.92);
      if (dy > 0 && !wasFull) sheet.style.transform = `translateY(${Math.max(0, dy - (startH - h))}px)`;
    };
    const onEnd = () => {
      sheet.classList.remove('dragging');
      const vh = innerHeight;
      const h = sheet.offsetHeight;
      sheet.style.transform = '';
      if (!wasFull && dy > 90 && h <= startH - 60) { sheet.style.height = ''; closeSheet(sheet.id); }
      else if (h > vh * 0.75) setFull(true);
      else setFull(false);
      startY = null; dy = 0;
    };
    handles.forEach(h => {
      h.addEventListener('touchstart', onStart, { passive: true });
      h.addEventListener('touchmove', onMove, { passive: true });
      h.addEventListener('touchend', onEnd);
    });
  });
}

export function showScreen(id) {
  $$('.screen').forEach(s => s.classList.toggle('active', s.id === id));
  const nav = $('pill-nav');
  // Round 23 (Lotfi live defect): the merchant area hid the bottom nav,
  // trapping the seller with no way back to the map/home. The pill nav
  // now stays visible on the seller screen too; its tabs already route
  // through goTab (map/stores/community/account), and the merchant area
  // is re-entered from the header «دخول التجار» button.
  nav.hidden = !['customer', 'community', 'group-posts', 'seller'].includes(id);
  if (id === 'seller') setTab('account');
  emit('screen', id);
}

/* ── In-page confirmation dialog (round 23) ──────────────────────
   Replaces every native confirm dialog: automated browsers auto-cancel
   it and some webviews swallow it, which silently blocked store
   deletion in the Admin panel. Same guard semantics: the promise
   resolves true ONLY on an explicit confirm tap; cancel button,
   overlay tap, and Escape all resolve false. No animation-end
   dependencies (safe at animation scale ×0). Focus starts on
   Cancel (safe default for destructive actions), Tab cycles
   between the two buttons, and focus returns to the opener. */
let confirmResolve = null;
let confirmOpener = null;
let confirmWired = false;
function wireConfirmDialog() {
  if (confirmWired) return;
  confirmWired = true;
  const overlay = $('confirm-modal');
  const done = ok => {
    overlay.hidden = true;
    const res = confirmResolve;
    confirmResolve = null;
    if (confirmOpener && document.contains(confirmOpener)) confirmOpener.focus();
    confirmOpener = null;
    if (res) res(ok);
  };
  $('confirm-ok').addEventListener('click', () => done(true));
  $('confirm-cancel').addEventListener('click', () => done(false));
  overlay.addEventListener('click', e => { if (e.target === overlay) done(false); });
  overlay.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.preventDefault(); done(false); return; }
    if (e.key === 'Tab') {
      const btns = [$('confirm-cancel'), $('confirm-ok')];
      const i = btns.indexOf(document.activeElement);
      e.preventDefault();
      btns[(i + (e.shiftKey ? btns.length - 1 : 1)) % btns.length].focus();
    }
  });
}
export function confirmDialog(text, { title = '', confirmLabel = '' } = {}) {
  wireConfirmDialog();
  const overlay = $('confirm-modal');
  $('confirm-text').textContent = text;
  $('confirm-title-text').textContent = title || t.confirmDelete;
  $('confirm-ok').textContent = confirmLabel || t.confirmDelete;
  confirmOpener = document.activeElement;
  overlay.hidden = false;
  $('confirm-cancel').focus();
  return new Promise(res => { confirmResolve = res; });
}
const TAB_ORDER = ['map', 'stores', 'community', 'account'];
let lastTab = 'map';
export function setTab(tab) {
  $$('.pill-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  const dir = (TAB_ORDER.indexOf(tab) >= TAB_ORDER.indexOf(lastTab) ? 1 : -1) * (document.documentElement.dir === 'rtl' ? -1 : 1);
  lastTab = tab;
  const screen = document.querySelector('.screen.active');
  if (screen) tabIn(screen, dir);
}

/* switch helper: whole row toggles */
export function bindSwitch(el, initial, onChange) {
  const set = v => { el.classList.toggle('on', !!v); el.setAttribute('aria-checked', String(!!v)); };
  set(initial);
  el.addEventListener('click', e => { e.preventDefault(); const v = !el.classList.contains('on'); set(v); onChange && onChange(v); });
  return { get: () => el.classList.contains('on'), set };
}

/* star selector */
export function buildStars(container, onPick, initial = 0) {
  container.innerHTML = [1, 2, 3, 4, 5].map(n =>
    `<button type="button" class="star-btn" data-star="${esc(n)}" aria-label="${esc(n)}">${iconSvg('star')}</button>`).join('');
  let value = initial;
  const paint = () => $$('.star-btn', container).forEach(b => {
    const s = +b.dataset.star;
    b.innerHTML = iconSvg(s <= value ? 'star-filled' : 'star');
    b.classList.toggle('on', s <= value);
  });
  container.addEventListener('click', e => {
    const b = e.target.closest('.star-btn'); if (!b) return;
    value = +b.dataset.star; paint(); onPick && onPick(value);
  });
  paint();
  return { get: () => value, set: v => { value = v; paint(); } };
}

export function skeletonCards(n = 3) {
  return Array.from({ length: n }, () =>
    `<div class="skel-card"><div class="skel-thumb skeleton"></div><div style="flex:1"><div class="skel-line skeleton"></div><div class="skel-line short skeleton"></div></div></div>`).join('');
}
export function emptyState(icon, title, sub = '', btnHtml = '') {
  const cta = btnHtml ? `<div class="cta">${btnHtml}</div>` : '';
  // Icon names render as SVG; anything else (legacy emoji) passes through raw.
  const big = ICON_NAMES.includes(icon) ? iconSvg(icon) : icon;
  return `<div class="empty"><div class="big">${big}</div><div class="ttl">${title}</div>${sub ? `<div class="sub">${sub}</div>` : ''}${cta}</div>`;
}

/* animated counter (store count etc.) — rAF count-up; round 12: runs
   unless the in-app «الحركات» toggle is off (not the media query). */
export function animateCount(el, to, format) {
  if (!el) return;
  const from = el._countVal ?? 0;
  el._countVal = to;
  const fmt = format || (n => String(Math.round(n)));
  if (!motionEnabled() || from === to) { el.textContent = fmt(to); return; }
  const t0 = performance.now(), dur = 600;
  const step = now => {
    const k = Math.min(1, (now - t0) / dur);
    el.textContent = fmt(from + (to - from) * (1 - Math.pow(1 - k, 3)));
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
  el.classList.remove('count-pulse'); void el.offsetWidth; el.classList.add('count-pulse');
}
export function setBusy(btn, busy, busyText) {
  if (!btn) return;
  if (busy) { btn.dataset.orig = btn.innerHTML; btn.disabled = true; btn.innerHTML = `<span class="spinner" style="width:17px;height:17px;border-width:2.5px;margin:0"></span> ${busyText || ''}`; }
  else { btn.disabled = false; if (btn.dataset.orig) btn.innerHTML = btn.dataset.orig; }
}

/* ── Animation-layer hooks (round 10 E; visuals in css/animations.css).
   Purely decorative support: no state depends on any animation event,
   so Android animation-scale ×0 / reduced-motion can never break flow. ── */
const CHECK_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle class="tc-circle" cx="12" cy="12" r="10" stroke="#22A85C" stroke-width="2.4" stroke-linecap="round"/><path class="tc-tick" d="M8 12.5l2.6 2.6L16 9.5" stroke="#22A85C" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
function initAnimHooks() {
  if (document.documentElement.dataset.animHooks) return;
  document.documentElement.dataset.animHooks = '1';
  document.documentElement.classList.add('js-anim');
  /* Pause looping animations while the tab is hidden. */
  const syncPaused = () => document.body.classList.toggle('anim-paused', document.hidden);
  document.addEventListener('visibilitychange', syncPaused);
  syncPaused();
  /* Image fade-in: mark images loaded (capture-phase delegation also
     catches dynamically inserted imgs; a CSS 600ms fallback covers
     any missed event, and this sweep covers already-cached ones). */
  const markLoaded = e => { if (e.target instanceof HTMLImageElement) e.target.classList.add('img-loaded'); };
  document.addEventListener('load', markLoaded, true);
  document.addEventListener('error', markLoaded, true);
  const sweep = () => document.querySelectorAll('img').forEach(im => {
    if (im.complete && im.naturalWidth > 0) im.classList.add('img-loaded');
  });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', sweep);
  else sweep();
  /* Success checkmark: i18n strings are emoji-free since round 10,
     so success is detected from the message wording (success verbs,
     never when an error word is present); swap in a stroke-drawn
     check (Stripe/Apple Pay pattern). Plain-text toasts only —
     action toasts keep their DOM. */
  const toastEl = $('toast');
  if (toastEl && window.MutationObserver) {
    const SUCCESS_RE = /(^|\s)(تم|حُذف|حذف|أُضيف|حُفظ|نُشر|أُرسل|نجح|اكتمل|بنجاح)|success|saved|deleted|created|added|published|sent|done/i;
    const ERROR_RE = /خطأ|تعذّر|فشل|غير متاح|error|fail|unable|invalid/i;
    let decorating = false;
    new MutationObserver(() => {
      if (decorating) return;
      if (toastEl.children.length) {
        if (!toastEl.querySelector('.toast-check')) toastEl.classList.remove('toast-success');
        return;
      }
      const msg = toastEl.textContent || '';
      const isSuccess = SUCCESS_RE.test(msg) && !ERROR_RE.test(msg);
      toastEl.classList.toggle('toast-success', isSuccess);
      if (!isSuccess) return;
      decorating = true;
      const check = document.createElement('span');
      check.className = 'toast-check'; check.innerHTML = CHECK_SVG;
      toastEl.prepend(check);
      decorating = false;
    }).observe(toastEl, { childList: true, characterData: true, subtree: true });
  }
}
initAnimHooks();
