# LanGo — Capacity Report (17 Dec 2026)

Load test of the LanGo v2 architecture (Firebase RTDB + viewport loading +
grid clustering) at Lotfi's request. Three layers of evidence:

1. **Lotfi's scenario** (30 Tiaret stores + 1 Madrid) run in the local harness,
   then **created live in production** with photos and verified.
2. **Scale simulation** (1k / 5k / 20k stores, 20 products each) against a mock
   RTDB implementing the app's exact query semantics (geohash prefix +
   `limitToFirst` + legacy lat-band query).
3. **Browser rendering measurements** (clustering, list, image pipeline) in
   headless Chromium, mobile viewport 390×844.

Measured numbers are labelled *measured*; projections are labelled *estimate*.

---

## 1. Lotfi's scenario — local harness (27/27 checks passed)

30 stores in one Tiaret neighbourhood (8–15 products each), shared products at
different prices («قهوة فاكتو 250غ» in 12 stores, 380–520 DZD; «زيت عافية 5ل»
in 8; headphones in 5), 1 Madrid store with EUR products + shared olive oil.

- **Initial load fetches only the 30 local stores** — Madrid absent from
  payload (request-log proof). Payload 19,948 B text-only, 20 geohash cells.
- **Clustering:** z14 → 8 count bubbles (28 stores) + 2 pins; tap zooms
  z14→z16 splitting to 30 individual pins in 913 ms; z18 individual photo pins.
- **Counts:** «30 محلًا في هذه المنطقة» in Tiaret, «محل واحد في هذه المنطقة»
  in Madrid.
- **Comparison:** «قهوة فاكتو» → 12 sellers sorted 380–508 DZD, cheapest badge
  on the 380 store. Split basket 1,625 + 64 travel = 1,689 vs best single
  store 1,743 (correct stores chosen).
- **Viewport isolation:** pan to Madrid fetches only the Madrid store (587 B);
  pan back within the 45 s cell TTL → 0 refetch (cache hit).
- **Search widening:** from Tiaret, «تورون» finds the Madrid-only product via
  `product_index`; shared-product search ranks all sellers.
- **Stores list:** 30 cards, scroll p95 frame 16.7 ms, nearest/rated sort
  correct (sort applies on «تطبيق» tap — by design).
- **Time to first pins:** 2,360 ms (local harness).
- **Currency finding:** Madrid olive oil priced 6 (EUR) ranked #1 "cheapest"
  against 891–1,050 DZD — the app has no per-store currency, so cross-border
  comparisons are wrong. Fix: currency field per store + conversion or
  same-currency grouping.

Screenshots: `screenshots/capacity-cluster-z14.png`, `capacity-cluster-split.png`,
`capacity-pins-z18.png`, `capacity-compare-coffee.png`, `capacity-basket-split.png`,
`capacity-madrid.png`, `capacity-search-madrid.png`, `capacity-compare-oliveoil-eur.png`.

## 2. The 31 stores live in production

Created 17 Dec 2026 ~20:20 via anonymous auth + REST, exactly in the app's
schema (stores, products, `product_index` incl. suffix entries,
`barcode_index`, `price_history`, ratings, `sellers/<uid>/stores`). Owner is a
dedicated anonymous uid (not Lotfi's account). 215 products, 585 index
entries, 8 barcodes, stock photos (covers 1000 px, products 700 px).
**Manifest for one-go removal:** `~/workspace/lango-build/test-stores-2026-12-17.json`
(every store/product/index ID + uid + baseline store list).

**Live verification (production):**

- REST with the app's exact queries: Tiaret z13 → our 30 stores returned,
  Madrid absent; Madrid z13 → Madrid store; `product_index` «خامون» → Madrid
  jamón. **4/4 passed.** Tiaret z13 payload measured live: **9.23 MB**
  (geohash 4.54 MB + legacy lat-band 4.69 MB) for 37 stores — covers dominate.
- UI verified against a byte-identical mirror of the production records
  (this VM's Chromium cannot egress through the proxy, so the live page itself
  could not be driven from here; transport proof above is against production
  directly): cluster bubbles sum 31 (30 test + 1 baseline in view), count
  «31 محلًا في هذه المنطقة», cluster tap z14→z16, comparison «قهوة فاكتو» →
  14 sellers (our 12 + baseline stores at 320 DZD), sorted, cheapest badge
  correct; «خامون» search from Tiaret finds Madrid; Madrid pan →
  «محل واحد في هذه المنطقة». **9/9 passed.**
  Screenshots: `screenshots/live-cluster.png`, `live-cluster-split.png`,
  `live-compare-coffee.png`, `live-search-khamon.png`, `live-madrid.png`
  (map tiles blank in these shots — tile CDN unreachable from this VM; tiles
  load on real devices).
- Note: the 7 pre-round-17 baseline stores have no `geohash` yet (backfill
  runs on owner login), so today they are found only via the legacy lat-band
  query. The legacy query cannot be dropped until backfill is complete.

## 3. Scale simulation — viewport loading (mock RTDB, app semantics)

Datasets: dense Tiaret-like cluster (60%) + 5 world cities, 20 products/store.
Viewport = 390×844, padded +30%, cap 500, per-cell `limitToFirst` as in code.

| Scale | Viewport | Queries | Fetched | Returned | Payload (text) | Legacy share |
|---|---|---|---|---|---|---|
| 1,000 | Tiaret z13 | 37 | 500 | 500 | 500.0 KB | 71% |
| 5,000 | Tiaret z13 | 37 | 700 | 500 | 500.1 KB | 71% |
| 20,000 | Tiaret z13 | 37 | 700 | 500 | 500.1 KB | 71% |
| 20,000 | Tiaret z10 | 13 | 580 | 500 | 499.6 KB | 72% |
| 20,000 | world z5 | 4 | 120 | 120 | 120.5 KB | 100% (legacy only) |
| 20,000 | Madrid z13 | 37 | 500 | 500 | 500.0 KB | 71% |

- **Payload is capped at ~500 KB text-only** (500 stores × ~1 KB) regardless of
  total scale — viewport loading works as designed for *bytes*.
- **With base64 covers it explodes:** 60 KB JPEG covers (80 K chars) →
  **41.5 MB per cold viewport**; app-typical covers (measured 203 KB JPEG →
  277 K chars, §5) → **~125 MB per 500-store viewport** (*estimate* from
  measured per-store payload 250 KB live).
- **Correctness collapses at density** (*measured*): recall of the true
  nearest-500 stores = **1.0 @1k → 0.12 @5k → 0.0 @20k**. Cause: per-cell
  `limitToFirst` truncates lexicographically by push-ID inside each cell, and
  the legacy query returns the southernmost 500 — at high density the viewport
  systematically hides the nearest stores.
- **Pan session** (*measured*, 20k): cold 500 KB → 1.5 km pan 357 KB (legacy
  query re-runs; geohash cells mostly cached) → cache hit 0 B → after 46 s
  TTL expiry 500 KB again. The legacy query is 71% of every payload and never
  caches.
- **Search widening @100k products** (*measured* on mock): ~0.5 ms server-side,
  ~16 KB payload for 50 hits — but recall@50 ≈ **1.3%** for common terms
  (alphabetical first-50 by `name_lc`); rare terms are exact. Acceptable now,
  needs pagination/merge later.
- **Side loads per viewport:** ratings 1 query/store + price confirmations
  1 query/store (≤500 + ≤500 requests), products for ≤80 stores (350 KB text
  for 80×20). Request count, not bytes, is the cost here.

Record sizes (*measured*): store 694 B text-only; product 214 B; index entry
134 B (~2.7 entries/product); 20 products 4,469 B; 5 ratings 181 B.

## 4. Browser rendering (*measured*, headless Chromium)

| Test | Result |
|---|---|
| Clustering render, 500 pins | 3.5 ms, 35 bubbles + 3 pins, pan/zoom frame p95 16.8 ms |
| Clustering render, 2,000 pins | 8.7 ms, frame p95 133 ms |
| Clustering render, 10,000 pins | 24.7 ms, 40 bubbles (sum 10,000), frame p50 2,133 ms |
| Cluster tap → zoom | 51 ms @500 · 340 ms @2k · 1,292 ms @10k |
| Stores list, 500 cards | render 205 ms, 14,837 DOM nodes, scroll p95 16.8 ms, heap 13 MB |
| First pins, 500-store viewport (demo path) | 4,234 ms (cards 5,495 ms) |

Interpretation: **grid clustering itself is cheap** (25 ms @10k). The frame
collapse at 2k–10k comes from the **stores list rendering every accumulated
viewport store as a card** (10k stores → 222,586 DOM nodes). In production the
500/viewport load cap keeps this bounded, but `S.stores` accumulates across
pans, so a dense city can exceed it. At the realistic 500-card level the list
is smooth (content-visibility works). Screenshot: `screenshots/capacity-10k-pins.png`,
`capacity-list-500.png`.

## 5. Image pipeline (*measured* through `processImageFile`)

- Real photo (grocery stock): 232 KB in → 1200×800, **203 KB JPEG = 277 K
  base64 chars** stored inline.
- Worst case (noise): 584 KB JPEG = 798 K chars (under the 900 K step-down cap).
- **localStorage cache ceiling: ~30 stores with covers** — the offline cache
  (`lango_cache_v2`) silently stops fitting beyond that; cache write failures
  are swallowed by design, so the app just loses its warm start.

## 6. Capacity ceiling (Firebase, Dec 2026 pricing)

Spark (free): RTDB **1 GB stored, 10 GB/month downloaded, 100 simultaneous
connections**. Blaze keeps the free quotas, then RTDB **$5/GB stored,
$1/GB downloaded**, 200k connections/db. Cloud Storage is Blaze-only since
3 Feb 2026: new buckets 5 GB-months + 100 GB/month free, then ~$0.02/GB-month
stored, $0.12/GB egress.

**(a) Stores that fit in 1 GB** (*estimate* from measured record sizes,
20 products/store):

| Profile | Per store | Stores in 1 GB |
|---|---|---|
| Text only | ~15 KB | **~68,000** |
| + cover (app-typical 277 K chars) | ~292 KB | **~3,500** |
| + cover + 30% product images | ~1.95 MB | **~525** |
| + cover + all product images | ~5.8 MB | **~175** |
| Current live test stores (measured 9.53 MB / 31) | ~307 KB | **~3,300** |

Production today: 38 stores ≈ 10 MB → ~1% of Spark storage.

**(b) Download → users/month on Spark** (*estimate*): a session today
(37-store Tiaret) ≈ 12 MB (9.2 MB cold viewport measured live + pans + store
opens) → **~830 sessions/month**. At 500-store density a session ≈ 130 MB →
**~77 sessions/month**. The 10 GB quota is the first wall.

**(c) Concurrency:** 100 simultaneous connections = **~100 concurrent users**
hard ceiling on Spark, independent of bytes.

**(d) What breaks first:** download quota (images inline) → connections →
storage. Blaze at 10,000 MAU (*estimate*, 80k sessions/month):
**before fixes ≈ $10,400/month** (10.4 TB RTDB download at $1/GB);
**after fixes ≈ $200/month** (text RTDB ~$70 + Storage image egress ~$132).
At 1,000 MAU after fixes: ~$0–15/month (near free quotas).

**External quotas (not load-tested):** AI shelf extraction free chain ≈
15,400–15,920 extractions/day (gemini-3.5-flash-lite 500/d → 3.1-flash-lite
500/d → gemma-4-31b-it 14,400/d → 3.8-flash 20/d → 2.5-flash-lite 500/d;
Gemma live acceptance still unconfirmed). Barcode: Open Food/Products/Beauty
Facts free; UPCitemdb trial best-effort (429/CORS).

## 7. Bottlenecks — ranked, with fixes

1. **Inline base64 images in RTDB** — *measured* 250 KB/store payload,
   ~125 MB per dense viewport, cache dead at ~30 stores, Spark download gone
   in ~77 dense sessions. **Fix:** Firebase Storage (Blaze) with URL-only
   records + 400 px thumbnails; RTDB records back to ~700 B. Payload ÷250,
   Blaze cost ÷50. *Highest impact by far.*
2. **Viewport correctness at density** — *measured* nearest-500 recall
   1.0 → 0.12 → 0.0 (1k/5k/20k); legacy query = 71% of payload and returns
   southernmost-500. **Fix:** complete geohash backfill (one-time admin pass),
   drop the legacy query (−71% bytes), use finer cells (p6/p7) with
   nearest-cell-first fetching at high zoom; later, server-side geo query.
3. **List DOM growth** — *measured* 500 cards fine (205 ms, p95 16.8 ms) but
   2k accumulated stores → pan p95 133 ms, 10k → 2.1 s frames / 222k nodes.
   **Fix:** render first ~100 cards + load-more (or virtualize), evict
   `S.stores` outside recent viewports, debounce list render during pan.

Also worth fixing soon: per-store currency (Madrid €6 olive oil currently
beats 891 DZD); ratings/confirmations fan-out (≤1,000 requests/viewport —
denormalize average rating onto the store record); search recall@50 for
common terms (paginate the prefix query).

## 8. Method & limitations

Mock RTDB implements the app's query semantics in memory (geohash prefix,
`limitToFirst`, legacy lat-band, product_index prefix) — byte counts are exact
for the modelled records; real RTDB adds per-query overhead and gzip on REST
(negligible for base64 JPEG). Browser numbers are headless Chromium with
SwiftShader on this VM — a mid-range Android will differ, but the *shape*
(clustering cheap, list DOM expensive) is architectural. Live UI verification
used a mirror of production records (VM Chromium cannot egress); production
transport was verified directly via REST. Test harnesses:
`test-tools/capacity/` (`scenario-test.mjs`, `scale-node.mjs`,
`scale-browser.mjs`, `write-live.mjs`, `verify-live.mjs`, `mirror-verify.mjs`)
with JSON results alongside.
