// LanGo v2 — community flagship (Lotfi's spec): user-created groups, My/Explore tabs,
// join/leave, most-mentioned shops, post cards with GPS+WhatsApp, comments, share,
// moderation (author / group owner / admin), pagination 20, activity badges.
import { GROUPS, GROUP_ICONS, POSTS_PAGE, CATEGORY_IDS, CAT_ICON, EMOJI_TO_ICON } from './config.js';
import { icon, ICON_NAMES } from './icons.js';
import { mountCityPicker, cityLabel } from './cities.js';
import { S, emit, on } from './state.js';
import { $, $$, esc, bdi, num, safeImg, toast, timeSince, exactDate, postsText, getUserId, getAlias, processImageFile, shareText, starsHTML } from './utils.js';
import { t, curLang, catLabel, saveErrText } from './i18n.js';
import { heartPop } from './motion.js';
import { Data, withTimeout } from './data.js';
import { openSheet, closeSheet, showScreen, setTab, buildStars, emptyState, setBusy, skeletonCards } from './ui.js';
import { flyToStore, startNavigation } from './map.js';
import { pickAndProcessImage } from './image-editor.js';
import { openDrawer, ensureStore } from './stores.js';

let postStars = null, linkedStoreId = null, pendingPostImgData = null, groupCity = null;
let allPostsCache = [];
let currentCommentsPost = null;
let pickedIcon = 'tag';
/* Stored group icons may be legacy emoji or new icon names — normalize
   to a sprite name, falling back to 'users' for anything unknown. */
const groupIconName = v => EMOJI_TO_ICON[v] || (ICON_NAMES.includes(v) ? v : 'users');
const groupIcon = g => icon(groupIconName(g?.icon));
/* Community identity = Firebase Auth uid (anonymous session for guests),
   so RTDB rules (auth.uid checks) pass. Guest local id is only a
   pre-auth display fallback. */
const uid = () => Data.authUid() || S.user?.uid || getUserId();
const isAdmin = () => !!S.isAdmin; // cached from RTDB admins/<uid> at sign-in (Data.isAdmin)

/* ── groups merging: official seeds + user-created ──
   Round 25: official seeds are local config — they paint instantly
   and never wait on the network. User-created groups merge in when
   their (bounded) fetch lands; a failure surfaces an error card
   with Retry instead of the old behaviour (await the SDK get()
   before painting anything → skeleton forever on a stalled
   transport, Lotfi live 18 Dec 2026). */
let groupsLoadError = false;
function seedGroups() {
  S.groups = {};
  for (const g of GROUPS) S.groups[g.id] = { id: g.id, icon: g.icon, name: t.groups[g.id][0], desc: t.groups[g.id][1], official: true, owner: null, members: {} };
  refreshMyGroups();
}
function refreshMyGroups() {
  S.myGroups = new Set(Object.values(S.groups || {})
    .filter(g => g.owner === uid() || (g.members && g.members[uid()]) || g.official && localStorage.getItem(`lango_joined_${g.id}`))
    .map(g => g.id));
}
export async function loadGroups() {
  if (!Object.keys(S.groups || {}).length) seedGroups();
  try {
    const custom = await withTimeout(Data.getGroups(), 8000);
    for (const [gid, g] of Object.entries(custom || {})) S.groups[gid] = { id: gid, ...g, official: false };
    groupsLoadError = false;
  } catch { groupsLoadError = true; }
  refreshMyGroups();
  return S.groups;
}
const memberCount = g => g.memberCount ?? Object.keys(g.members || {}).length;
const isMember = g => S.myGroups.has(g.id);
const isPrivate = g => g.privacy === 'private';
const canModerate = g => !!g && (g.owner === uid() || isAdmin());
const myRequest = g => !!(g.joinRequests && g.joinRequests[uid()]);

export async function renderGroups() {
  const grid = $('groups-grid'); if (!grid) return;
  // Seeds first: the grid is never a skeleton waiting on the network.
  if (!Object.keys(S.groups || {}).length) { seedGroups(); paintGroups(grid); }
  await loadGroups();
  renderMostMentioned();
  paintGroups(grid);
}
function paintGroups(grid) {
  const list = Object.values(S.groups).filter(g => S.commTab === 'explore'
    ? !(isPrivate(g) && !isMember(g))   // private groups stay out of Explore (Facebook-style)
    : isMember(g));
  // Round 25 error surface: custom-group load failed → say so, with
  // a retry, above whatever is already painted (official seeds).
  const errCard = groupsLoadError
    ? `<div class="load-error-card" id="groups-load-error">${icon('x-circle')} <span>${esc(t.loadErr)}</span> <button class="btn-soft small" id="btn-groups-retry">${esc(t.retryLoad)}</button></div>`
    : '';
  if (!list.length) {
    grid.innerHTML = errCard + emptyState('users', t.noMyGroups, t.noMyGroupsSub);
    $('btn-groups-retry')?.addEventListener('click', () => renderGroups());
    return;
  }
  grid.innerHTML = errCard + list.map(g => `
    <div class="group-card" data-group="${esc(g.id)}" role="button" tabindex="0">
      ${g.cover ? `<img class="group-cover" src="${esc(safeImg(g.cover))}" alt="">` : ''}
      <span class="group-ico">${groupIcon(g)}</span>
      <span class="group-name">${esc(g.name)} ${g.official ? `<span class="badge-official">${t.officialGroup}</span>` : ''}</span>
      <span class="group-desc">${esc(g.desc || '')}</span>
      <span class="group-meta">
        ${!g.official ? `<span class="privacy-badge ${esc(isPrivate(g) ? 'priv' : '')}">${icon(isPrivate(g) ? 'lock' : 'globe')} ${isPrivate(g) ? t.groupPrivate : t.groupPublic}</span>` : ''}
        ${g.city ? `<span>${icon('map-pin')} ${esc(g.city)}</span>` : ''}
        ${g.category ? `<span>${icon(CAT_ICON[g.category] || 'tag')} ${esc(catLabel(g.category))}</span>` : ''}
        ${!g.official && g.members ? `<span>${icon('users')} ${t.members(memberCount(g))}</span>` : ''}
      </span>
      <span class="group-foot">
        <span class="group-count" id="gc-${esc(g.id)}">…</span>
        ${g.official ? '' : `<button class="btn-join ${esc(isMember(g) ? 'joined' : '')}" data-join="${esc(g.id)}">${joinLabel(g)}</button>`}
      </span>
    </div>`).join('');
  $('btn-groups-retry')?.addEventListener('click', () => renderGroups());
  // Post counts fill in behind the cards; each read is bounded and
  // a failure clears the «…» placeholder instead of leaving it.
  list.forEach(async g => {
    const el = $(`gc-${g.id}`);
    try {
      const n = await withTimeout(Data.getGroupCount(g.id), 4000);
      if (el && document.contains(el)) el.textContent = postsText(n, curLang);
    } catch { if (el && document.contains(el)) el.textContent = ''; }
  });
}

async function renderMostMentioned() {
  const box = $('most-mentioned');
  try {
    allPostsCache = await withTimeout(Data.getAllPosts(Object.values(S.groups).filter(g => !isPrivate(g) || isMember(g)).map(g => g.id)), 8000);
    const weekAgo = Date.now() - 7 * 86400000;
    const counts = {};
    for (const p of allPostsCache) if (p.storeId && p.ts >= weekAgo) counts[p.storeId] = (counts[p.storeId] || 0) + 1;
    const top = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 5);
    if (!top.length) { box.hidden = true; return; }
    box.hidden = false;
    $('mentioned-list').innerHTML = top.map(([sid, n]) => {
      const s = S.stores[sid]; if (!s) return '';
      return `<button class="mentioned-card" data-mentioned="${esc(sid)}">
        <span class="nm">${icon('store')} ${esc(s.name)}</span>
        <span class="ct">${bdi(t.mentions(n))} · ${t.viewOnMap}</span>
      </button>`;
    }).join('');
  } catch { box.hidden = true; }
}

/* ── activity badges (spec: مكتشف عروض / خبير أثاث …) ── */
export function badgesFor(userId, posts) {
  const mine = posts.filter(p => p.userId === userId);
  const badges = [];
  if (mine.filter(p => p.gid === 'deals').length >= 2) badges.push(t.badgeDealHunter);
  if (mine.filter(p => p.gid === 'furniture' || S.groups[p.gid]?.category === 'home').length >= 2) badges.push(t.badgeFurniture);
  if (mine.filter(p => p.gid === 'food' || S.groups[p.gid]?.category === 'food').length >= 3) badges.push(t.badgeFoodie);
  if (mine.length >= 5) badges.push(t.badgeActive);
  if (!badges.length && mine.length) badges.push(t.badgeNew);
  return badges;
}

/* ── group posts ── */
export async function openGroup(gid) {
  S.currentGroupId = gid;
  if (!S.groups[gid]) await loadGroups();
  const g = S.groups[gid] || { icon: 'users', name: gid };
  $('posts-group-ico').innerHTML = groupIcon(g);
  $('posts-group-title').textContent = g.name;
  $('posts-group-sub').textContent = g.desc || '';
  const cover = $('group-cover');
  if (g.cover) { cover.src = safeImg(g.cover); cover.hidden = false; } else cover.hidden = true;
  $('group-head-meta').innerHTML = g.official ? '' : `
    <span class="privacy-badge ${esc(isPrivate(g) ? 'priv' : '')}">${icon(isPrivate(g) ? 'lock' : 'globe')} ${isPrivate(g) ? t.groupPrivate : t.groupPublic}</span>
    <span>${icon('users')} ${t.members(memberCount(g))}</span>
    ${g.city ? `<span>${icon('map-pin')} ${esc(g.city)}</span>` : ''}
    ${g.category ? `<span>${icon(CAT_ICON[g.category] || 'tag')} ${esc(catLabel(g.category))}</span>` : ''}
    <button class="btn-soft small" id="btn-share-group">${icon('link')} ${t.shareGroup}</button>`;
  $('btn-share-group')?.addEventListener('click', async () => {
    const url = `${location.origin}${location.pathname}#group/${gid}`;
    try { await navigator.clipboard.writeText(url); toast(t.linkCopied); }
    catch { shareText(g.name, url); }
  });
  const rulesBox = $('group-rules-box');
  if (g.rules) { rulesBox.innerHTML = `<b>${icon('file-text')} ${t.groupRulesTitle}</b>${esc(g.rules)}`; rulesBox.hidden = false; }
  else rulesBox.hidden = true;
  renderJoinRequests(g);
  const joinBtn = $('btn-join-group');
  joinBtn.hidden = !!g.official;
  joinBtn.textContent = joinLabel(g);
  joinBtn.className = `btn-join ${isMember(g) ? 'joined' : ''}`;
  $('btn-edit-group').hidden = !canModerate(g) || !!g.official;
  $('btn-new-post').style.display = (isPrivate(g) && !isMember(g)) ? 'none' : '';
  showScreen('group-posts');
  $('btn-load-more').hidden = true;
  if (isPrivate(g) && !isMember(g)) {
    $('posts-list').innerHTML = emptyState('lock', t.privateLocked, g.rules ? '' : '');
    return;
  }
  $('posts-list').innerHTML = skeletonCards(3);
  try {
    // Round 25: bounded — a stalled transport lands on the error
    // state with Retry within 8s, never an endless spinner.
    const posts = await withTimeout(Data.loadPosts(gid), 8000);
    S.postsShown = POSTS_PAGE;
    renderPosts(posts);
  } catch {
    $('posts-list').innerHTML = emptyState('x-circle', t.loadErr, '', `<br><button class="btn-soft" id="btn-posts-retry">${t.retryLoad}</button>`);
    $('btn-posts-retry')?.addEventListener('click', () => openGroup(gid));
  }
}

function renderJoinRequests(g) {
  const box = $('group-requests');
  const reqs = Object.entries(g.joinRequests || {});
  if (!canModerate(g) || !reqs.length) { box.hidden = true; box.innerHTML = ''; return; }
  box.hidden = false;
  box.innerHTML = `<b>${t.joinRequests(reqs.length)}</b>` + reqs.map(([ruid, r]) => `
    <div class="req-row"><span class="who">${icon('user')} ${esc(r.alias || ruid)}</span>
      <button class="btn-primary small" data-approve="${esc(ruid)}">${t.approve}</button>
      <button class="btn-soft small" data-reject="${esc(ruid)}">${t.reject}</button>
    </div>`).join('');
  box.querySelectorAll('[data-approve]').forEach(b => b.addEventListener('click', async () => {
    try { await Data.approveJoin(g.id, b.dataset.approve); toast(t.approved); }
    catch (e) { toast(saveErrText(e)); return; }
    await loadGroups(); openGroup(g.id);
  }));
  box.querySelectorAll('[data-reject]').forEach(b => b.addEventListener('click', async () => {
    try { await Data.rejectJoin(g.id, b.dataset.reject); toast(t.rejected); }
    catch (e) { toast(saveErrText(e)); return; }
    await loadGroups(); openGroup(g.id);
  }));
}

function postHTML(p) {
  const liked = !!(p.likes && p.likes[uid()]);
  const img = safeImg(p.imageUrl);
  const store = p.storeId ? S.stores[p.storeId] : null;
  const badges = badgesFor(p.userId, allPostsCache);
  const commentCount = p.comments ? Object.keys(p.comments).length : 0;
  const wa = store?.whatsapp ? String(store.whatsapp).replace(/[^0-9]/g, '') : '';
  return `<article class="post-card" id="post-${esc(p.id)}">
    <div class="post-head">
      <span class="post-avatar">${esc((p.alias || '?').charAt(0).toUpperCase())}</span>
      <span style="flex:1;min-width:0">
        <span class="post-alias">${bdi(p.alias || t.guest)} ${badges[0] ? `<span class="user-badge">${esc(badges[0])}</span>` : ''}</span><br>
        <span class="post-time" title="${esc(exactDate(p.ts))}">${timeSince(p.ts, curLang)}</span>
      </span>
      ${canModerate(p) ? `<button class="btn-icon-sm del" data-del-post="${esc(p.id)}" aria-label="${esc(t.delPost)}" title="${esc(t.delPost)}">${icon('trash')}</button>` : ''}
    </div>
    <div class="post-body">
      ${p.stars ? `<div class="post-stars">${starsHTML(p.stars)}</div>` : ''}
      <div class="post-text">${esc(p.text || '')}</div>
      ${img ? `<img class="post-img" src="${esc(img)}" alt="" loading="lazy">` : ''}
      ${store ? `<button class="post-store-link" data-post-store="${esc(p.storeId)}">
        <span>${icon('store')}</span>
        <span class="nm">${esc(store.name)} ${store.isVip ? `<span class="vip-badge">${t.vipBadge}</span>` : ''}</span>
        <span class="go">${icon('map-pin')} ${t.viewOnMap}</span><span class="menu-arrow">${icon('chevron-right')}</span>
      </button>` : ''}
    </div>
    <div class="post-actions">
      ${store ? `<button class="post-act primary" data-post-gps="${esc(p.storeId)}">${icon('compass')} ${t.gpsBtn}</button>` : ''}
      ${wa ? `<a class="post-act wa" href="https://wa.me/${esc(wa)}" target="_blank" rel="noopener">${icon('message-circle')} ${t.waBtn}</a>` : ''}
      <button class="post-act" data-comments="${esc(p.id)}">${icon('message-circle')} ${commentCount || ''}</button>
      <button class="post-act" data-share-post="${esc(p.id)}">${icon('share')} ${t.sharePost}</button>
    </div>
    <div class="post-foot">
      <button class="btn-like ${esc(liked ? 'liked' : '')}" data-like="${esc(p.id)}">
        <span class="like-ico">${icon(liked ? 'heart-filled' : 'heart')}</span>
        <span class="like-count">${p.likeCount || ''}</span>
      </button>
    </div>
  </article>`;
}
function renderPosts(posts) {
  const shown = posts.slice(0, S.postsShown);
  $('posts-list').innerHTML = posts.length
    ? shown.map(postHTML).join('')
    : emptyState('message-circle', t.noPosts, t.beFirst);
  $('btn-load-more').hidden = posts.length <= S.postsShown;
}

/* ── comments ── */
async function openComments(postId) {
  currentCommentsPost = postId;
  $('comment-input').value = '';
  $('comment-input').placeholder = t.addComment;
  openSheet('comments-sheet');
  await renderComments();
}
async function renderComments() {
  const gid = S.currentGroupId, postId = currentCommentsPost;
  $('comments-list').innerHTML = `<div class="spinner"></div>`;
  try {
    const comments = await Data.loadComments(gid, postId);
    const posts = await Data.loadPosts(gid);
    const post = posts.find(p => p.id === postId);
    const storeOwner = post?.storeId ? S.stores[post.storeId]?.owner : null;
    $('comments-list').innerHTML = comments.length ? comments.map(c => {
      const official = storeOwner && c.userId === storeOwner;
      const canDel = c.userId === uid() || S.groups[gid]?.owner === uid() || isAdmin();
      return `<div class="comment-item">
        <span class="post-avatar">${esc((c.alias || '?').charAt(0).toUpperCase())}</span>
        <span class="comment-body">
          <span class="post-alias">${bdi(c.alias || t.guest)}</span>
          <span class="post-time"> · ${timeSince(c.ts, curLang)}</span>
          <span class="comment-text" style="display:block">${esc(c.text)}</span>
          ${official ? `<span class="official-reply"><b>${icon('store')} ${t.replyOfficial}</b></span>` : ''}
        </span>
        ${canDel ? `<button class="btn-icon-sm del" data-del-comment="${esc(c.id)}" aria-label="${esc(t.deleteComment)}" title="${esc(t.deleteComment)}">${icon('trash')}</button>` : ''}
      </div>`;
    }).join('') : emptyState('message-circle', t.noComments);
  } catch { $('comments-list').innerHTML = emptyState('x-circle', t.loadErr); }
}
async function submitComment() {
  const text = $('comment-input').value.trim();
  if (!text) return;
  const customAlias = localStorage.getItem('lango_alias_custom');
  try {
    await Data.addComment(S.currentGroupId, currentCommentsPost, {
      alias: customAlias || getAlias(), userId: uid(), text, ts: Date.now()
    });
    $('comment-input').value = '';
    await renderComments();
  } catch (e) { toast(saveErrText(e)); }
}

/* ── create / edit group (Facebook-style free form) ── */
let editingGid = null, groupPrivacy = 'public', pendingCoverData = null;
const GROUP_TEMPLATES = [
  { key: 'tplDeals', icon: 'tag', category: 'general', desc: '' },
  { key: 'tplCity', icon: 'building', category: '', desc: '' },
  { key: 'tplFood', icon: 'utensils', category: 'food', desc: '' }
];
function setGroupPrivacy(pv) {
  groupPrivacy = pv === 'private' ? 'private' : 'public';
  $('g-priv-public').classList.toggle('active', groupPrivacy === 'public');
  $('g-priv-private').classList.toggle('active', groupPrivacy === 'private');
  $('g-priv-hint').textContent = groupPrivacy === 'private' ? t.groupPrivateHint : t.groupPublicHint;
}
function openGroupForm(gid = null) {
  editingGid = gid;
  const g = gid ? S.groups[gid] : null;
  $('g-form-title').textContent = g ? t.editGroup : t.createGroup;
  $('btn-create-group-submit').textContent = g ? t.saveGroup : t.createGroup;
  // Owner/admin delete lives in the edit form (Facebook-style manage area).
  $('btn-delete-group').hidden = !(g && canModerate(g) && !g.official);
  $('g-templates').innerHTML = g ? '' : `<span class="sheet-sub" style="width:100%">${t.templates}</span>` +
    GROUP_TEMPLATES.map((tpl, i) => `<button class="tpl-chip" data-tpl="${esc(i)}">${icon(tpl.icon)} ${t[tpl.key]}</button>`).join('');
  $('g-templates').querySelectorAll('[data-tpl]').forEach(b => b.addEventListener('click', () => {
    const tpl = GROUP_TEMPLATES[+b.dataset.tpl];
    $('g-name').value = t[tpl.key]; pickedIcon = tpl.icon;
    $('g-icons').querySelectorAll('[data-icon]').forEach(x => x.classList.toggle('on', x.dataset.icon === tpl.icon));
    if (tpl.category) $('g-cat').value = tpl.category;
  }));
  $('g-name').value = g?.name || ''; $('g-desc').value = g?.desc || ''; $('g-rules').value = g?.rules || '';
  $('g-cat').innerHTML = `<option value="">${t.noCategory}</option>` +
    CATEGORY_IDS.filter(c => c !== 'all').map(c => `<option value="${esc(c)}">${esc(catLabel(c))}</option>`).join('');
  $('g-cat').value = g?.category || '';
  setGroupPrivacy(g?.privacy || 'public');
  pendingCoverData = g?.cover || null;
  const cp = $('g-cover-preview');
  if (pendingCoverData) { cp.src = safeImg(pendingCoverData); cp.hidden = false; $('g-cover-ph').hidden = true; }
  else { cp.hidden = true; $('g-cover-ph').hidden = false; }
  groupCity = null;
  $('g-city-chosen').textContent = g?.city ? t.cityChosen(g.city) : '';
  mountCityPicker($('g-city-picker'), {
    gps: S.loc?.lat ? { lat: S.loc.lat, lng: S.loc.lng } : null,
    onPick: c => { groupCity = c; const { main, sub } = cityLabel(c); $('g-city-chosen').textContent = t.cityChosen(main + (sub ? ` · ${sub}` : '')); }
  });
  pickedIcon = groupIconName(g?.icon || 'tag');
  $('g-icons').innerHTML = GROUP_ICONS.map(i => `<button class="icon-pick ${esc(i === pickedIcon ? 'on' : '')}" data-icon="${esc(i)}" aria-label="${esc(t.groupIcon)}" title="${esc(t.groupIcon)}">${icon(i)}</button>`).join('');
  // Start at the top so the «إنشاء مجموعة» header is fully visible —
  // a retained scroll position from a previous open pushed it off-screen.
  const gfScroll = $('group-form-sheet')?.querySelector('.sheet-scroll');
  if (gfScroll) gfScroll.scrollTop = 0;
  openSheet('group-form-sheet');
}
function openCreateGroup() { openGroupForm(null); }
async function submitGroup() {
  const name = $('g-name').value.trim();
  if (!name) { toast(t.errGroupName); return; }
  const btn = $('btn-create-group-submit');
  setBusy(btn, true, t.saving);
  const payload = {
    name, desc: $('g-desc').value.trim(), icon: pickedIcon,
    cover: pendingCoverData || '', privacy: groupPrivacy,
    rules: $('g-rules').value.trim(),
    category: $('g-cat').value,
    city: groupCity ? (curLang === 'ar' && groupCity.ar ? groupCity.ar : groupCity.name) : (editingGid ? (S.groups[editingGid]?.city || '') : '')
  };
  try {
    if (editingGid) {
      await Data.updateGroup(editingGid, payload);
      closeSheet('group-form-sheet'); toast(t.groupUpdated);
      await loadGroups(); openGroup(editingGid);
    } else {
      const gid = await Data.createGroup({ ...payload, owner: uid(), created_at: Date.now() });
      closeSheet('group-form-sheet'); toast(t.groupCreated);
      S.commTab = 'mine'; syncCommTabs();
      await renderGroups();
      openGroup(gid);
    }
  } catch (e) { toast(saveErrText(e)); }
  finally { setBusy(btn, false); }
}
function joinLabel(g) {
  if (isMember(g)) return t.joinedGroup;
  if (isPrivate(g)) return myRequest(g) ? t.requestPending : t.requestJoin;
  return t.joinGroup;
}
async function toggleJoin(gid) {
  const g = S.groups[gid];
  if (!g || g.official) return;
  try {
    if (isMember(g)) { await Data.leaveGroup(gid, uid()); toast(t.groupLeft); }
    else if (isPrivate(g)) {
      if (myRequest(g)) { await Data.cancelJoinRequest(gid, uid()); toast(t.requestCancelled); }
      else { await Data.requestJoin(gid, uid(), getAlias()); toast(t.requestSent); }
    }
    else { await Data.joinGroup(gid, uid()); toast(t.groupJoined); }
    await renderGroups();
    if (S.currentGroupId === gid && $('group-posts').classList.contains('active')) openGroup(gid);
  } catch (e) { toast(saveErrText(e)); }
}
function syncCommTabs() {
  $('tab-explore').classList.toggle('active', S.commTab === 'explore');
  $('tab-mine').classList.toggle('active', S.commTab === 'mine');
}

/* ── new post ── */
function openNewPost() {
  linkedStoreId = null; pendingPostImgData = null;
  $('post-text').value = '';
  $('post-alias').value = localStorage.getItem('lango_alias_custom') || '';
  $('post-store-preview').hidden = true;
  $('btn-link-store').style.display = '';
  $('post-img-preview').hidden = true;
  $('post-img-hint').textContent = t.tapAddImage;
  $('post-img-file').value = '';
  $('post-group-name').textContent = S.groups[S.currentGroupId]?.name || '';
  postStars.set(0);
  openSheet('post-sheet');
}
function filterPicker() {
  const q = ($('picker-search').value || '').toLowerCase();
  const stores = Object.entries(S.stores)
    .filter(([, s]) => !s.suspended && (!q || (s.name || '').toLowerCase().includes(q)))
    .slice(0, 30);
  $('picker-list').innerHTML = stores.length ? stores.map(([id, s]) => `
    <button class="fav-card" data-pick="${esc(id)}">
      <span class="fav-ico">${icon('store')}</span>
      <span class="fav-info"><span class="fav-name">${esc(s.name)}</span>
      <span class="fav-addr">${s.location?.address_name ? `${icon('map-pin')} ${esc(s.location.address_name)}` : ''}</span></span>
    </button>`).join('') : emptyState('search', t.noResults);
}
async function submitPost() {
  const text = $('post-text').value.trim();
  if (!text) { toast(t.writeFirst); return; }
  const btn = $('btn-submit-post');
  setBusy(btn, true, t.publishing);
  let imageUrl = null;
  if (pendingPostImgData) imageUrl = pendingPostImgData;
  const customAlias = $('post-alias').value.trim();
  if (customAlias) localStorage.setItem('lango_alias_custom', customAlias);
  try {
    await Data.addPost(S.currentGroupId, {
      alias: customAlias || getAlias(), userId: uid(),
      text, stars: postStars.get() || null, imageUrl,
      storeId: linkedStoreId || null,
      storeName: linkedStoreId ? S.stores[linkedStoreId]?.name || null : null,
      ts: Date.now(), likeCount: 0
    });
    closeSheet('post-sheet');
    toast(t.posted);
    openGroup(S.currentGroupId);
    renderGroups();
  } catch (e) {
    toast(saveErrText(e));
  } finally { setBusy(btn, false); }
}

export function initCommunityEvents() {
  postStars = buildStars($('post-stars'), null, 0);
  $('tab-explore').addEventListener('click', () => { S.commTab = 'explore'; syncCommTabs(); renderGroups(); });
  $('tab-mine').addEventListener('click', () => { S.commTab = 'mine'; syncCommTabs(); renderGroups(); });
  $('btn-create-group').addEventListener('click', openCreateGroup);
  $('btn-edit-group').addEventListener('click', () => openGroupForm(S.currentGroupId));
  $('g-priv-public').addEventListener('click', () => setGroupPrivacy('public'));
  $('g-priv-private').addEventListener('click', () => setGroupPrivacy('private'));
  $('g-cover-input').addEventListener('change', async e => {
    const f = e.target.files?.[0]; e.target.value = '';
    if (!f) return;
    try {
      const r = await pickAndProcessImage(f, { aspect: '16:9' });
      if (!r) return; // cancelled in the editor
      pendingCoverData = r.dataUrl;
      const cp = $('g-cover-preview'); cp.src = r.dataUrl; cp.hidden = false; $('g-cover-ph').hidden = true;
    } catch { toast(t.uploadFail); }
  });
  $('btn-create-group-submit').addEventListener('click', submitGroup);
  // Delete uses an in-app confirm modal: native confirm() silently returns
  // false in some webviews/PWA shells, which made the button look dead.
  $('btn-delete-group').addEventListener('click', e => {
    e.preventDefault();
    if (!editingGid) return;
    const g = S.groups[editingGid];
    $('del-group-text').textContent = `${t.delGroupConfirm}${g?.name ? ` «${g.name}»` : ''}`;
    $('del-group-modal').hidden = false;
  });
  $('del-group-cancel').addEventListener('click', e => {
    e.preventDefault();
    $('del-group-modal').hidden = true;
  });
  $('del-group-modal').addEventListener('click', e => {
    if (e.target === $('del-group-modal')) $('del-group-modal').hidden = true; // tap outside = cancel
  });
  $('del-group-confirm').addEventListener('click', async e => {
    e.preventDefault();
    if (!editingGid) { $('del-group-modal').hidden = true; return; }
    const btn = $('del-group-confirm');
    setBusy(btn, true, t.saving);
    try {
      await Data.deleteGroup(editingGid); // removes groups/$gid + community/$gid
      $('del-group-modal').hidden = true;
      closeSheet('group-form-sheet');
      toast(t.groupDeleted);
      S.currentGroupId = null;
      showScreen('community');
      await renderGroups();
    } catch (err) { toast(saveErrText(err)); }
    finally { setBusy(btn, false); }
  });
  $('g-icons').addEventListener('click', e => {
    const b = e.target.closest('[data-icon]'); if (!b) return;
    pickedIcon = b.dataset.icon;
    $$('#g-icons .icon-pick').forEach(x => x.classList.toggle('on', x === b));
  });
  $('btn-join-group').addEventListener('click', () => toggleJoin(S.currentGroupId));
  $('btn-load-more').addEventListener('click', async () => {
    S.postsShown += POSTS_PAGE;
    renderPosts(await Data.loadPosts(S.currentGroupId));
  });
  $('btn-comment-submit').addEventListener('click', submitComment);
  $('comment-input').addEventListener('keydown', e => { if (e.key === 'Enter') submitComment(); });
  document.addEventListener('click', async e => {
    const join = e.target.closest('[data-join]');
    if (join) { e.stopPropagation(); toggleJoin(join.dataset.join); return; }
    const men = e.target.closest('[data-mentioned]');
    if (men) { showScreen('customer'); setTab('map'); document.body.dataset.tab = 'map'; const s = await ensureStore(men.dataset.mentioned); if (s) { flyToStore(men.dataset.mentioned); setTimeout(() => openDrawer(men.dataset.mentioned), 750); } return; }
    const g = e.target.closest('[data-group]');
    if (g) { openGroup(g.dataset.group); return; }
    const like = e.target.closest('[data-like]');
    if (like) {
      const postId = like.dataset.like;
      like.classList.add('popping'); heartPop(like.querySelector('.like-ico') || like);
      try {
        const { liked, count } = await Data.toggleLike(S.currentGroupId, postId, uid());
        like.classList.toggle('liked', liked);
        like.querySelector('.like-ico').innerHTML = icon(liked ? 'heart-filled' : 'heart');
        like.querySelector('.like-count').textContent = count || '';
      } catch (err) { console.warn('[LIKE]', err); }
      setTimeout(() => like.classList.remove('popping'), 400);
      return;
    }
    const cm = e.target.closest('[data-comments]');
    if (cm) { openComments(cm.dataset.comments); return; }
    const dc = e.target.closest('[data-del-comment]');
    if (dc) { await Data.deleteComment(S.currentGroupId, currentCommentsPost, dc.dataset.delComment); renderComments(); return; }
    const dp = e.target.closest('[data-del-post]');
    if (dp) {
      if (!confirm(t.delPostConfirm)) return;
      await Data.deletePost(S.currentGroupId, dp.dataset.delPost);
      toast(t.postDeleted);
      openGroup(S.currentGroupId); renderGroups();
      return;
    }
    const sp = e.target.closest('[data-share-post]');
    if (sp) {
      const card = document.getElementById(`post-${sp.dataset.sharePost}`);
      const text = card?.querySelector('.post-text')?.textContent || '';
      shareText('LanGo', `${text}\n— LanGo`);
      return;
    }
    const gps = e.target.closest('[data-post-gps]');
    if (gps) { showScreen('customer'); setTab('map'); document.body.dataset.tab = 'map'; const s = await ensureStore(gps.dataset.postGps); if (s) startNavigation(gps.dataset.postGps); return; }
    const ps = e.target.closest('[data-post-store]');
    if (ps) {
      showScreen('customer'); setTab('map'); document.body.dataset.tab = 'map';
      const s = await ensureStore(ps.dataset.postStore);
      if (s) { flyToStore(ps.dataset.postStore); setTimeout(() => openDrawer(ps.dataset.postStore), 750); }
      return;
    }
    const pick = e.target.closest('[data-pick]');
    if (pick) {
      linkedStoreId = pick.dataset.pick;
      $('post-store-name').textContent = S.stores[linkedStoreId]?.name || '';
      $('post-store-preview').hidden = false;
      $('btn-link-store').style.display = 'none';
      closeSheet('picker-sheet');
    }
  });
  $('btn-posts-back').addEventListener('click', () => { showScreen('community'); renderGroups(); });
  $('btn-new-post').addEventListener('click', openNewPost);
  $('btn-link-store').addEventListener('click', () => { $('picker-search').value = ''; filterPicker(); openSheet('picker-sheet'); });
  $('picker-search').addEventListener('input', filterPicker);
  $('btn-clear-post-store').addEventListener('click', () => {
    linkedStoreId = null; $('post-store-preview').hidden = true; $('btn-link-store').style.display = '';
  });
  $('post-img-file').addEventListener('change', async e => {
    const file = e.target.files[0]; e.target.value = ''; if (!file) return;
    try {
      const out = await pickAndProcessImage(file, { aspect: '4:5' });
      if (!out) return; // cancelled in the editor
      pendingPostImgData = out.dataUrl;
      const img = $('post-img-preview'); img.src = out.dataUrl; img.hidden = false;
      $('post-img-hint').textContent = `${out.width}×${out.height} · ${Math.round(out.bytes / 1024)} KB`;
    } catch { toast(t.uploadFail); }
  });
  $('btn-submit-post').addEventListener('click', submitPost);
  on('lang:changed', () => {
    renderGroups();
    // r13: group-form icon picker keeps its accessible names in sync
    if ($('g-icons')?.children.length) $('g-icons').innerHTML = GROUP_ICONS.map(i => `<button class="icon-pick ${esc(i === pickedIcon ? 'on' : '')}" data-icon="${esc(i)}" aria-label="${esc(t.groupIcon)}" title="${esc(t.groupIcon)}">${icon(i)}</button>`).join('');
    if ($('group-posts').classList.contains('active') && S.currentGroupId) openGroup(S.currentGroupId);
    else { // r13: clear stale AR-rendered posts/comments; they re-render on open
      $('posts-list').innerHTML = ''; $('comments-list').innerHTML = '';
      const ci = $('comment-input'); if (ci) ci.placeholder = t.addComment;
    }
  });
  // Admin status resolves async after sign-in — refresh moderation gates once known.
  // Auth identity (incl. anonymous restore) also changes "my groups" membership.
  on('auth:changed', () => {
    if ($('community')?.classList.contains('active')) renderGroups();
    if ($('group-posts').classList.contains('active') && S.currentGroupId) openGroup(S.currentGroupId);
  });
}
