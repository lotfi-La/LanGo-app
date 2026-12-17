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
export const AI_APPCHECK_SITE_KEY = '6LdvjkkuAAAAAGYHJjGJqlX8B4xa7eeT3SmQH6ew';
/* ── Category taxonomy: ALL commerce, no limits (Lotfi, 16 Dec 2026) ──
   Existing ids (food/clothing/beauty/pharmacy/electronics/home/general) are
   kept for data compatibility; new ids extend coverage to every trade. */
export const CATEGORIES = [
  { id: 'food', emoji: '🛒', subs: ['supermarket', 'bakery', 'butcher', 'produce', 'sweets', 'drinks'] },
  { id: 'clothing', emoji: '👗', subs: ['men', 'women', 'kids_cloth', 'shoes', 'accessories'] },
  { id: 'beauty', emoji: '💄', subs: ['makeup', 'perfume', 'skincare', 'hair'] },
  { id: 'pharmacy', emoji: '💊', subs: ['medicine', 'supplements', 'medical', 'optics'] },
  { id: 'electronics', emoji: '💻', subs: ['phones', 'computers', 'audio', 'gaming', 'accessories_e'] },
  { id: 'appliances', emoji: '🔌', subs: ['kitchen_app', 'laundry', 'climate', 'small_app'] },
  { id: 'furniture', emoji: '🛋️', subs: ['living', 'bedroom', 'office', 'decor'] },
  { id: 'home', emoji: '🏠', subs: ['kitchen', 'cleaning', 'tools', 'garden'] },
  { id: 'cars', emoji: '🚗', subs: ['cars_sale', 'car_parts', 'motorcycles', 'car_service'] },
  { id: 'building', emoji: '🧱', subs: ['materials', 'paint', 'plumbing', 'electrical'] },
  { id: 'sports', emoji: '⚽', subs: ['fitness', 'outdoor', 'bikes'] },
  { id: 'kids', emoji: '🧸', subs: ['toys', 'baby', 'school'] },
  { id: 'books', emoji: '📚', subs: ['books', 'stationery', 'office_supplies'] },
  { id: 'pets', emoji: '🐾', subs: ['pet_food', 'pet_care'] },
  { id: 'services', emoji: '🛠️', subs: ['repair', 'cleaning_svc', 'delivery_svc', 'beauty_svc'] },
  { id: 'general', emoji: '🏷️', subs: [] },
  { id: 'other', emoji: '✨', subs: [] }
];
export const CATEGORY_IDS = ['all', ...CATEGORIES.map(c => c.id)];
export const CAT_EMOJI = Object.fromEntries(CATEGORIES.map(c => [c.id, c.emoji]));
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
  { id: 'clothing', icon: '👗' }, { id: 'furniture', icon: '🛋️' }, { id: 'electronics', icon: '📱' },
  { id: 'food', icon: '🛒' }, { id: 'beauty', icon: '💄' }, { id: 'pharmacy', icon: '💊' },
  { id: 'cars', icon: '🚗' }, { id: 'appliances', icon: '🔌' }, { id: 'building', icon: '🧱' },
  { id: 'services', icon: '🛠️' }, { id: 'sports', icon: '⚽' }, { id: 'deals', icon: '🏷️' }
];
// Official seed groups above; Lotfi's flagship design also allows user-created groups (groups/{gid} in RTDB)
export const GROUP_ICONS = ['👗', '🛋️', '📱', '🛒', '💄', '💊', '🏷️', '☕', '🍞', '⚽', '📚', '🧸', '🔧', '🎮', '🏠', '💎', '🚗', '🔌', '🧱', '🛠️', '🐾', '✨'];
export const POSTS_PAGE = 20;      // pagination: newest 15–20 posts per page (spec)
export const VIP_LIMIT = 3000;     // first 3,000 shops get VIP/Founder status (spec)
export const REROUTE_DIST_M = 30;  // off-route rerouting threshold in metres (spec)
export const DEFAULT_TRAVEL_COST = 12; // DZD per km (round trip) — user-adjustable in Settings
export const CACHE_KEY = 'lango_cache_v2';
export const CACHE_TTL = 24 * 60 * 60 * 1000;
