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
  streets: {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles © Esri — Source: Esri, HERE, Garmin, © <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a> contributors'
  },
  satellite: {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles © Esri — Source: Esri, Maxar, Earthstar Geographics'
  }
};
export const CATEGORY_IDS = ['all', 'food', 'clothing', 'beauty', 'pharmacy', 'electronics', 'home', 'general'];
export const CAT_EMOJI = { food: '🛒', clothing: '👗', beauty: '💄', pharmacy: '💊', electronics: '💻', home: '🏠', general: '🏷️' };
export const GROUPS = [
  { id: 'clothing', icon: '👗' }, { id: 'furniture', icon: '🛋️' }, { id: 'electronics', icon: '📱' },
  { id: 'food', icon: '🛒' }, { id: 'beauty', icon: '💄' }, { id: 'pharmacy', icon: '💊' }, { id: 'deals', icon: '🏷️' }
];
// Official seed groups above; Lotfi's flagship design also allows user-created groups (groups/{gid} in RTDB)
export const GROUP_ICONS = ['👗', '🛋️', '📱', '🛒', '💄', '💊', '🏷️', '☕', '🍞', '⚽', '📚', '🧸', '🔧', '🎮', '🏠', '💎'];
export const POSTS_PAGE = 20;      // pagination: newest 15–20 posts per page (spec)
export const VIP_LIMIT = 3000;     // first 3,000 shops get VIP/Founder status (spec)
export const REROUTE_DIST_M = 30;  // off-route rerouting threshold in metres (spec)
export const DEFAULT_TRAVEL_COST = 12; // DZD per km (round trip) — user-adjustable in Settings
export const CACHE_KEY = 'lango_cache_v2';
export const CACHE_TTL = 24 * 60 * 60 * 1000;
