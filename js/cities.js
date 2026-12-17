// LanGo v2 — global city dataset + searchable picker.
// Data (GeoNames-derived, built 16 Dec 2026): Algeria complete — 58 wilayas
// with their main communes (Arabic + French names, coordinates) — plus world
// major cities (population ≥100k or capitals). Structure is country-ready:
// country → wilaya/region → commune. The dataset is lazy-loaded on first
// picker/GPS use so the app shell stays light; the small CITIES fallback in
// config.js covers the moments before it arrives.
import { CITIES, CITIES_DATA_URL } from './config.js';
import { $, esc, calcDist } from './utils.js';
import { t, curLang } from './i18n.js';
import { on } from './state.js';
import { icon } from './icons.js';

let DATA = null;          // {dz:[{w,war,c:[[name,ar,lat,lng,pop]]}], world:[[name,ar,cc,lat,lng,pop]], countries:[[cc,name]]}
let loadPromise = null;
let flatDZ = null;        // [{name, ar, lat, lng, pop, wilaya, wilayaAr, cc:'DZ'}]
let flatWorld = null;

export function loadCities() {
  if (DATA) return Promise.resolve(DATA);
  if (!loadPromise) {
    loadPromise = fetch(CITIES_DATA_URL)
      .then(r => { if (!r.ok) throw new Error('cities fetch ' + r.status); return r.json(); })
      .then(d => {
        DATA = d;
        flatDZ = [];
        for (const w of d.dz) for (const c of w.c) {
          flatDZ.push({ name: c[0], ar: c[1], lat: c[2], lng: c[3], pop: c[4], wilaya: w.w, wilayaAr: w.war, cc: 'DZ' });
        }
        flatWorld = d.world.map(c => ({ name: c[0], ar: c[1], cc: c[2], lat: c[3], lng: c[4], pop: c[5] }));
        return d;
      })
      .catch(e => { loadPromise = null; throw e; });
  }
  return loadPromise;
}

export function citiesLoaded() { return !!DATA; }

/* ── search ── */
function norm(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')   // strip Latin accents
    .replace(/[ً-ٰٟ]/g, '')                              // strip Arabic diacritics
    .replace(/[إأآا]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي')
    .replace(/[^a-z0-9\u0600-\u06FF ]/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

function scoreCity(c, q) {
  const names = [norm(c.name), norm(c.ar), norm(c.wilaya), norm(c.wilayaAr)];
  let best = -1;
  for (const n of names) {
    if (!n) continue;
    if (n === q) best = Math.max(best, 100);
    else if (n.startsWith(q)) best = Math.max(best, 80);
    else if (n.split(' ').some(w => w.startsWith(q))) best = Math.max(best, 60);
    else if (n.includes(q)) best = Math.max(best, 40);
  }
  return best;
}

/**
 * Type-ahead search. cc='DZ' searches Algeria (wilaya + commune names);
 * any other cc searches that country's world cities; cc=null searches all
 * (Algeria first). Returns up to `limit` city objects.
 */
export function searchCities(query, { cc = 'DZ', limit = 30 } = {}) {
  const q = norm(query);
  const pools = [];
  if (DATA) {
    if (cc === 'DZ' || cc === null) pools.push(flatDZ);
    if (cc === null) pools.push(flatWorld);
    else if (cc !== 'DZ') pools.push(flatWorld.filter(c => c.cc === cc));
  } else {
    pools.push(CITIES.map(c => ({ name: c.name, ar: c.name, lat: c.lat, lng: c.lng, pop: 0, cc: 'DZ' })));
  }
  if (!q) {
    // default list: biggest cities of the chosen scope
    return pools.flat().sort((a, b) => b.pop - a.pop).slice(0, limit);
  }
  const scored = [];
  for (const pool of pools) {
    for (const c of pool) {
      const s = scoreCity(c, q);
      if (s >= 0) scored.push({ c, s });
    }
  }
  scored.sort((a, b) => b.s - a.s || b.c.pop - a.c.pop);
  return scored.slice(0, limit).map(x => x.c);
}

/** Nearest dataset city to a GPS fix (Algeria + world), or null. */
export async function nearestCity(lat, lng) {
  try { await loadCities(); } catch { return null; }
  let best = null, bestD = Infinity;
  for (const c of [...flatDZ, ...flatWorld]) {
    const d = calcDist(lat, lng, c.lat, c.lng);
    if (d < bestD) { bestD = d; best = c; }
  }
  return best ? { ...best, distKm: bestD } : null;
}

export function countryName(cc) {
  try {
    const dn = new Intl.DisplayNames([curLang === 'ar' ? 'ar' : 'en'], { type: 'region' });
    return dn.of(cc) || cc;
  } catch { return cc; }
}

export function cityLabel(c) {
  const main = curLang === 'ar' && c.ar ? c.ar : c.name;
  const sub = c.cc === 'DZ'
    ? (curLang === 'ar' ? c.wilayaAr : c.wilaya)
    : countryName(c.cc);
  return { main, sub };
}

/* ── picker component ──
   mountCityPicker(container, { onPick(city), gps: {lat,lng}|null,
   initialCountry='DZ', placeholder })
   Renders: country select (Algeria default) + search input + results list
   + free-text «مدينة أخرى» row. onPick receives
   {name, ar, lat, lng, cc, wilaya?, custom?}. */
export function mountCityPicker(container, { onPick, gps = null, initialCountry = 'DZ' } = {}) {
  if (!container) return;
  // r13: mounted pickers follow UI language switches
  on('lang:changed', () => {
    container.querySelector('.city-cc')?.setAttribute('aria-label', t.country);
    const q = container.querySelector('.city-q'); if (q) q.placeholder = t.citySearchPh;
  });
  container.innerHTML = `
    <div class="city-picker">
      <div class="city-picker-row">
        <select class="f-input city-cc" aria-label="${esc(t.country)}"></select>
        <input class="f-input city-q" type="text" autocomplete="off" placeholder="${esc(t.citySearchPh)}">
      </div>
      <div class="city-results"></div>
    </div>`;
  const ccSel = container.querySelector('.city-cc');
  const qInput = container.querySelector('.city-q');
  const results = container.querySelector('.city-results');
  let cc = initialCountry;
  let debounce = null;

  const renderCountries = () => {
    const list = DATA ? DATA.countries : [['DZ', 'Algeria']];
    ccSel.innerHTML = list.map(([code, name]) =>
      `<option value="${esc(code)}" ${code === cc ? 'selected' : ''}>${esc(countryName(code) || name)}</option>`).join('');
    if (!DATA) ccSel.innerHTML = `<option value="DZ" selected>${esc(countryName('DZ'))}</option>`;
  };

  const render = async () => {
    const q = qInput.value.trim();
    let html = '';
    if (gps && !q) {
      const near = await nearestCity(gps.lat, gps.lng).catch(() => null);
      if (near) {
        const { main, sub } = cityLabel(near);
        html += `<button type="button" class="city-opt near" data-near="1">${icon('map-pin')} <b>${esc(main)}</b> <span>${esc(t.cityNearYou)} · ${esc(sub || '')}</span></button>`;
        results.dataset.near = JSON.stringify(near);
      }
    }
    const hits = searchCities(q, { cc, limit: 30 });
    html += hits.map((c, i) => {
      const { main, sub } = cityLabel(c);
      return `<button type="button" class="city-opt" data-i="${esc(i)}"><b>${esc(main)}</b>${sub ? ` <span>${esc(sub)}</span>` : ''}</button>`;
    }).join('');
    if (q) {
      html += `<button type="button" class="city-opt other" data-other="1">${icon('pencil')} ${esc(t.cityOther)}: <b>${esc(q)}</b></button>`;
    }
    results.innerHTML = html || `<div class="city-empty">${esc(t.cityNoResults)}</div>`;
    results._hits = hits;
  };

  ccSel.addEventListener('change', () => { cc = ccSel.value; render(); });
  qInput.addEventListener('input', () => { clearTimeout(debounce); debounce = setTimeout(render, 120); });
  results.addEventListener('click', e => {
    const b = e.target.closest('.city-opt'); if (!b) return;
    if (b.dataset.near) { onPick(JSON.parse(results.dataset.near)); return; }
    if (b.dataset.other) {
      onPick({ name: qInput.value.trim(), ar: qInput.value.trim(), lat: gps?.lat ?? null, lng: gps?.lng ?? null, cc, custom: true });
      return;
    }
    const c = results._hits?.[+b.dataset.i];
    if (c) onPick(c);
  });

  renderCountries();
  render();
  loadCities().then(() => { renderCountries(); render(); }).catch(() => {});
  return { refresh: render };
}
