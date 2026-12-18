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

Round 15 (17 Dec 2026, micro-fix from round-14 live verification; SW lango-v2.2.4):
17. Active nav icon hidden: the filled nav SVGs carried the `hidden`
    attribute, and the global `[hidden]{display:none!important}` rule
    beat `.pill-btn.active .ic-filled{display:block}` — the active tab
    showed an empty orange pill. Fix: `hidden` removed from the four
    filled SVGs; filled symbols no longer hardcode fill/stroke
    presentation attributes; active glyph = fill+stroke currentColor
    (stroke-width 1.3) in --on-primary on a --primary-d pill (white
    glyph ≈4.6:1, up from 3.45:1 on flat --primary). Inactive
    contrast unchanged (measured 8.83:1). Verified per tab with
    pixel sampling + composite `screenshots/phone-bottomnav-active.png`
    (account tab opens a sheet, so its active styling was verified by
    direct class application).
18. Toast hidden behind sheets: toast layering made explicit —
    z-index 1900 (above sheets 610, dialogs 1500, image editor 900;
    below barcode scanner 2000, onboarding 3000, splash 5000).
    Positioning is footer-aware in JS (`positionToast` in utils.js):
    while a sheet is open the toast sits 12px above the sheet's
    action zone (sticky `.sheet-actions` top, else the highest
    visible primary button — the group form's submit is in-flow),
    repositioned on sheet open/close/expand/scroll. A first fixed
    96px CSS lift covered the group form's submit button and broke
    r4 edit-group save; the measured anchor fixed it. Verified:
    favourite toast over the open store drawer is topmost
    (elementFromPoint), overlaps the sheet, clears the footer zone,
    auto-dismisses in ~2.1s (`screenshots/phone-toast-over-sheet.png`);
    edit-group save works with the toast lifecycle active.
    Regression test: `test-tools/test-r15.mjs` (18/18).

Round 16 (17 Dec 2026, live-verification toast failure; SW lango-v2.2.5):
19. Store-drawer favourite toast "not rendered" live: root cause was
    NOT stacking (toast is body-level, z 1900 > sheet 610; r14 CSS
    had z 4000 — stale cache ruled out). The favourite toast's
    2000ms duration expired before the live agent's screenshot /
    interaction landed; after dismissal elementFromPoint at the
    invisible toast's centre returns the product card beneath
    («something covers it»), and hideToast never cleared the
    message, so the role=status text lingered >8s. Reproduced
    exactly in `test-tools/diag-r16.mjs` (post-dismiss state:
    topEl=BUTTON.prod-card, text still set). Fixes in utils.js:
    toast durations perceptible (favourite 2000→3400ms; default
    2800→3200; sub-3s callers raised to 3000; armToast clamps to
    ≤4000ms), hideToast clears textContent + toast-success after
    the 320ms fade with a generation guard (a replacement toast is
    never wiped), toast node portaled to end of <body> on every
    arm, positionToast top cap 64→120px (no longer parks under the
    header chrome). Verified in the exact live scenario (EN,
    540×1170, real tap): toast topmost over the drawer at +0.4s
    AND +2.5s (old failure point), dismisses 3546ms, text cleared,
    rapid re-toast survives the prior clear
    (`screenshots/phone-toast-store-drawer.png`); group-form
    submit regression re-run green. Tests: r16 10/10, r15 18/18,
    browser 243/243, AI 105/105, barcode 22/22 + 14/14.

Round 17 (17 Dec 2026, Lotfi live-test: map freedom, Stores-page
usability, dense-city clustering, viewport loading, scanner
single-shot; SW lango-v2.2.6):
20. Map world freedom: maxBounds = world ([-85,-180],[85,180],
    viscosity 1.0 so panning stops cleanly at the poles instead of
    rubber-banding), minZoom 2, worldCopyJump, tiles noWrap:false
    with wrapped-coordinate normalisation in the retry/fallback
    path (wrapped tiles kept their x ≥ 2^z and 404'd). Initial
    view still frames the loaded region's stores. Regression found
    + fixed while testing: fitStores set fittedOnce AFTER
    fitBounds, whose synchronous moveend re-entered renderPins →
    auto-fit → stack overflow; flag now set before fitting.
21. Stores-page usability: map-only chrome (FABs, layers pop,
    zoom/scale, attribution pill, loading pill, nav HUD) hides on
    the Stores tab under 1024px (body[data-tab]) and whenever any
    sheet is open (body.sheet-open) — it can never float over
    cards. The list gets a flex ::after spacer of nav height +
    safe-area + 16px (padding alone is clipped from flex scroll
    overflow — the half-hidden «3.0 (1)» defect), so the last card
    scrolls fully clear of the floating nav. Store cards drop the
    cramped side column: distance + walking time now sit on one
    icon-led .store-route line that wraps cleanly at 320px.
    Discount prices: current price prominent, old price muted +
    struck in the same flex row, both <bdi>-isolated («60 د.ج» no
    longer garbles). Filters button ≥44px; panel spacing raised.
22. Marker clustering (grid-based, recomputed on moveend/zoomend/
    filter change — no per-frame cost): 64px screen cells below
    z16 collapse nearby pins into brand count bubbles (accent
    gradient, white count, size 40→64px by member count); at ≥z16
    28px cells keep individual photo pins except near-identical
    coordinates. Tap a cluster → flyToBounds of its members
    (padded for header/nav); at max zoom or <25m spread it
    spiderfies: pins fan out on a circle with dashed leader lines,
    tap map / zoom change collapses. Clustering respects active
    filters/search (only visible stores cluster; counts recompute
    on change); the selected/navigation store is always pinned
    individually. Verified with a 200-store one-block fixture
    incl. 5 identical coordinates.
23. Viewport-based loading («ما نخلي لودينغ لكامل المحلات
    بالعالم»): the app no longer subscribes to the whole stores
    tree. Each store carries geohash(9) (written on every save);
    the map viewport (bounds + 30% padding) maps to ≤64 geohash
    prefix cells (precision by span); per cell one bounded query
    (orderByChild('geohash') range, per-cell limit) plus ONE
    lat-band query (orderByChild('location/lat')) as the legacy
    fallback for stores saved before geohashes existed — results
    are merged, lng-filtered, and capped at 500 nearest. Loads
    are debounced 350ms after moveend/zoomend, fetch only cells
    not yet loaded, and cache per session (panning back never
    refetches). Products stay per-store on demand (drawer, ≤80
    viewport stores warmed for offers/search); no global product
    fetch remains. Search: substring over loaded stores first,
    then widened server-side via product_index (name_lc prefix
    ranges; each product also gets ≤3 suffix-token entries so any
    name word prefix-matches within RTDB limits) — matching
    stores outside the region are fetched by id (≤24) and join
    the results. Counts are viewport-scoped («…في هذه المنطقة» /
    "…in this area"); an empty region auto-expands once per
    centre. Admin store list is key-paginated (100/page, «تحميل
    المزيد»), stats use a bounded distinct-pid index count.
    RULES: firebase-rules.json gains product_index (public read,
    owner/admin write, indexOn name_lc+storeId) and stores
    indexOn [geohash, location/lat, owner] — republish in the
    Firebase console for project lango-20732012-abe19. Until then
    geohash queries still work (RTDB serves unindexed queries
    with a warning) and index writes are best-effort.
24. Scanner single-shot: after a decode the loop HOLDS — the same
    code is ignored for the rest of the session (light full-frame
    ticks watch only for a DIFFERENT code, which fires at once)
    until «مسح آخر»/resume; identical decodes are also debounced
    3s, and rapid-scan dedupes code+Enter within 2s with a «تمت
    إضافته» note. The result state is explicit: found card (image
    or icon, name, source, code, [إضافة هذا المنتج][مسح آخر],
    no-image hint keeping the merchant-photo path) or not-found
    card (big mono code, [أضفه يدويًا] prefilled, [مسح آخر]);
    manual saves write barcode_index and confirm «سيتعرف عليه
    المسح في المرة القادمة». Lookup chain: local index → Open
    Food Facts → Open Products Facts (electronics) → Open Beauty
    Facts (cosmetics, new) → UPCitemdb (best-effort; every
    attempt's outcome logged to console as [LanGo barcode]).
    Electronics/beauty keyword sets widened (headphones, earbuds,
    سماعات, عطر…). Verified: 5s hold = exactly 1 lookup, resume
    fires again, different code fires, mocked OPF headphones hit
    prefills the form as electronics, not-found → manual add →
    rescan finds it locally.

Round 18 (17 Dec 2026, live-verification micro-fix; SW lango-v2.2.7):
25. Map control overlap: the Leaflet zoom stack (bottomright) and the
    layers/locate FAB column (.map-controls) shared the same bottom
    offset (nav-h + 112px) on the same edge, so the FABs covered the
    zoom-out button. Fix: one column on the inline-end edge — zoom
    stack at the base (bottom: nav-h + 112px, above the install
    banner), FABs 8px above it (bottom: nav-h + 112px + --map-zoom-h
    + 8px). The zoom control is restyled to the app surface with
    44×44px targets (stack height --map-zoom-h:90px) and pulled onto
    the inline-end edge so RTL/LTR mirror together; layers popover
    re-anchored to the raised FAB column; during navigation the whole
    column lifts 8px to clear the HUD. Verified by
    test-tools/test-r18.mjs (62/62): 320–1920px × RTL/LTR, pairwise
    non-overlap, gap = 8px, elementFromPoint hits every centre,
    centre clicks zoom in/out, popover clears the column
    (screenshots phone-map-controls-ar/en.png,
    desktop-map-controls.png).

Round 19 (17 Dec 2026, capacity + live-feedback fixes; SW lango-v2.2.8):
26. Initial view / empty viewport: first load widens (expand 2, then 6)
    and, when the first view is sparse (<6 in raw bounds) but a dense
    cluster sits nearby, refits once to frame that cluster — the map
    never opens near-empty while dozens of stores wait just outside
    (Lotfi: stores «disappeared» NE of the test neighbourhood). Empty
    viewport shows a tappable chip «لا محلات في هذه المنطقة — اعرض
    أقرب منطقة فيها محلات» flying to the nearest cluster; emptiness is
    judged on RAW map bounds, not the padded fetch bounds.
27. Geohash backfill + cheap legacy: legacy stores are now found via
    orderByChild('geohash').endBefore(false) (verified live: returns
    exactly the 7 legacy stores) instead of the lat-band query that
    carried 71% of payload. Admin «إكمال بيانات المواقع» backfills
    geohash(9), photo split, currency defaults, testStore marks,
    seniority ranks + rank claims, one grandfathered legacy featured
offer per eligible store (lastOfferAt stamped from that offer), and
group-member migration for all
    stores (admin rule permits). Owners also self-backfill on seller
    load (ownerMaintenance).
28. Nearest-500 recall: js/geo-fetch.js fetchNearestStores walks cells
    nearest-first (min-distance to viewport centre), subdivides
    truncated cells into 32 children (max precision 9), and stops when
    unvisited cells cannot beat the cap-th nearest distance. RTDB-mock
    sims: recall 1.000 at 1k/5k/20k stores (fetched ≤2,625 of a 4,000
    budget, ≤86 queries) — was 1.0 → 0.12 → 0.0.
29. List pagination + eviction: Stores list renders ≤100 cards +
    «عرض المزيد» (budget resets on filter/search/viewport signature
    change); stores >50km from the viewport centre are evicted from
    memory (favourites, selected, drawer, search extras, watchlist and
    own stores protected; skipped during search). Cards use
    content-visibility:auto.
30. Photo split (lag fix short of Storage): store records keep
    photoThumb (≤128px JPEG, ≤12KB target) + photoRef; full photos in
    photos/<sid> {full, thumb}; product fulls in photos/products/<pid>,
    products keep image_thumb + image_ref. Full fetched on drawer /
    product open (memory + SW runtime cache, stale-while-revalidate).
    All save paths write split form; legacy inline photos still render
    (fallback); writes degrade to inline if the photos node is denied
    pre-rules-republish. Measured on the 37-store live mirror:
    viewport payload 6,613KB → 208KB (÷32, target <600KB met);
    pan/zoom frames at 4× CPU throttle in headless swiftshader:
    round-18 baseline p50 50.0ms / p95 50.1ms → p50 16.7ms / p95
    33.3ms (software tile compositing bounds p95 in headless; the
    base64 decode/parse cost that dominated on the A24 is gone —
    re-running round-19 code with inline photos already holds p95
    33.4ms thanks to pin-diff + pagination, the split removes the
    payload itself).
31. Per-store currency: store.currency (DZD default; Madrid test store
    EUR). Static rate table in config (EUR 260, USD 240, GBP 305,
    MAD 24, TND 78 DZD — editable constants, review before real
    cross-border use). Comparison, basket and cheapest sort by
    converted DZD with «≈» labels; native contexts show the store's
    own currency. €6 olive oil no longer beats 891 DZD.
32. Price-optional policy: price never blocks saving (manual / AI /
    import; import warns and imports unpriced). Unpriced products are
    excluded from comparison and «الأرخص», sorted after priced, shown
    with a muted «بدون سعر» chip («السعر بالتفاوض» for cars/services)
    and a drawer section «منتجات بدون سعر». Basket totals count priced
    only; unpriced-only availability shows «متوفر بدون سعر عند X».
    «بأسعار فقط» filter (default ON in comparison, OFF browsing).
    Merchant nudge with count + one-tap unpriced filter. Customers
    suggest prices («رأيت سعره في المحل» → price_suggestions, read
    owner+admin); merchant adopts («اعتماد») or dismisses; suggestions
    never enter totals until confirmed.
33. VIP tiers + seniority numbers: every real store gets a permanent
    «محل رقم #N» (drawer chip, founders wall, seller dashboard; never
    reused; test stores get none). Rank = tierRank via atomic claim
    (meta/storeCounter + meta/rankClaims/<rank> + store fields in one
    multi-path update; rules reject bare counter increments). Founder
    = ranks 1–100 (2 years, renews free while active), VIP = 101–3000
    (1 year); inactive >30 days (no price update) freezes benefits
    (badge greyed «مجمّد»), next price update unfreezes. Benefits:
    gold badge + larger ringed pin; list/search priority within
    ±200m distance bands (comparison stays price-true); analytics
    founder full / VIP views-only / others none; offers founder
    1/week, VIP 1/month (lastOfferAt gate); feature-flag helper.
    Admin: tier counts, manual grant/revoke, mark-paid, «مراجعة
    الرتب» integrity list. Deviation note: claims are per-store, not
    per-uid (seniority requires a number for every real store); burn
    protection is the atomic binding + non-anonymous requirement +
    the admin rank review as tripwire. Residual risk: a determined
    attacker with many real accounts could still squat founder slots
    at scale — server-side enforcement (Cloud Functions) is the
    round-20 fix.
34. AI quotas (monthly per merchant): free 5, VIP 30, Founder 100
    extractions; counter ai_usage/<uid>/<yyyymm> (Africa/Algiers
    month), +1 per attempt reaching a model; UI shows remaining +
    reset date; demo unlimited. Rules enforce +1 steps and a 120
    ceiling; exact per-tier caps are client-side (soft) until Cloud
    Functions — acceptable pre-launch, documented.
35. Founder/VIP benefits shipped: founders wall «مؤسسو LanGo» (About +
    home strip + #founders deep link, with store numbers); followers
    (follows/<uid>/<sid> + store_followers) with founder/VIP offer
    notifications to followers (same frequency gates; free = follow
    only); pinned products (founder 3, VIP 1); multi-branch
    (store.branchOf, inherits tier, branch switcher); import limits
    (free 50, VIP 500, founder unlimited); founder «تحسين الصورة»
    canvas enhancement in the image editor (local, free; true
    background removal needs a model — later); monthly market report
    «تقرير السوق» (founders full incl. 30-day trend from price_history,
    VIP averages only); QR A5 poster (founders+VIP, carries store
    number + slogan); priority support queue (founder>VIP>others);
    founder accent colour for the drawer header.
36. Launch pricing (Lotfi approved 17 Dec 2026): Founder renewal
    4,000 DZD/year locked for life; VIP 7,000 DZD/year or 800
    DZD/month; AI top-up 500 DZD per 50 extractions. No checkout yet —
    «الدفع قريبًا»; renewal reminder from 30 days before expiry; admin
    marks paid manually (paid flag + tierUntil extension).
37. Pin flicker («الدبابيس ترمش»): root cause was full pin-DOM rebuild
    on every render (innerHTML-style layer churn + base64 img
    re-decode). Fix: diff-based pin pool in one persistent layer,
    keyed by store/cluster id; DOM nodes reused, setIcon only when
    icon content changes (cls/label/cover/verified/founder key),
    cluster recompute debounced 120ms on moveend/zoomend, pinDrop
    animation only for genuinely new keys. Verified: scripted
    pan/zoom at 4× throttle — pins staying in view keep identical DOM
    nodes, 0 img src changes.
38. Brand slogan (Lotfi): «كل المحلات في جيبك» / «Every store in your
    pocket» — splash, About header, manifest + meta description,
    share texts, QR card, onboarding first step. Logo untouched.
39. Sponsored ads — PARKED indefinitely (Lotfi, 17 Dec 2026: «خل
    الاعلانات لاجل غير محدد»). The ads implementation was built then
    stripped from this publish (code preserved in
    ~/workspace/lango-build/parked-ads/); shipped only: the «سياسة
    الإعلانات» policy text in About + PROHIBITED_AD_TERMS in config.
    Permanent policy (Lotfi, «ما ابغى احرم مالي»): merchant-sponsored
    placements only, never third-party ad networks; any future
    network needs category blocking + Lotfi's explicit approval.
    Prohibited categories: gambling/betting, adult/+18, alcohol,
    tobacco & vaping, interest-based lending (riba), deceptive health
    claims, counterfeit goods.
40. Security hardening (audit 17 Dec 2026, 36 findings — see
    SECURITY-AUDIT.md): firebase-rules.json rebuilt. P0 fixes: store/
    group takeover closed (create-own + owner immutable via
    .validate); protected fields (suspended/isVip/founder/
    verified_revoked/paid/testStore/tierRank/tier/tierUntil) locked
    with unchanged-unless-admin validates (RTDB cascade-proof);
    founder-rank integrity (counter bound to atomic rank claims);
    requests parent .write:true removed (create-own + schema);
    stored XSS ×2 fixed (every attribute interpolation esc()-wrapped
    — systematic sweep + regression test with crafted keys; URL
    scheme allowlist https/data:image/blob/#///./); CSP meta added
    (GitHub Pages cannot set headers, so no frame-ancestors — move
    hosting for that). P1 included: size caps everywhere, private-
    group membership moved to group_members (not world-readable) with
    memberCount denormalized + admin migration, AI-quota +1-step
    validate, ratings/confirmations/reports/barcode_index hardening,
    price_history append-only, notifications follower-gated, CSV
    formula-injection guard. Leaflet 1.9.4: CVE-2025-69993 affects
    bindPopup, which LanGo never calls (grep-guarded in tests); no
    patched upstream release exists as of 17 Dec 2026 — upgrade when
    ≥1.9.5 ships. LICENSE (proprietary, © 2026 Boudjelal Abdel
    Latif) added at repo root. RULES MUST PUBLISH IMMEDIATELY after
    push — live rules still allow store takeover (F-01). Round-20
    security list: App Check RTDB enforcement + budget alerts
    (console), Cloud Functions for rank/quota server enforcement,
    Firebase SDK 10.12.2 → 12.x, email verification for store
    creation, MFA for admin, backups/incident playbook, hosting move
    for full CSP headers. Read-amplification note: rules cannot
    paginate reads; App Check enforcement is the mitigation.
41. Storage migration plan (not yet executed — needs Blaze + Lotfi
    approval): paths stores/<sid>/cover.jpg and products/<pid>.jpg,
    thumbnails at 128/320/640px generated client-side at save time;
    store/product records keep URLs; photos node stays as fallback
    during transition, then is retired. Current split already caps
    viewport payload; Storage mainly removes base64 from RTDB reads
    and enables CDN caching.
42. Round-20 defect (live, 17 Dec 2026 21:46, in-app browser viewport):
    Settings icon at top-right slightly clipped by header edge. Fix
    header right padding/safe-area so the icon is fully inside.
43. Round-20 defect (Lotfi live, 17 Dec 2026 21:57): tab-swipe hijacks
    horizontal gestures while browsing stores — swipe right switches
    tab, swipe left opens the map, even when he is moving between
    stores. Fix: tab swipe only from screen edge (~24px) and never
    when the gesture starts on a horizontally scrollable element
    (store cards row, image carousels, chips) — mark those
    data-no-swipe. Also from his 21:51 screenshot: admin store list
    renders owner UID as vertical stacked letters (broken narrow
    column) — fix layout (truncate UID, LTR, min-width).
44. Round-20 data fixes: Mud rank 6 but tier 'vip' (must be founder);
    «محل اختبار الاستيراد» took founder rank #7 — it is a test store:
    mark testStore, release rank 7 (no real merchant affected yet),
    set storeCounter back to 6 real ranks. Extend admin backfill to
    repair tier/rank consistency idempotently.
45. Night delegation (17 Dec 2026 21:58): Lotfi sleeping — test more,
    add more, propose more. Round 20 publishes only on his morning
    approval. All 38 current stores are test data, deleted on his
    word before real launch (ranks restart clean).
46. Round 20 (18 Dec 2026, v2.3.0) — fixes: (a) tab swipe is now
    edge-only (24px, both edges) on every tab and vetoed on
    horizontally scrollable ancestors / data-no-swipe markers / form
    fields (js/app.js swipeVetoed; markers on header chips, offers,
    founders strip, mentioned list, drawer cats, product carousel);
    vertical scrolling untouched; synthetic-sequence tests in
    test-r20. (b) Header: safe-area padding on .float-header, brand
    shrinks with ellipsis — settings icon fully inside. (c) Admin
    store list: rows wrap, owner UID truncated (8 chars + …, full in
    tooltip), .admin-uid monospace LTR nowrap; overflow-wrap:anywhere
    removed from .admin-row .mt. (d) Backfill (backfillAllStores)
    repairs tier/rank bands idempotently (rank<=100 founder,
    101-3000 vip, tierUntil recomputed when missing), strips ranks
    from test stores first (releasing claims), refreshes
    product_index entries (category/barcode now indexed).
47. Round 20 features (Lotfi's six, approved 17 Dec 20:51):
    (5) Server price watchlist: watchlist/$uid (private) +
    product_watchers registry; merchant price drop creates a
    rules-gated price_drop notification (crossing semantics — alert
    when the target is reached, not on every further drop); local
    watchlist syncs both ways. (6) Scan-in-store: header scan button
    reuses the barcode modal (external-handler routing in seller.js);
    results from product_index by barcode, cheapest within radius
    first, «وفّر X» vs the store you're in / nearest. (7) Image
    search: ai-extract identify mode (name+category only — the schema
    has no price/barcode fields, nothing to invent) → price search.
    (8) Trust score 0-100 display-side from public signals (Bayesian
    rating with evidence weighting, confirmations capped at 25 pts,
    price freshness from lastPriceUpdateAt, store age, verified
    bonus; verified_revoked caps at 20) — badge on cards + detail
    box in drawer. (9) Price heatmap: geohash-6 cells colored by
    average base price (product or category mode), canvas rectangles
    + price labels + legend, refreshes on map move. (10) Contributor
    points: create-only ledger cross-validated in rules against the
    real action (confirmation key, accepted suggestion/report,
    existing rating); 2/10/3/5 points; badges at 10/50/150/400;
    pending sweep on account open. Referrals: ?ref=<storeId> capture,
    referrals + referral_credits (exactly-once) + ai_bonus (+10,
    YYYYMM month) with anti-abuse validates (different owners,
    phone-differ-or-branch, ~30m distance, non-test both sides,
    referredBy immutable after store creation); seller referral card
    (copy/WhatsApp share/stats), admin referral list + revoke.
    Admin launch reset (danger zone, typed RESET confirmation):
    deletes test stores, strips ranks from survivors, zeroes
    storeCounter/rankClaims, wipes referrals/credits/bonuses —
    built and demo-tested, NOT run on live data.
48. Round 20 i18n: French complete (869/869 keys ar/en/fr incl. 61
    new round-20 keys; fr-FR number formatting; currency symbols
    DA/€/$; utils helpers fr-branched). es/hi/zh remain deferred.
49. Round 20 rules diff (firebase-rules.json + publish file, regex
    literals only): new nodes watchlist, product_watchers, points,
    referrals, referral_credits, ai_bonus; notifications create
    extended to watcher-gated merchant writes + typed validate;
    price_suggestions status lifecycle (owner accepts/dismisses;
    suggester cannot self-accept) + uid indexes on suggestions and
    reports; product_index .indexOn += barcode, category + validate;
    stores.referredBy validate (immutable after creation).
    Security suite test-r20-security 33/33. Residual risks: points
    Sybil via anonymous accounts (confirmations capped; points have
    no cash value); referral distance/phone checks raise cost but a
    determined multi-account merchant can still farm +10s — admin
    revoke exists; watcher notifications are merchant-triggered (a
    merchant who never saves a price never notifies — by design);
    FCM push still pending (in-app notifications only).
50. Round 20 tests: test-r20 35/35 (swipe sequences, watchlist
    crossing/unwatch, scan math, image search demo, trust cases,
    heatmap render/toggle, points denials, referral exactly-once,
    backfill repair, demo reset, fr LTR, empty states). Night
    delegation: proposals in PROPOSALS-r20.md. Publishing waits for
    Lotfi's morning approval; rules publish after code approval.
51. Round 21 (18 Dec 2026, v2.3.1) — search matching rebuilt around
    one pure module js/match.js + data file js/synonyms.js, used by
    EVERY product-name search (compare, basket, store search,
    also-at/carousel, seller peer pricing, product_index server
    search, image search + scan fallback via searchPrices).
    Design: normName (lowercase; NFD accent + Arabic diacritic/
    tatweel strip incl. combining hamza U+0654; إأآ→ا, ة→ه, ى→ي,
    ؤ→و, ئ→ي; Arabic-Indic digits; punctuation→space); parseName
    splits core tokens (stopwords dropped ar/fr/en, first token
    weight 2) from attributes (canonical sizes g100/ml1000/x12,
    packaging); tokenSim (exact 1; synonym group 0.92; related
    group 0.92×weight; prefix containment ≥3 chars 0.75; edit-1
    ≥4 chars 0.65; dictionary-known different products capped
    0.3); matchName tiers (0 exact normalized equality, 1
    whole-token containment — «زيت» can no longer tier-match
    «زيتون», 2 weighted overlap 0.62·qCov+0.38·cCov, size equal
    +0.06/different −0.04, category guard rejects brand-only
    overlap when both lead tokens are dictionary-known different
    products). Exact/barcode paths keep top rank. Compare sort:
    tier, then score band, then price; cheapest badge = min price
    among priced+in-stock; size chip shown when the query carried
    a size. Basket lines resolve via sameProduct best-score
    (cheaper breaks ties), so long/other-language lines find the
    store's short-named product.
52. Round 21 synonyms (js/synonyms.js): 838 term groups ar/fr/en +
    transliterations + Algerian dialect (حوت، جاج، أتاي، فرينة،
    روز، طوماطيش، تشينا، دلاع، كرموس، زرودية، قرعة، معدنوس،
    جلبانة، كاوكاو، غازوز، صباط، حوايج، طابلة، كوزينة، طونوبيل،
    فريجيدار، كوش...) across dairy/drinks/sweets/oils/grains/
    cleaning/cosmetics/electronics/clothing + brand
    transliteration pairs (أمباسادور/ambassador, كانديا/candia,
    صومام/soummam, فاكتو/facto, عافية/afia, حمود بوعلام...).
    86 RELATED pairs at lower weight (حليب↔لبن 0.55 — لبن =
    fermented milk in Algeria, related but distinct; لبن↔زبادي
    0.6; زيت↔زيت زيتون 0.6...). Query-side expansion only:
    searchPrefixes emits per-token + synonym prefixes (cap 14) so
    the server index reaches other-language entries; results are
    fuzzy-ranked client-side. product_index suffix tokens 4→6.
    normSearch diacritic range widened to U+064B–U+065F (hamza
    words were splitting) — admin backfill refreshes old index
    keys after publish.
53. Round 21 autocomplete (js/autocomplete.js + suggestTerms in
    match.js): live suggestions under #header-search-input and
    #comp-search from loaded product names, synonym terms (3
    languages) and store names; 120ms debounce, max 8, keyboard
    arrows/Enter/Escape + pointer, <mark> highlight, RTL/LTR,
    same normalization + synonym expansion («حلي»→حليب,
    "lai"→lait+حليب). Dropdown is body-level fixed (header card
    and sheets clip absolute children), data-no-swipe (edge-swipe
    fix untouched), no animation-end logic (×0 safe), closes on
    sheet close/scrim/blur/Enter. Selecting runs the search.
54. Round 21 tests: test-r21 29/29 — 33 match cases (long AI
    names incl. Lotfi's «شوكولاتة بالحليب والبندق 100غ علبة
    فاخرة»→«شوكولاتة بندق», cross-language both directions,
    لبن related-but-lower, brand transliteration, typos, size
    preference, unrelated negatives), recall vs old substring
    baseline 0/25 → 25/25 on positives with 0 false positives,
    UI: long coffee name → 2 results cheapest highlighted, long
    milk name → كانديا first + صومام below, «lait» → Arabic milk
    products, autocomplete prefix/synonym/diacritic/store cases,
    keyboard select runs search. Screenshots r21-long-search,
    r21-cross-lang, r21-autocomplete. NOT pushed — Lotfi approves
    publishing.
55. Round 22 (18 Dec 2026, v2.3.2) — PWA update prompt fix. Live
    defect found verifying v2.3.1: the «تحديث الآن» prompt never
    appeared across two reloads and a Settings «التحقق من
    التحديثات» tap; the new SW activated only after closing and
    reopening the tab. Root cause, confirmed in code: offerUpdate()
    called toastAction(..., 12000), but armToast() in js/utils.js
    caps every toast at Math.min(dur, 4000) — the prompt lived ≤4s
    and load-time toasts (e.g. location permission) overwrote it.
    The Settings check also showed nothing while a worker was
    installing (it relied on the statechange listener), leaving the
    user on the old version with no prompt and no feedback. Fix:
    the update offer is now a persistent banner (#update-banner,
    its own DOM element, never the shared toast) fixed above the
    bottom nav with safe-area respected, z 1900 (toast layer, above
    sheets so it stays reachable from the Settings check), icon-led
    (ic-refresh-cw + ic-download + ic-x from the existing sprite),
    data-no-swipe, no auto-hide timer and no animation-end logic
    (×0 safe; [hidden] alone shows/hides). «تحديث الآن» keeps the
    round-14 flow exactly (sessionStorage lango_updating=1,
    SKIP_WAITING to the waiting worker, controllerchange reloads
    once) and disables itself after the tap. Dismiss (✕, aria from
    the existing close key — no new i18n keys; ar/en/fr parity
    unchanged) hides the banner for the session; visibilitychange/
    focus re-offer only when the dismissal is older than 10
    minutes; the Settings check always re-offers immediately
    (force resets dismissal); a different (newer) worker also
    resets dismissal. Settings check: «جارٍ التحقق…» while
    checking; an installing worker is awaited to 'installed'
    (20s cap, waitForInstalled) and then offered; «أنت على أحدث
    إصدار» only when nothing is waiting/installing after the check
    completes. The global 4s toast cap is unchanged for ordinary
    toasts (toastAction still used by basket undo). Banner stacks
    above the install banner when both show (body:has rule).
    APP_VERSION 2.3.2 / sw VERSION lango-v2.3.2 in sync; SW
    precache list, SKIP_WAITING handling and reload-once guard
    untouched. No Firebase rules change.
56. Round 22 tests: test-r22 38/38 (stubbed SW registration
    states: waiting at load → banner visible and still visible
    after 5s proving no 4s cap; «تحديث الآن» posts SKIP_WAITING +
    sets lango_updating; dismiss hides, focus re-offer suppressed
    <10min and re-offers after 10min via backdated dismissal,
    Settings check re-offers immediately and stays reachable above
    the open Settings sheet; installing→installed during a check
    shows «جارٍ التحقق…» then offers the banner with no false
    up-to-date toast; truly-up-to-date path still toasts «أنت على
    أحدث إصدار»; ordinary toasts still auto-hide ~4s with the
    banner unaffected; ar/en/fr key parity + version sync; banner
    above bottom-nav tap targets; EN LTR re-render). Full
    regression green: test-v2 244/244 (its r14b real-SW deploy
    simulation now asserts the banner — renamed r22 PWA), r15
    18/18, r16 10/10, r17 34/34, r18 62/62, r19 26/26 (version pin
    updated 2.3.1→2.3.2), r20 35/35, r21 29/29, r19-security
    30/30, r20-security 33/33, r19-recall PASS (1.000), AI unit
    105/105. Screenshots r22-update-banner (390px, over map,
    stacked above install banner) and r22-update-settings (360px,
    banner reachable over Settings), visually verified. deploy/
    synced; index-v1.html rollback untouched. NOT pushed — Lotfi
    approves publishing.
- DEFECT (Lotfi, 18 Dec 2026 14:01, live v2.3.2): after opening sign-in, cannot return to the map — sign-in sheet/page traps navigation (no working close/back path observed). Fix next round: visible close (X) + scrim tap + back handling on auth sheet; after sign-in return to previous view. Also pending: header logo/name sizing + points icon half-hidden behind «دخول التجار» at 412px.
57. Round 23 (18 Dec 2026, v2.3.3) — three live-defect fixes from
    Lotfi's testing. (1) In-page delete confirmation: every native
    confirm() call (seller deleteStore — which the Admin per-store
    delete also routes through — seller deleteProduct, community
    post delete) replaced by ui.confirmDialog, a promise-based
    in-page modal in the site's design language (ar/en/fr via new
    confirmDelete key, role=alertdialog, focus starts on Cancel,
    Tab cycles the two buttons, Escape/overlay-tap cancel, focus
    restored to opener, no animation-end dependency). Same guard
    semantics: resolves true only on the explicit confirm tap.
    Native prompt() calls (price suggestion, set-target, notify
    followers) intentionally untouched this round. (2) Merchant
    return path: showScreen now keeps the pill nav visible on the
    seller screen (account tab highlighted); goTab already routes
    map/stores/community/account, and the merchant area is
    re-entered from the customer header «دخول التجار». Auth screen
    already had «العودة للرئيسية». (3) Narrow header: at ≤480px
    the customer header becomes two rows (brand + seller entry,
    then the five action buttons spread) — the blue brand mark is
    no longer clipped behind «دخول التجار» and the brand name
    renders full-size; logo shape/proportions unchanged.
    Seller page-header buttons pinned flex-shrink:0 with the email
    sub-line ellipsised.
58. Round 23 tests: test-r23 21/21 — grep guard (no native confirm
    call in shipped JS), header bounding-box checks at 360/412/430
    (pairwise non-overlap, all controls inside the card, brand
    name unclipped, mark 28px), merchant→map→merchant→stores
    round-trip, store delete dialog (opens with store name, focus
    on Cancel, Escape aborts, cancel aborts, confirm deletes
    exactly one), product delete dialog, EN LTR re-render, native
    dialog tripwire stayed 0 throughout. Screenshots
    r23-delete-dialog, r23-merchant-nav, r23-header-412, visually
    verified. deploy/ synced; index-v1.html rollback untouched.
    NOT pushed — Lotfi approves publishing (content pre-approved
    18 Dec 2026 14:09; after publish, Admin deletions of the 28
    example stores can proceed through the in-page dialog).
59. Round 23 logo (Lotfi final decision, 18 Dec 2026): official logo
    is his orange pin #FE5D2B with white thumbs-up (faithful trace of
    his reference; simplified thumb only at favicon 16/32 for
    separation). Icons regenerated from
    marketing/logo-concepts/lotfi-pin-thumb/pin-thumb-faithful.svg:
    icon-192/512 + apple-touch-icon on white canvas (mark full-height,
    point exits bottom); icon-maskable-512 white full-bleed, mark in
    safe zone; favicon-48 faithful transparent; favicon-16/32
    simplified transparent; favicon.ico carries all three. Header/
    auth/seller marks use icons/logo-mark.png (transparent orange
    pin); splash uses icons/logo-mark-white.png (white pin — orange
    pin is invisible on the orange splash; background unchanged).
    Manifest theme_color #FE5D2B, background_color #FFFFFF. No blue
    circle remains in the UI. NOTE for publish: icon binaries
    (PNG/ICO) cannot go through push-files — upload via GitHub web
    UI. Files in deploy/icons/: icon-192.png, icon-512.png,
    icon-maskable-512.png, apple-touch-icon.png, favicon.ico,
    favicon-16.png, favicon-32.png, favicon-48.png, logo-mark.png,
    logo-mark-white.png.

## Rollback v2.3.4 (Fri 18 Dec 2026)
Lotfi rejected r23's logo/splash after live testing («تحديث جديد سيئ ما عجبني»، «اللي كان قبله كان خرافي») and chose a full rollback over a new update. All r23-touched files restored from commit dd27264b (v2.3.2): index.html, css/app.css, js/community.js, js/config.js, js/i18n.js, js/seller.js, js/ui.js, manifest.webmanifest, sw.js + the v2.3.2 icon set. Version bumped to 2.3.4 (config + SW cache) so PWAs update. One r23 fix kept at Lotfi's request («نضيفله فقط زر العودة للخريطة»): merchant pill nav stays visible on the seller screen (js/ui.js, 2 lines). Known losses vs r23: in-page delete dialog (native confirm returns — deletions already completed), two-row header. Data residues unchanged (orphaned Dirasa deal card, stale founder banner, backfill 2-store failure) — fix in a future round.

## Round 25 (v2.3.5) — REST-first reads, bounded skeletons, faster store products
Root cause (verified 18 Dec 2026): on Lotfi's 4G network the Firebase SDK WebSocket transport hangs — get() promises never settle. Community group cards and the account profile header sat on skeletons forever; store products hit the 8s race → «Data loading error». REST reads to the same RTDB return in ~0.3s; data and rules were fine.
Fixes:
1. REST-first public reads (js/data.js `restGet` + `_restFirst`): 3s AbortController timeout + one transport retry, no auth token; bounded 2s SDK fallback for auth-scoped nodes (private groups 401 anonymously). Applied to getProducts, getStore, getRatings, getGroups, loadPosts, getGroupCount (shallow), getAllPosts. Every read settles within ~8s.
2. No infinite skeletons: community paints official seed groups instantly, custom groups merge behind an 8s bound with an error card + Retry on failure; group post counts bounded at 4s («…» cleared on failure); group posts bounded at 8s → existing error+retry; account header paints synchronously, badges load behind an 8s bound; viewport store load raced at 8s → store-list error state + Retry.
3. Faster store products (Lotfi's explicit ask): cache-first drawer (memory/localStorage paints instantly, background refresh re-renders only on change), idle prefetch of the first 10 rendered stores + pointerdown prefetch on cards, in-flight fetch dedupe per store, progressive drawer render (first 12 cards immediately, rest in 12-card timer chunks, token-guarded).
Version 2.3.5 (config + SW cache). Logo/splash/merchant-nav untouched (v2.3.4 rollback state preserved).

## Round 26 (v2.3.6) — Lotfi live-test list + residues
1. Admin entry: account sheet gains «لوحة تحكم المالك» row (admin uid only). Root cause of invisibility: Data.isAdmin used the hanging SDK get(); now REST with ID token (admins/<uid> is auth-scoped) + bounded SDK fallback. Points read likewise REST-authed.
2. Map chrome: scale control removed; OSM attribution pill shrunk (9px, translucent) — text stays (ODbL).
3. Search honesty: (a) getStoresInCells is REST-first — the SDK-only cell fetch stalled on Lotfi's network, leaving deleted stores painted from cache (Dirasa deal, سوبرماركت الياسمين); (b) matchedProductsFor trusts real loaded products only (stale product_names no longer list a store whose drawer is empty); (c) index hits are verified against loaded products, verified pid remembered (S.searchMatchPid) and highlighted/scrolled in the drawer, never filtered out; (d) S.confirmedStores gates the deals strip so cache paint can't resurrect deleted stores; (e) Data.purgeOrphanIndex deletes index/products/rank-claim orphans (live audit: 612 index entries, ~406 orphaned across 23 deleted stores) — runs at backfill start, counts reported.
4. Deals strip compact (≤118px, 158px cards) with × close; dismissal persists for the day (localStorage lango_deals_dismissed).
5. Search sort chips «الأرخص / الأغلى / الأقرب» while a product query is active; cheapest is the search default until the user picks a sort; unpriced matches last both ways; store cards show the matched product's price.
6. Residues: points card hidden until painted (:empty) + REST-authed points read (blank pill gone); seller stores revalidated against the server id list — deleted store's tier banner/quota can no longer survive (tier derives from MY existing stores); backfill: per-store retry, per-entry index fallback, failures named in the toast. The 18 Dec «2 محل» failures were transport stalls in pre-r25 SDK reads, not rules rejections — all 10 keepers validate cleanly against the published rules; no rules change needed.
Version 2.3.6 (config + SW cache).
