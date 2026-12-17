# LanGo v2 — Build Notes (Phase 1)

Built 16 Dec 2026 in `~/workspace/lango-build/v2/` under Lotfi's full delegation
(«انت تحمل ذا الموضوع… انت تجرب وتصحح وتعید», «لك كامل الحرية في التعديل»).
Safeguards honoured: the original `~/workspace/lango-build/original/index.html`
(201,220 bytes, 3,786 lines, md5 `69a575a0a2c0e41fd788f28eb86cb464`) is untouched.
v2 was pushed to GitHub `main` as commit `4e6566c7` after Lotfi's approval.
**Follow-up fix (admin identity):** the first push gated admin on an invented
email-claim constant; this change replaces it with the RTDB
`admins/<uid>` node everywhere (rules + client + demo seed) so no email —
real or invented — identifies the admin in the public repo. See the go-live
step below for granting admin in the console.

Authoritative feature spec: `~/workspace/lango-build/features-gemini.md`
(the pinned Gemini chat). Audit source: `~/workspace/goals/lango-ux-6/hidden_files/lango-audit-list.md`.

## Architecture

Single file → organised modules (same Firebase project `lango-20732012-abe19`,
same RTDB schema + additive nodes, so v1 and v2 can coexist on one database):

| File | Role |
|---|---|
| `index.html` | App shell: splash, customer screen (map + side panel), community, group posts, auth, seller dashboard, pill nav, 20+ bottom sheets, onboarding |
| `css/app.css` | Design system: brand tokens (#EB5B38 / #272A2D / #E6E4DC), light+dark themes, glassmorphism chrome, bottom sheets → centred dialogs ≥768px, print catalog |
| `js/config.js` | Firebase config, cities, tile layers, categories, official groups, constants (POSTS_PAGE 20, VIP_LIMIT 3000, REROUTE_DIST_M 30) |
| `js/state.js` | Shared state + event bus, single filter state, open-hours logic |
| `js/data.js` | Data layer: Firebase RTDB implementation + Demo implementation (`?demo=1`, local seed, never writes to production) |
| `js/map.js` | Leaflet map, pins, geolocation state machine, OSRM navigation (forward-only, auto-reroute >30 m, heading arrow), store-form mini-map |
| `js/stores.js` | Discovery: filters, store list, offers strip, drawer, product detail, favorites, offer alerts |
| `js/compare.js` | Price comparison (incl. cheapest-total = price + travel), basket totals, price watchlist |
| `js/community.js` | Groups flagship: create/join/leave, My/Explore tabs, most-mentioned, posts, comments, share, moderation, badges, pagination |
| `js/seller.js` | Auth (login/register/forgot/strength), dashboard, store/product CRUD, barcode (lazy-loaded), bulk edit, CSV, mentions, requests, analytics, PDF catalog, admin |
| `js/app.js` | Boot, splash, theme, tabs, onboarding + legal disclaimer, ratings modal, settings, product requests, PWA, offline |
| `js/i18n.js` | Complete AR/EN dictionaries (RTL/LTR), Arabic pluralisation, currency formatting |
| `js/ui.js`, `js/utils.js` | Sheet manager (✕/backdrop/Escape/swipe), XSS escaping, toasts, helpers |
| `vendor/` | Self-hosted Leaflet 1.9.4, html5-qrcode 2.3.8, Firebase SDK 10.12.2, Cairo font — no CDN dependency (faster, offline-capable, no watermark tiles) |
| `manifest.webmanifest`, `sw.js`, `icons/` | PWA: installable, precached shell, tile runtime cache → TWA/Capacitor Android path open |
| `firebase-rules.json` | Production RTDB security rules to paste at go-live (see below) |

## Feature parity — original v1 inventory → v2

Every v1 feature is preserved (verified by code inventory + automated flows):

- **Buyer:** cinematic splash (now skippable, ≤1.4 s) ✓ · Leaflet map, store pins
  green/red/selected with labels ✓ · GPS locate + accuracy circle ✓ · header actions
  (seller login, AR/EN, compare, favorites, filters) ✓ · search + filter sheet with
  deep product search over `product_names` ✓ · advanced filters (open, offers,
  delivery, COD, radius, price range) ✓ · store drawer (cover, status manual/auto/24h,
  address, distance, delivery/COD, favorite, WhatsApp/call/navigate, rating, stats,
  product search + category chips, available/out-of-stock split, offer badges,
  hide-price) ✓ · product detail sheet ✓ · price comparison across stores ✓ ·
  favorites (localStorage) ✓ · ratings (stars + comment, one per device, previous
  reviews, average) ✓ · OSRM navigation with HUD + live tracking ✓ · community
  (7 groups, posts, likes, new post with stars + linked store + image, anonymous
  alias) ✓ · onboarding (disclaimer gate + 3 steps) ✓ · offline cache + banner ✓ ·
  AR/EN toggle with dir switch ✓ · bottom tab bar ✓ · toasts + skeletons ✓.
- **Seller:** email/password login + register ✓ · my-stores list ✓ · store CRUD
  (name, address, phone, WhatsApp, category, status modes, hours, delivery/COD,
  cover image compressed to base64, draggable map pin) ✓ · product CRUD (price,
  offer price, description, image upload/URL preview, category, stock, hide-price)
  ✓ · barcode scanner (EAN-13/8, UPC-A/E, Code128/39, QR; manual entry;
  `barcode_index` → Open Food Facts auto-fill; index written on save) ✓ ·
  `product_names` index maintenance ✓ · admin panel gated by the RTDB
  `admins/<uid>` node ✓ (no admin email anywhere in the repo).
- **Data model:** identical RTDB paths (`stores/`, `products/`, `sellers/`,
  `ratings/`, `community/`, `barcode_index/`) + additive nodes v1 ignores:
  `groups/`, `price_history/`, `reports/`, `views/`, `requests/`,
  `sellers/{uid}/profile`, rating `seller_reply`, store `isVip`/`founder`/`suspended`.

## Spec mapping — `features-gemini.md` (authoritative)

| Spec item | Status in v2 |
|---|---|
| Preserve everything in «موجود/مبني» | ✅ parity above |
| Collapsible design system: full-screen map, floating search/filters, floating pill bottom nav, Bottom Sheet drawers, #EB5B38/#272A2D/#E6E4DC, glassmorphism, 0.2–0.3 s micro-interactions, icon-led, few words | ✅ all implemented (floating header + accordion filter sheet, pill nav, bottom sheets, glass chrome, scale(0.95) presses, slide-up sheets) |
| Community groups flagship: anyone creates a group | ✅ create-group form (name, desc, icon, category, city) |
| My Groups / Explore tabs | ✅ |
| Join/joined button, member + post counters | ✅ |
| Groups by category and city («عشاق القهوة في تيارت» seeded in demo) | ✅ |
| Orange publish button, post = text + photo + personal stars + optional shop/product link | ✅ |
| Interactive post cards with GPS + WhatsApp buttons | ✅ |
| Tap post → map flies to shop and opens its drawer | ✅ |
| Like + comments + external share | ✅ comments sheet, Web Share → WhatsApp fallback |
| Shop-owner notification when mentioned | ✅ in-app: seller dashboard «منشورات تذكر محلك» (push via FCM = phase 2) |
| «🏆 أكثر المحلات ذكرًا هذا الأسبوع» | ✅ computed from last-7-days posts |
| Activity badges (مكتشف عروض، خبير أثاث…) | ✅ computed from posting history, shown on posts + account |
| Merchants see posts about their shops and reply officially | ✅ mentions list → open group → comment marked «ردّ رسمي من المحل» |
| Moderation: delete by author / group owner / admin | ✅ posts + comments |
| Pagination 15–20 newest | ✅ 20 per page + «عرض المزيد» |
| P1: price comparison | ✅ + cheapest-total sort (price + round-trip travel, DZD/km configurable) |
| P1: store ratings | ✅ + seller replies |
| P1: offer alerts | ✅ watchlist target-price alerts + new-offer alerts at favorite stores (in-app; push = phase 2) |
| P2: favorites, WhatsApp share, price history, dark mode | ✅ all (share on store/product/comparison/post; price-history sparkline + lowest; dark #272A2D + #EB5B38, light/dark/auto) |
| P3: PDF catalog | ✅ print-optimised catalog (browser → PDF) |
| P3: request a missing product | ✅ buyer form → `requests/` → merchants + admin see it |
| P3: merchant analytics | ✅ product view counts, total views, top product, performance bars |
| VIP first 3,000 shops (isVip/Founder) | ✅ flags, VIP/Founder badges, list-priority boost, admin toggles + VIP counter vs 3,000 |
| Legal disclaimer at first visit, mandatory checkbox | ✅ onboarding step 0 (intermediary only; merchant solely responsible; no misleading content) |
| Admin dashboard real (Gemini claimed done; Lotfi saw nothing; rules lacked Admin UID) | ✅ real dashboard: platform stats, delete any store, suspend/restore (hidden from map+search), VIP/Founder toggles, price reports, product requests. `firebase-rules.json` makes it enforceable server-side — admin = RTDB node `admins/<uid> === true` (`root.child('admins').child(auth.uid).exists() === true`), set only in the Firebase Console; the client reads `admins/<uid>` after sign-in (`Data.isAdmin()` → `S.isAdmin`) and gates the admin UI on it. No email claim and no real email address in the repo or rules |
| Directional GPS navigation: forward-only, off-route rerouting ~30 m, heading tracking; no Google-Maps-link simplification | ✅ progress never goes backwards; >30 m off-route → warn → auto-reroute after 4 s; heading arrow (GPS heading or movement bearing); remaining distance/ETA HUD |
| 3-step onboarding combined with disclaimer | ✅ |
| Rejected: stacked-cards video effect | ✅ not added |
| Launch path: complete features → polish → Android (TWA/AAB) → Play | Phase 1 done; Android packaging = phase 2 (PWA prerequisites in place) |

## Audit fixes applied (from `lango-audit-list.md`)

- Map opens fitted to the stores (v1 opened on Algiers street zoom with all stores
  ~199 km off-screen); zoom controls reachable; min-zoom bounded (no repeated world).
- Store list, counts and stats always visible and live (v1 stuck at «–» /
  «⏳ جاري التحميل...»); correct Arabic plurals («محل واحد متاح / محلان / 6 محلات متاحة»).
- Location state machine: permission requested visibly, denied → banner with
  retry + manual city fallback; distances hidden or marked «≈ تقريبي» when not real
  (v1 showed fallback 199.4 km as fact).
- One filter state shared by header search, panel search and filter sheet (v1's two
  sheets disagreed); active-filter chips with per-chip removal + clear-all; deep
  product search (v1 missed Soummam milk); empty states explain themselves.
- Sheets close reliably (✕, backdrop, Escape, swipe-down); closed sheets never block
  clicks; drawer no longer traps the user (v1 needed reload).
- Store view shows address, phone, hours, rating; call/WhatsApp/navigate/rate all work.
- Auth: show/hide password, forgot-password, strength meter, optional owner/store/
  phone fields, busy states, «what happens next» note (all missing in v1).
- Back arrows point correctly in RTL (v1 pointed left in Arabic).
- Complete EN translation (v1 left counts/nav/prices/categories Arabic);
  consistent category naming.
- Settings/About exists (language, theme, travel cost, clear cache, about + disclaimer).
- Desktop: side panel beside the map, centred dialogs (v1 stretched full-width with
  whitespace); mobile: bottom-sheet list.
- Favorites give visible feedback (heart fill, badge, toast); splash skippable.
- Security: all user data HTML-escaped (v1 injected via innerHTML — stored XSS);
  image URLs allowlisted; suspended stores hidden everywhere.
- Audit §3/§4 ideas built in: cheapest-total cost, basket comparison, «أكبر تخفيضات
  اليوم», price-trust tags («سعر من التاجر» + last updated), price history + lowest,
  watchlist alerts, shareable comparisons, «متوفر أيضًا في», wrong-price reports,
  seller «يحتاج انتباهك» dashboard, quick inline price edit, bulk price/stock,
  CSV export, seller replies to reviews, map layer switcher (streets/satellite).

## Design references (as Lotfi asked: grounded in established sources)

- **Refactoring UI** (Wathan & Schoger): spacing scale, visual hierarchy via size/
  weight/colour, constrained palette, shadows for elevation — applied to cards,
  sheets, pill nav.
- **Don't Make Me Think** (Krug): self-evident navigation, obvious clickables,
  scannable pages — icon-led chrome, one primary action per sheet, clear empty states.
- **Material Design 3** (Google): bottom sheets, navigation bar, chips, tonal
  surfaces, touch targets ≥44 px, state layers — mobile interaction model.
- **web.dev PWA guidance**: installability (manifest name/icons 192+512/maskable,
  `display: standalone`), service-worker strategies (precached shell,
  stale-while-revalidate tiles), offline UX.
- **MDN**: Geolocation API state handling, Web Share API with fallback, `dir`/`lang`
  i18n, print CSS for the PDF catalog.

## Tests (automated, puppeteer-core + Chrome, `?demo=1` local dataset)

**37/37 passed.** Flows verified: splash → customer screen; map tiles + 6 pins;
store-count grammar; store list (6 cards, VIP badge); drawer (phone + hours);
product detail with price history; Escape closes sheets; favorite toggle;
deep search «حليب»; comparison «قهوة» (2 stores, cheapest highlighted, total-cost
sort); basket totals; groups render (official + custom) + most-mentioned;
group posts with GPS button; comments load + add; new post appears; group created
+ My Groups tab; seller login (`demo@lango.app`/`demo1234`) → inventory,
mentions, analytics; add product; EN toggle (dir=ltr, labels switch); dark mode;
manifest fetchable; service worker registered; desktop side panel; zero page errors.

**Live-data smoke:** production RTDB (5 real stores: Dirasa, عجلات ارزو, دجاج, Bead,
New) fetched via REST and rendered through the app's cache path — real names,
pins and counts verified. The sandbox proxy blocks Firebase WebSockets, so the
live transport itself could not connect here; the app code path is identical to
v1's proven connection (same project, same SDK version, now self-hosted).
No writes were made to production; all write tests ran in demo mode.

Screenshots: `screenshots/` — phone (390×844): home map, store list, drawer,
product, search, comparison, basket, community, group posts, seller dashboard,
dark+EN; desktop (1440×900): home with side panel, drawer dialog; live smoke.

## Phase 2 (next, in order)

1. **Go-live prep (needs Lotfi's approval):** paste `firebase-rules.json` into
   Firebase Console → RTDB → Rules; **then grant yourself admin in the RTDB
   console:** Realtime Database → Data → add node `admins` → child
   `<your-uid>: true` (your UID is in Firebase Console → Authentication →
   Users). The `admins` node is client-write-locked (`.write: false`), so only
   the console can change it; until this node exists nobody has admin access.
   Then deploy v2 to GitHub Pages (replace
   `index.html`, add `css/ js/ vendor/ icons/ manifest.webmanifest sw.js`);
   keep v1 file as rollback (`index-v1.html`).
2. **Firebase AI Logic shelf-photo extraction** (per `lango-ai-plan.pdf`):
   Firebase AI Logic + App Check — never a Gemini key in browser code; merchant
   photographs a shelf → products/prices extracted → merchant confirms; fine-tune
   after ~5,000 corrected examples.
3. **Android packaging:** TWA (Bubblewrap) from the PWA → AAB → Google Play
   ($25 developer account, international payment card needed in Algeria);
   Capacitor fallback if native plugins are needed.
4. **Push notifications (FCM):** price-drop + new-offer + shop-mentioned alerts
   (in-app versions already work).
5. **Pin clustering** for dense areas; **photo uploads to Firebase Storage**
   when base64 volume grows; **monetisation** (targeted ad slots + paid VIP
   memberships) once traction exists.
6. **Microsoft path** (after traction + company registration): Imagine Cup 2027
   Student Startup (deadline 28 Feb 2027), Microsoft for Startups credits.

## How to preview

```
cd ~/workspace/lango-build/v2 && python3 -m http.server 8734
# open http://localhost:8734/?demo=1   (safe local demo data)
# open http://localhost:8734/          (live production data, read/write)
```
Demo seller login: `demo@lango.app` / `demo1234`.

## Round 2 — live-feedback fixes + Phase 2 (16 Dec 2026 evening)

Tests: 62/62 (test-tools/test-v2.mjs), zero page errors. FPS (headless rAF):
map-fly 50.6→58.7 fps (p95 49.9→16.8 ms, jank 26→4); zoom 57.2→59.3 (jank 8→2);
sheet/tab 60 fps before and after.

1. Tiles blank at high zoom: Esri World Street Map coverage ends ~z17 outside
   select cities (verified via service metadata + tile probes at Tiaret; z20 =
   blank no-data tile). Fix: maxNativeZoom 17 (streets) / 18 (satellite),
   map maxZoom 20, one-shot tileerror → OSM fallback. Leaflet upscales.
2. Route lag: per-tick full polyline rebuilds + O(n) rescan + panTo animation
   every tick + icon rebuilds + dense geometry. Fix: Douglas–Peucker (~5 m),
   precomputed cumulative distances, polyline updates only on segment advance,
   pan only outside central viewport, DOM heading rotation, <4 m tick skip,
   reroute debounce (2 fixes + accuracy ≤50 m + 12 s), 12 s fetch timeout,
   steps=false. Pin clustering added (<z14 or >8 stores, 72 px grid).
3. Basket: Arabic-aware name normalization + dedupe of saved duplicates;
   product sheet add-button morphs into − qty + stepper; basket lines show
   unit price × qty; removal (qty 0 or 🗑) shows «تراجع» undo toast.
4. Disclaimer tone: repeated liability phrasing removed everywhere; About is
   product-focused with one neutral line; first-visit terms keep the mandatory
   checkbox, stated once.
5. Filters: one search (header), one filter sheet; panel/drawer duplicates
   removed; active chips + one labeled «الفلاتر» button. No option lost.
6. IA: header decluttered (favorites → Account menu), dead settings gear wired,
   Settings gains Location / Notifications (offer-alerts toggle) / Account rows,
   40–44 px touch targets, product-sheet title = store name, consistent cards.
7. Smoothness: transform/opacity-only transitions, will-change, transform
   skeleton shimmer, aspect-ratio image boxes, press scale feedback,
   reduced-motion respect, pull-to-refresh, sheet drag from head + snap-back,
   product image carousel, animated store counter, rich card thumbs.
8. Logo: original v1 mark restored exactly (blue circle + white thumbs-up,
   orange "LanGo" Cairo 900, orange splash); PWA icons + favicon regenerated
   from the original splash composition (shape unchanged, padding only).
9. AI shelf extraction (Phase 2): js/ai-extract.js — demo mock (5 rows),
   live via Firebase AI Logic + App Check (no browser API key); editable
   review table → save through Data.saveProduct; corrections → ai_corrections.
   Console: AI Logic (Gemini API) enabled; App Check registered with
   reCAPTCHA Enterprise (Fraud Defense — Classic v3 deprecated), site key
   in AI_APPCHECK_SITE_KEY (js/config.js), provider
   ReCaptchaEnterpriseProvider; republish firebase-rules.json
   (ai_corrections node added).
10. Barcode upgrade: html5-qrcode replaced by @zxing/library 0.21.3
    (vendor/zxing.min.js, TRY_HARDER, EAN-13/8, UPC-A/E, Code128/39, ITF, QR,
    DataMatrix; inverted retry). Lookup chain: local barcode_index → Open Food
    Facts → Open Products Facts → UPCitemdb (trial is 429/CORS-blocked —
    best-effort only). Not-found → «أضفه يدويًا» prefilled; torch; recent scans;
    photo decode. 7/7 decode tests incl. rotated/low-contrast/small.
    Algerian 619 products are largely absent from OFF — local index grows via
    seller saves. Demo seed barcode checksum fixed (…0015 → …0011).
11. POS import: CSV + XLSX (read-excel-file 5.8.8, 39 KB vendored), AR/FR/EN
    header auto-mapping + manual mapping step, validation preview, dedupe
    update/skip, bulk save + barcode_index. Rapid laser-scan mode
    (keyboard-wedge, beep/vibrate, pending price card). First-login wizard
    (4 paths, skippable, re-openable from Settings «استيراد المنتجات»).
12. Taxonomy (all commerce): 17 categories with subcategories — food, clothing,
    beauty, pharmacy, electronics, appliances, furniture, home, cars, building,
    sports, kids, books, pets, services, general, other (+ custom). Store
    category + subcategory + «أخرى» custom at registration; category-aware
    product specs (cars: year/mileage/fuel/transmission; appliances:
    brand/warranty/energy; electronics: brand/warranty; furniture:
    material/dimensions; clothing: brand/size; building: brand/unit);
    subcategory filter chips; community groups aligned (cars/appliances/
    building/services/sports added). Demo seed +2 stores (appliances, cars).

Languages es/hi/zh: PARKED per Lotfi («ذو فيما بعد») — next stage after publish.

Round 5 (17 Dec 2026, live-verification fixes; SW lango-v2.1.3; tests 127/127):
13. AI App Check diagnostics: token prefetch (getToken standard, 3 attempts
    backoff) before the first model call; token modes standard → limited-use;
    stage-tagged errors (appcheck-token / model-call / sdk-load) and the UI
    تفاصيل line ALWAYS renders stage + SDK code + HTTP status + message.
    If live extraction still fails, the detail line names the exact stage —
    check App Check metrics (invalid requests) + Enterprise key domains.
14. Group delete: «حذف المجموعة» in the edit form for owner/admin (confirm;
    removes groups/$gid + community/$gid). Guest-create timing: ensureAuth
    awaits a forced ID-token refresh + auth-state settle, createGroup awaits
    the group write before members, and PERMISSION_DENIED retries once after
    token refresh (post-sign-out connection re-auth lag).
15. Tab swipe: Pointer Events for mouse/pen drags (capture, selection
    suppressed while dragging, interactive controls excluded, map edge rule
    kept), wrap-around unchanged.
16. Image editor: overlay opens IMMEDIATELY on pick (loading state), decode
    chain createImageBitmap(orientation) → createImageBitmap → Image; decode
    failure keeps the overlay with an error state («بدون قص»/cancel) — never
    a silent fall-through to auto-processing.
