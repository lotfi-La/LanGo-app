// LanGo v2 — configuration (same Firebase project as v1: data stays compatible)
export const FIREBASE_CONFIG = {
  apiKey: "AIzaSyA6TCWg18L9wnfoo95xuekqMX4dSUeU0Jk",
  authDomain: "lango-20732012-abe19.firebaseapp.com",
  databaseURL: "https://lango-20732012-abe19-default-rtdb.firebaseio.com",
  projectId: "lango-20732012-abe19",
  storageBucket: "lango-20732012-abe19.firebasestorage.app",
  messagingSenderId: "486176221410",
  appId: "1:486176221410:web:8429c9967ef2fd1c05d6bb"
};
// Admin identity lives ONLY in the RTDB `admins/<uid>` node (set in the Firebase
// Console) — never an email in this public repo. Client checks admins/<uid> after
// sign-in via Data.isAdmin(); rules enforce the same node server-side.
export const DEMO = new URLSearchParams(location.search).has('demo');
// App version stamp (shown in Settings/About; keep in sync with sw.js VERSION).
export const APP_VERSION = '2.3.24';
/* Public owner contact (Lotfi, 27 Dec 2026) — shown as «تواصل معنا» mailto. */
export const CONTACT_EMAIL = 'abdellatif.boudjelal@univ-tiaret.dz';

/* Per-store currency (round 19). Prices are stored and shown in the
   store's own currency; cross-currency comparison converts to the
   base (DZD) with these static rates and labels converted values «≈».
   Rates are editable constants — update them here as markets move
   (EUR 260 DZD = parallel-market approximation, Dec 2026). */
export const BASE_CURRENCY = 'DZD';
export const CURRENCIES = {
  DZD: { rate: 1, ar: 'د.ج', en: 'DZD', fr: 'DA' },
  EUR: { rate: 260, ar: '€', en: '€', fr: '€' },
  USD: { rate: 240, ar: '$', en: '$', fr: '$' },
  GBP: { rate: 305, ar: '£', en: '£', fr: '£' },
  MAD: { rate: 24, ar: 'د.م.', en: 'MAD', fr: 'MAD' },
  TND: { rate: 78, ar: 'د.ت', en: 'TND', fr: 'TND' },
};
/* Default currency by ISO country for backfill of stores that never
   picked one (Algeria stays DZD). */
export const CURRENCY_BY_COUNTRY = { DZ: 'DZD', ES: 'EUR', FR: 'EUR', DE: 'EUR', IT: 'EUR', PT: 'EUR', BE: 'EUR', NL: 'EUR', US: 'USD', GB: 'GBP', MA: 'MAD', TN: 'TND' };

/* VIP tiers (round 19, Lotfi-approved): Founder = first 100 stores
   (2 years), VIP = ranks 101–3000 (1 year). Both auto-renew free
   while active (≥1 price update in the last 30 days) and freeze
   (benefits paused) after 30 inactive days. */
export const FOUNDER_LIMIT = 100;
export const FOUNDER_MS = 2 * 365 * 86400000;
export const VIP_MS = 365 * 86400000;
export const TIER_ACTIVE_MS = 30 * 86400000;
/* Monthly AI shelf-extraction quota per merchant account. */
export const AI_QUOTAS = { founder: 100, vip: 30, free: 5 };
/* Offers-strip frequency per tier (ms between featured offers). */
export const OFFER_INTERVAL_MS = { founder: 7 * 86400000, vip: 30 * 86400000 };
/* Capacity-test stores (17 Dec 2026) belong to this anonymous uid;
   they are marked testStore and excluded from tier ranks/counter so
   real merchants keep the founder slots. */
export const TEST_OWNER_UID = 'LCGKQLGDXmPkF1XjQ7PBN42wyFw1';

/* Launch pricing (Lotfi, 17 Dec 2026). No checkout yet — prices are
   displayed with «الدفع قريبًا»; admin marks payments manually. */
export const PRICING = {
  founderRenewalYear: 1500, // DZD/year, price locked for life (Lotfi, 27 Dec 2026)
  vipYear: 2000,
  vipMonth: 250,
  aiTopUp: { price: 300, extractions: 50 },
};
/* Founder accent palette for the store drawer header. */
export const ACCENT_PALETTE = ['#EB5B38', '#0E7C66', '#2563EB', '#7C3AED', '#B45309', '#BE185D', '#15803D', '#334155'];
/* Ad content policy (Lotfi, 17 Dec 2026 — permanent): merchant-
   sponsored only, never third-party ad networks. Prohibited:
   gambling/betting, adult/+18, alcohol, tobacco & vaping,
   interest-based lending (riba), deceptive health claims,
   counterfeit goods. Keyword scan (ar/fr/en) flags requests for
   admin review; every ad still needs admin approval. */
export const PROHIBITED_AD_TERMS = [
  'قمار', 'مراهنات', 'مراهنة', 'كازينو', 'رهان', 'يانصيب', 'لوتو',
  'خمر', 'كحول', 'نبيذ', 'بيرة', 'ويسكي', 'فودكا',
  'سجائر', 'سيجارة', 'تبغ', 'شيشة', 'فيب', 'معسل', 'نيكوتين',
  'قروض بفائدة', 'قرض بفائدة', 'ربا', 'فوائد بنكية',
  '+18', 'للكبار فقط', 'محتوى إباحي', 'إباحي',
  'casino', 'gambling', 'betting', 'poker', 'lottery', 'pari sportif',
  'alcool', 'vin rouge', 'biere', 'whisky', 'vodka',
  'cigarette', 'tabac', 'vape', 'chicha', 'narguile',
  'pret avec interet', 'crédit usuraire', 'usure',
  'adult only', 'porn', 'xxx', 'counterfeit', 'contrefacon', 'تقليد ماركة',
];

// Default map framing: Tiaret (Lotfi's city) — used only as a labeled fallback
export const FALLBACK_POS = { lat: 35.3710, lng: 1.3146, label: 'تيارت' };
// Full city dataset (Algeria 58 wilayas + communes, world major cities,
// GeoNames-derived) is lazy-loaded from this file on first picker/GPS use.
// The small CITIES list below is only the instant fallback before it loads.
export const CITIES_DATA_URL = 'data-cities.json';
export const CITIES = [
  { name: 'تيارت', lat: 35.3710, lng: 1.3146 },
  { name: 'الجزائر العاصمة', lat: 36.7538, lng: 3.0588 },
  { name: 'وهران', lat: 35.6969, lng: -0.6331 },
  { name: 'قسنطينة', lat: 36.3650, lng: 6.6147 },
  { name: 'سطيف', lat: 36.1911, lng: 5.4137 },
  { name: 'عنابة', lat: 36.9000, lng: 7.7667 },
  { name: 'البليدة', lat: 36.4700, lng: 2.8300 },
  { name: 'تيسمسيلت', lat: 35.6072, lng: 1.8103 }
];
export const TILE_LAYERS = {
  // Default streets = OpenStreetMap standard tiles: real street/building data
  // in Tiaret up to z19 (Esri World Street Map serves beige no-data tiles
  // there beyond ~z17, which read as a blank map at high zoom — Lotfi,
  // 16 Dec 2026). Esri streets stays as a secondary option; satellite is
  // Esri World Imagery (rich at z18 in Tiaret, blank at z19 → native 18).
  streets: {
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a> contributors',
    maxNativeZoom: 19,
    fallback: { url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', maxZ: 17 }
  },
  esriStreets: {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles © Esri — Source: Esri, HERE, Garmin, © <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a> contributors',
    maxNativeZoom: 17,
    fallback: { url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', maxZ: 19 }
  },
  satellite: {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles © Esri — Source: Esri, Maxar, Earthstar Geographics',
    maxNativeZoom: 18,
    fallback: { url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', maxZ: 19 }
  }
};
// Firebase AI Logic App Check (reCAPTCHA Enterprise / Fraud Defense) site key.
// Public key — safe in browser code. Empty = AI reports AI_NOT_CONFIGURED.
// Never put API keys or the reCAPTCHA secret key here.
export const AI_APPCHECK_SITE_KEY = '6Lcj00kuAAAAAOkcifU1lL0JIiiH3mGLqVmSJzl4';
/* ── Category taxonomy: ALL commerce, no limits (Lotfi, 16 Dec 2026) ──
   Existing ids (food/clothing/beauty/pharmacy/electronics/home/general) are
   kept for data compatibility; new ids extend coverage to every trade. */
export const CATEGORIES = [
  { id: 'food', icon: 'cart', subs: ['supermarket', 'bakery', 'butcher', 'produce', 'sweets', 'drinks'] },
  { id: 'clothing', icon: 'shirt', subs: ['men', 'women', 'kids_cloth', 'shoes', 'accessories'] },
  { id: 'beauty', icon: 'gem', subs: ['makeup', 'perfume', 'skincare', 'hair'] },
  { id: 'pharmacy', icon: 'pill', subs: ['medicine', 'supplements', 'medical', 'optics'] },
  { id: 'electronics', icon: 'monitor', subs: ['phones', 'computers', 'audio', 'gaming', 'accessories_e'] },
  { id: 'appliances', icon: 'plug', subs: ['kitchen_app', 'laundry', 'climate', 'small_app'] },
  { id: 'furniture', icon: 'armchair', subs: ['living', 'bedroom', 'office', 'decor'] },
  { id: 'home', icon: 'home', subs: ['kitchen', 'cleaning', 'tools', 'garden'] },
  { id: 'cars', icon: 'car', subs: ['cars_sale', 'car_parts', 'motorcycles', 'car_service'] },
  { id: 'building', icon: 'brick-wall', subs: ['materials', 'paint', 'plumbing', 'electrical'] },
  { id: 'sports', icon: 'dumbbell', subs: ['fitness', 'outdoor', 'bikes'] },
  { id: 'kids', icon: 'blocks', subs: ['toys', 'baby', 'school'] },
  { id: 'books', icon: 'book-open', subs: ['books', 'stationery', 'office_supplies'] },
  { id: 'pets', icon: 'paw-print', subs: ['pet_food', 'pet_care'] },
  { id: 'services', icon: 'wrench', subs: ['repair', 'cleaning_svc', 'delivery_svc', 'beauty_svc'] },
  { id: 'general', icon: 'tag', subs: [] },
  { id: 'other', icon: 'shapes', subs: [] }
];
export const CATEGORY_IDS = ['all', ...CATEGORIES.map(c => c.id)];
export const CAT_ICON = Object.fromEntries(CATEGORIES.map(c => [c.id, c.icon]));
export const CAT_EMOJI = CAT_ICON; // migration alias — values are icon names now
export const SUBCATS = Object.fromEntries(CATEGORIES.map(c => [c.id, c.subs]));
/* category-aware product fields (stored in product.specs); generic fields stay the fallback */
export const CAT_FIELDS = {
  cars: ['year', 'mileage', 'fuel', 'transmission'],
  appliances: ['brand', 'warranty', 'energy'],
  electronics: ['brand', 'warranty'],
  furniture: ['material', 'dimensions'],
  clothing: ['brand', 'size'],
  building: ['brand', 'unit']
};
export const GROUPS = [
  { id: 'clothing', icon: 'shirt' }, { id: 'furniture', icon: 'armchair' }, { id: 'electronics', icon: 'smartphone' },
  { id: 'food', icon: 'cart' }, { id: 'beauty', icon: 'gem' }, { id: 'pharmacy', icon: 'pill' },
  { id: 'cars', icon: 'car' }, { id: 'appliances', icon: 'plug' }, { id: 'building', icon: 'brick-wall' },
  { id: 'services', icon: 'wrench' }, { id: 'sports', icon: 'dumbbell' }, { id: 'deals', icon: 'tag' }
];
// Official seed groups above; Lotfi's flagship design also allows user-created groups (groups/{gid} in RTDB)
// Legacy stored group icons are emoji — map them to icon names at render time.
export const EMOJI_TO_ICON = { '👗': 'shirt', '🛋️': 'armchair', '📱': 'smartphone', '🛒': 'cart', '💄': 'gem', '💊': 'pill', '🏷️': 'tag', '☕': 'coffee', '🍞': 'croissant', '⚽': 'dumbbell', '📚': 'book-open', '🧸': 'blocks', '🔧': 'wrench', '🎮': 'gamepad', '🏠': 'home', '💎': 'gem', '🚗': 'car', '🔌': 'plug', '🧱': 'brick-wall', '🛠️': 'wrench', '🐾': 'paw-print', '✨': 'shapes', '🏪': 'store', '🏙️': 'building', '🍔': 'utensils' };
export const GROUP_ICONS = [...new Set(Object.values(EMOJI_TO_ICON))];
export const POSTS_PAGE = 20;      // pagination: newest 15–20 posts per page (spec)
export const VIP_LIMIT = 3000;     // first 3,000 shops get VIP/Founder status (spec)
export const REROUTE_DIST_M = 30;  // off-route rerouting threshold in metres (spec)
export const DEFAULT_TRAVEL_COST = 12; // DZD per km (round trip) — user-adjustable in Settings
export const CACHE_KEY = 'lango_cache_v2';
export const CACHE_TTL = 24 * 60 * 60 * 1000;
