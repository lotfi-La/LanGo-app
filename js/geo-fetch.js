// LanGo geo helpers + nearest-first viewport fetching (round 19).
// Self-contained (no imports) so the Node recall simulation can import
// the exact production algorithm. utils.js re-exports these helpers
// for the rest of the app.
//
// Nearest-500 recall fix: RTDB returns per-cell results in geohash
// (lexicographic) order, so a plain per-cell limitToFirst truncates
// dense cells arbitrarily and the merged cap then keeps an arbitrary
// subset — measured recall fell 1.0 → 0.12 → 0.0 as density grew.
// fetchNearestStores instead walks cells nearest-first (by minimum
// distance from the viewport centre to the cell), subdivides any cell
// whose query came back truncated (returned == limit) into its 32
// geohash children, and stops only when every unvisited cell is
// provably farther than the cap-th nearest store already merged —
// which makes the returned set exactly the cap nearest stores in
// bounds (recall 1.0) whenever the fetch budget allows.

export function calcDist(lat1, lon1, lat2, lon2) {
  const R = 6371, d2r = Math.PI / 180;
  const dLat = (lat2 - lat1) * d2r, dLon = (lon2 - lon1) * d2r;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * d2r) * Math.cos(lat2 * d2r) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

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

/* Nearest-first fetch over geohash cells.
   queryCell(cell, limit) → Promise<{storeId: store}> with RTDB
   semantics (orderByChild('geohash') range + limitToFirst).
   Returns { merged, fetched, queries } where merged holds every
   fetched store (caller trims to cap nearest in bounds). */
export async function fetchNearestStores({ queryCell, cells, bounds, cap = 500, perCellLimit = 200, maxFetched = 4000, maxQueries = 220 }) {
  const cLat = (bounds.south + bounds.north) / 2;
  const cLng = (bounds.west + bounds.east) / 2;
  const cellMinDist = cell => {
    const b = geohashCellBounds(cell);
    const la = Math.max(b.south, Math.min(b.north, cLat));
    const ln = Math.max(b.west, Math.min(b.east, cLng));
    return calcDist(cLat, cLng, la, ln);
  };
  const queue = [...new Set(cells)].map(c => ({ cell: c, d: cellMinDist(c) })).sort((a, b) => a.d - b.d);
  const merged = {};
  let fetched = 0, queries = 0;
  // Distance of the cap-th nearest merged store inside bounds
  // (Infinity until cap stores are merged).
  const kthDist = () => {
    const ds = [];
    for (const s of Object.values(merged)) {
      if (s?.location && boundsContain(bounds, s.location.lat, s.location.lng)) ds.push(calcDist(cLat, cLng, s.location.lat, s.location.lng));
    }
    if (ds.length < cap) return Infinity;
    ds.sort((a, b) => a - b);
    return ds[cap - 1];
  };
  const wide = bounds.east - bounds.west >= 360;
  while (queue.length && fetched < maxFetched && queries < maxQueries) {
    const { cell, d } = queue.shift();
    // Every unvisited cell is at least d away; if the cap nearest
    // are all closer, no unvisited cell can change the answer.
    if (d > kthDist()) break;
    queries++;
    const v = await queryCell(cell, perCellLimit).catch(() => ({}));
    const ids = Object.keys(v || {});
    fetched += ids.length;
    Object.assign(merged, v);
    if (ids.length >= perCellLimit && cell.length < 9) {
      // Truncated cell: subdivide and visit children nearest-first.
      const children = [];
      for (const ch of GH32) {
        const cc = cell + ch;
        if (!wide) {
          const cb = geohashCellBounds(cc);
          if (cb.north < bounds.south || cb.south > bounds.north || cb.east < bounds.west || cb.west > bounds.east) continue;
        }
        children.push({ cell: cc, d: cellMinDist(cc) });
      }
      children.sort((a, b) => a.d - b.d);
      for (const ch of children) {
        let i = 0;
        while (i < queue.length && queue[i].d <= ch.d) i++;
        queue.splice(i, 0, ch);
      }
    }
  }
  return { merged, fetched, queries };
}
