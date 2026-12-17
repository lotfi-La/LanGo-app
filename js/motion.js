// LanGo v2 — motion system (round 12).
//
// Lotfi's phone runs Android animation scale ×0, which Chrome maps to
// prefers-reduced-motion: reduce — CSS-gated animation therefore never
// showed for him. His explicit choice: animations must show anyway.
// Core motion is now JS-driven via the Web Animations API
// (element.animate with explicit durations/easings), which ignores the
// media query entirely. The in-app Settings toggle «الحركات»
// (localStorage 'lango_motion', default ON) is the only off switch.
// All logic stays timer-driven — nothing waits on animationend.
export const motionEnabled = () => {
  try { return localStorage.getItem('lango_motion') !== '0'; } catch { return true; }
};
export function setMotionEnabled(on) {
  try { localStorage.setItem('lango_motion', on ? '1' : '0'); } catch { /* ignore */ }
  document.documentElement.classList.toggle('motion-off', !on);
  if (!on) document.getAnimations?.().forEach(a => { try { a.cancel(); } catch { /* ignore */ } });
}
export function applyMotionPref() {
  document.documentElement.classList.toggle('motion-off', !motionEnabled());
}
const EASE_OUT = 'cubic-bezier(.22,1,.36,1)';
const EASE_SPRING = 'cubic-bezier(.32,1.4,.36,1)';
/** Run a WAAPI animation unless the user turned motion off in-app. */
export function anim(el, keyframes, opts = {}) {
  if (!el || !motionEnabled() || typeof el.animate !== 'function') return null;
  try {
    // fill:'backwards' (NOT 'both'): a forwards fill pins the last
    // keyframe forever and overrides later CSS state — that is what
    // made the toast stick visible after .show was removed (r14).
    const a = el.animate(keyframes, { duration: 260, easing: EASE_OUT, fill: 'backwards', ...opts });
    // Promote only for the animation's lifetime (r14 perf pass).
    el.style.willChange = 'transform';
    a.finished.then(() => { el.style.willChange = ''; }, () => { el.style.willChange = ''; });
    return a;
  } catch { return null; }
}
const isDesktopSheet = () => matchMedia('(min-width:768px)').matches;
/** Sheet spring-in (transform only). Desktop sheets are centered with
 * translate(-50%,-50%): WAAPI keyframes must keep that offset or the
 * sheet lands half off-screen (Lotfi's PC report, round 14). */
export function sheetIn(el) {
  if (isDesktopSheet()) return anim(el, [
    { transform: 'translate(-50%,-46%) scale(.98)', opacity: 0 },
    { transform: 'translate(-50%,-50%) scale(1)', opacity: 1 }
  ], { duration: 280, easing: EASE_SPRING });
  return anim(el, [
    { transform: 'translateY(46px)', opacity: 0.4 },
    { transform: 'translateY(0)', opacity: 1 }
  ], { duration: 280, easing: EASE_SPRING });
}
export function sheetOut(el) {
  if (isDesktopSheet()) return anim(el, [
    { transform: 'translate(-50%,-50%) scale(1)', opacity: 1 },
    { transform: 'translate(-50%,-47%) scale(.98)', opacity: 0 }
  ], { duration: 200, easing: EASE_OUT });
  return anim(el, [
    { transform: 'translateY(0)', opacity: 1 },
    { transform: 'translateY(38px)', opacity: 0.3 }
  ], { duration: 240, easing: EASE_OUT });
}
/** Tab slide+fade (direction: 1 forward, -1 back, RTL-aware by caller). */
export function tabIn(el, dir = 1) {
  return anim(el, [
    { transform: `translateX(${dir * 26}px)`, opacity: 0 },
    { transform: 'translateX(0)', opacity: 1 }
  ], { duration: 280 });
}
/** Card entrance with stagger (30ms steps, capped). */
export function staggerIn(els) {
  if (!motionEnabled()) return;
  [...els].slice(0, 8).forEach((el, i) => {
    anim(el, [
      { transform: 'translateY(14px)', opacity: 0 },
      { transform: 'translateY(0)', opacity: 1 }
    ], { duration: 260, delay: i * 24 });
  });
}
/** Instagram-style heart pop. */
export function heartPop(el) {
  return anim(el, [
    { transform: 'scale(.7)' }, { transform: 'scale(1.25)', offset: 0.45 },
    { transform: 'scale(.95)', offset: 0.7 }, { transform: 'scale(1)' }
  ], { duration: 380, easing: EASE_SPRING });
}
/** Map pin drop-in. */
export function pinDrop(el) {
  return anim(el, [
    { transform: 'translateY(-14px)', opacity: 0 },
    { transform: 'translateY(0)', opacity: 1 }
  ], { duration: 320, easing: EASE_SPRING });
}
/** Toast rise. */
export function toastIn(el) {
  return anim(el, [
    { transform: 'translate(-50%, 14px)', opacity: 0 },
    { transform: 'translate(-50%, 0)', opacity: 1 }
  ], { duration: 260 });
}
/** Press feedback: scale .96 while pressed (delegated, transform only). */
export function initPressFeedback(root = document) {
  root.addEventListener('pointerdown', e => {
    const el = e.target.closest?.('button, .store-card, .prod-card, .chip, .menu-row, .cat-cell');
    if (!el || el.disabled) return;
    anim(el, [{ transform: 'scale(.96)' }, { transform: 'scale(1)' }], { duration: 160 });
  }, { passive: true });
}
