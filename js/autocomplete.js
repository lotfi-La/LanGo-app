// LanGo v2 — search autocomplete (round 21).
//
// Live suggestions under the search inputs, fed from loaded product
// names (productsCache + stores' product_names), the synonym
// dictionary (all three languages) and store names. Generation is
// the pure suggestTerms() in js/match.js (same normalization +
// synonym expansion as search itself). The dropdown is
// data-no-swipe so the edge-swipe fix is untouched, and it uses no
// animation-end logic (works with animations ×0).
import { S } from './state.js';
import { $, esc, debounce } from './utils.js';
import { icon } from './icons.js';
import { suggestTerms, normName } from './match.js';

function pools() {
  const products = new Set(), stores = [];
  for (const s of Object.values(S.stores || {})) {
    if (s?.name) stores.push(s.name);
    for (const n of s?.product_names || []) products.add(n);
  }
  for (const prods of Object.values(S.productsCache || {}))
    for (const p of Object.values(prods || {})) if (p?.name) products.add(p.name);
  return { products: [...products].slice(0, 600), stores: stores.slice(0, 300) };
}

const KIND_ICON = { product: 'tag', term: 'search', store: 'store' };

function highlightHTML(label, hl) {
  const norm = normName(label);
  if (!hl || norm.length !== label.length) return esc(label);
  const [start, len] = hl;
  if (start < 0 || start >= label.length) return esc(label);
  return esc(label.slice(0, start)) + '<mark>' + esc(label.slice(start, start + len)) + '</mark>' + esc(label.slice(start + len));
}

/* Attach autocomplete to a search input. onSelect(value) runs the
   search; when omitted the input event is dispatched so existing
   debounced handlers run it. */
export function attachAutocomplete(input, onSelect) {
  if (!input || input.dataset.acBound) return;
  input.dataset.acBound = '1';
  const wrap = input.parentElement;
  if (wrap) wrap.classList.add('ac-wrap');
  const box = document.createElement('div');
  box.className = 'ac-box';
  box.setAttribute('data-no-swipe', '');
  box.setAttribute('role', 'listbox');
  box.hidden = true;
  // Body-level: header card / sheets create stacking contexts and
  // clip; fixed positioning anchors it to the input at render.
  document.body.appendChild(box);
  input.setAttribute('aria-expanded', 'false');
  input.setAttribute('aria-autocomplete', 'list');

  let items = [], active = -1, seq = 0, suppress = false;
  const close = () => { box.hidden = true; active = -1; input.setAttribute('aria-expanded', 'false'); };
  const choose = item => {
    if (!item) return;
    input.value = item.value;
    suppress = true;
    setTimeout(() => { suppress = false; }, 350);
    close();
    if (onSelect) onSelect(item.value);
    else input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const render = () => {
    if (!items.length || input.getClientRects().length === 0) { close(); return; }
    // Fixed positioning anchored to the input: the header card and
    // sheets clip absolutely-positioned children.
    const r = input.getBoundingClientRect();
    box.style.top = (r.bottom + 6) + 'px';
    box.style.left = r.left + 'px';
    box.style.width = r.width + 'px';
    // DOM-built rows (no attribute interpolation; labels escaped).
    box.replaceChildren(...items.map((it, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ac-item' + (i === active ? ' active' : '');
      b.setAttribute('role', 'option');
      b.setAttribute('aria-selected', String(i === active));
      const ic = document.createElement('span');
      ic.className = 'ac-ic';
      ic.innerHTML = icon(KIND_ICON[it.kind] || 'search');
      const lab = document.createElement('span');
      lab.className = 'ac-label';
      lab.innerHTML = highlightHTML(it.label, it.hl);
      b.append(ic, lab);
      b.addEventListener('pointerdown', e => { e.preventDefault(); choose(it); });
      return b;
    }));
    box.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  };
  const update = debounce(() => {
    if (suppress) return;
    const my = ++seq;
    const q = input.value;
    items = suggestTerms(q, pools(), 8);
    if (my !== seq) return;
    active = -1;
    render();
  }, 120);
  input.addEventListener('input', update);
  input.addEventListener('focus', () => { if (input.value.trim()) update(); });
  input.addEventListener('blur', () => setTimeout(close, 160));
  // Closing a sheet (or tapping its scrim) must not leave the
  // dropdown floating over the page.
  document.addEventListener('click', e => {
    if (e.target.closest?.('[data-close], #sheet-backdrop')) close();
  }, true);
  input.addEventListener('keydown', e => {
    if (box.hidden) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      active = e.key === 'ArrowDown'
        ? Math.min(items.length - 1, active + 1)
        : Math.max(-1, active - 1);
      render();
    } else if (e.key === 'Enter' && active >= 0) {
      e.preventDefault();
      choose(items[active]);
    } else if (e.key === 'Enter') close();
    else if (e.key === 'Escape') close();
  });
  return { close };
}

export function initAutocomplete() {
  const header = $('header-search-input');
  if (header) attachAutocomplete(header, v => {
    S.filters.q = v.trim();
    header.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const comp = $('comp-search');
  if (comp) attachAutocomplete(comp, v => {
    comp.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
