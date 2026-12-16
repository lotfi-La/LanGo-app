// LanGo v2 — community flagship (Lotfi's spec): user-created groups, My/Explore tabs,
// join/leave, most-mentioned shops, post cards with GPS+WhatsApp, comments, share,
// moderation (author / group owner / admin), pagination 20, activity badges.
import { GROUPS, GROUP_ICONS, POSTS_PAGE, CITIES, CATEGORY_IDS, CAT_EMOJI } from './config.js';
import { S, emit, on } from './state.js';
import { $, $$, esc, bdi, num, safeImg, toast, timeSince, exactDate, postsText, getUserId, getAlias, compressToBase64, shareText } from './utils.js';
import { t, curLang, catLabel } from './i18n.js';
import { Data } from './data.js';
import { openSheet, closeSheet, showScreen, setTab, buildStars, emptyState, setBusy, skeletonCards } from './ui.js';
import { flyToStore, startNavigation } from './map.js';
import { openDrawer } from './stores.js';

let postStars = null, linkedStoreId = null, pendingPostImg = null;
let allPostsCache = [];
let currentCommentsPost = null;
let pickedIcon = '🏷️';
const uid = () => S.user?.uid || getUserId();
const isAdmin = () => !!S.isAdmin; // cached from RTDB admins/<uid> at sign-in (Data.isAdmin)

/* ── groups merging: official seeds + user-created ── */
export async function loadGroups() {
  const custom = await Data.getGroups().catch(() => ({}));
  S.groups = {};
  for (const g of GROUPS) S.groups[g.id] = { id: g.id, icon: g.icon, name: t.groups[g.id][0], desc: t.groups[g.id][1], official: true, owner: null, members: {} };
  for (const [gid, g] of Object.entries(custom)) S.groups[gid] = { id: gid, ...g, official: false };
  S.myGroups = new Set(Object.values(S.groups)
    .filter(g => g.owner === uid() || (g.members && g.members[uid()]) || g.official && localStorage.getItem(`lango_joined_${g.id}`))
    .map(g => g.id));
  return S.groups;
}
const memberCount = g => Object.keys(g.members || {}).length + (g.official ? 0 : 0);
const isMember = g => S.myGroups.has(g.id);

export async function renderGroups() {
  const grid = $('groups-grid'); if (!grid) return;
  if (!Object.keys(S.groups || {}).length) grid.innerHTML = skeletonCards(3);
  await loadGroups();
  renderMostMentioned();
  const list = Object.values(S.groups).filter(g => S.commTab === 'explore' || isMember(g));
  if (!list.length) {
    grid.innerHTML = emptyState('👥', t.noMyGroups, t.noMyGroupsSub);
    return;
  }
  grid.innerHTML = list.map(g => `
    <div class="group-card" data-group="${g.id}" role="button" tabindex="0">
      <span class="group-ico">${esc(g.icon || '👥')}</span>
      <span class="group-name">${esc(g.name)} ${g.official ? `<span class="badge-official">${t.officialGroup}</span>` : ''}</span>
      <span class="group-desc">${esc(g.desc || '')}</span>
      <span class="group-meta">
        ${g.city ? `<span>📍 ${esc(g.city)}</span>` : ''}
        ${g.category ? `<span>${CAT_EMOJI[g.category] || ''} ${esc(catLabel(g.category))}</span>` : ''}
        ${!g.official && g.members ? `<span>👥 ${t.members(memberCount(g))}</span>` : ''}
      </span>
      <span class="group-foot">
        <span class="group-count" id="gc-${g.id}">…</span>
        ${g.official ? '' : `<button class="btn-join ${isMember(g) ? 'joined' : ''}" data-join="${g.id}">${isMember(g) ? t.joinedGroup : t.joinGroup}</button>`}
      </span>
    </div>`).join('');
  await Promise.all(list.map(async g => {
    try {
      const n = await Data.getGroupCount(g.id);
      const el = $(`gc-${g.id}`); if (el) el.textContent = postsText(n, curLang);
    } catch { /* ignore */ }
  }));
}

async function renderMostMentioned() {
  const box = $('most-mentioned');
  try {
    allPostsCache = await Data.getAllPosts();
    const weekAgo = Date.now() - 7 * 86400000;
    const counts = {};
    for (const p of allPostsCache) if (p.storeId && p.ts >= weekAgo) counts[p.storeId] = (counts[p.storeId] || 0) + 1;
    const top = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 5);
    if (!top.length) { box.hidden = true; return; }
    box.hidden = false;
    $('mentioned-list').innerHTML = top.map(([sid, n]) => {
      const s = S.stores[sid]; if (!s) return '';
      return `<button class="mentioned-card" data-mentioned="${sid}">
        <span class="nm">🏪 ${esc(s.name)}</span>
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
  const g = S.groups[gid] || { icon: '👥', name: gid };
  $('posts-group-ico').textContent = g.icon || '👥';
  $('posts-group-title').textContent = g.name;
  $('posts-group-sub').textContent = g.desc || '';
  const joinBtn = $('btn-join-group');
  joinBtn.hidden = !!g.official;
  joinBtn.textContent = isMember(g) ? t.joinedGroup : t.joinGroup;
  joinBtn.className = `btn-join ${isMember(g) ? 'joined' : ''}`;
  showScreen('group-posts');
  $('posts-list').innerHTML = `<div class="spinner"></div>`;
  $('btn-load-more').hidden = true;
  try {
    const posts = await Data.loadPosts(gid);
    S.postsShown = POSTS_PAGE;
    renderPosts(posts);
  } catch {
    $('posts-list').innerHTML = emptyState('❌', t.loadErr, '', `<br><button class="btn-soft" id="btn-posts-retry">${t.retryLoad}</button>`);
    $('btn-posts-retry')?.addEventListener('click', () => openGroup(gid));
  }
}
function canModerate(p) {
  const g = S.groups[S.currentGroupId];
  return p.userId === uid() || g?.owner === uid() || isAdmin();
}
function postHTML(p) {
  const liked = !!(p.likes && p.likes[uid()]);
  const img = safeImg(p.imageUrl);
  const store = p.storeId ? S.stores[p.storeId] : null;
  const badges = badgesFor(p.userId, allPostsCache);
  const commentCount = p.comments ? Object.keys(p.comments).length : 0;
  const wa = store?.whatsapp ? String(store.whatsapp).replace(/[^0-9]/g, '') : '';
  return `<article class="post-card" id="post-${p.id}">
    <div class="post-head">
      <span class="post-avatar">${esc((p.alias || '?').charAt(0).toUpperCase())}</span>
      <span style="flex:1;min-width:0">
        <span class="post-alias">${bdi(p.alias || t.guest)} ${badges[0] ? `<span class="user-badge">${esc(badges[0])}</span>` : ''}</span><br>
        <span class="post-time" title="${esc(exactDate(p.ts))}">${timeSince(p.ts, curLang)}</span>
      </span>
      ${canModerate(p) ? `<button class="btn-icon-sm del" data-del-post="${p.id}" aria-label="${esc(t.delPost)}">🗑️</button>` : ''}
    </div>
    <div class="post-body">
      ${p.stars ? `<div class="post-stars">${'⭐'.repeat(p.stars)}${'☆'.repeat(5 - p.stars)}</div>` : ''}
      <div class="post-text">${esc(p.text || '')}</div>
      ${img ? `<img class="post-img" src="${esc(img)}" alt="" loading="lazy" onerror="this.remove()">` : ''}
      ${store ? `<button class="post-store-link" data-post-store="${p.storeId}">
        <span style="font-size:18px">🏪</span>
        <span class="nm">${esc(store.name)} ${store.isVip ? `<span class="vip-badge">${t.vipBadge}</span>` : ''}</span>
        <span class="go">📍 ${t.viewOnMap}</span><span class="menu-arrow">›</span>
      </button>` : ''}
    </div>
    <div class="post-actions">
      ${store ? `<button class="post-act primary" data-post-gps="${p.storeId}">${t.gpsBtn}</button>` : ''}
      ${wa ? `<a class="post-act wa" href="https://wa.me/${wa}" target="_blank" rel="noopener">${t.waBtn}</a>` : ''}
      <button class="post-act" data-comments="${p.id}">💬 ${commentCount || ''}</button>
      <button class="post-act" data-share-post="${p.id}">↗ ${t.sharePost}</button>
    </div>
    <div class="post-foot">
      <button class="btn-like ${liked ? 'liked' : ''}" data-like="${p.id}">
        <span class="like-ico">${liked ? '❤️' : '🤍'}</span>
        <span class="like-count">${p.likeCount || ''}</span>
      </button>
    </div>
  </article>`;
}
function renderPosts(posts) {
  const shown = posts.slice(0, S.postsShown);
  $('posts-list').innerHTML = posts.length
    ? shown.map(postHTML).join('')
    : emptyState('💬', t.noPosts, t.beFirst);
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
          ${official ? `<span class="official-reply"><b>🏪 ${t.replyOfficial}</b></span>` : ''}
        </span>
        ${canDel ? `<button class="btn-icon-sm del" data-del-comment="${c.id}" aria-label="Delete">🗑️</button>` : ''}
      </div>`;
    }).join('') : emptyState('💬', t.noComments);
  } catch { $('comments-list').innerHTML = emptyState('❌', t.loadErr); }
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
  } catch (e) { toast(t.saveErr + (e.message || '')); }
}

/* ── create group ── */
function openCreateGroup() {
  $('g-name').value = ''; $('g-desc').value = '';
  $('g-cat').innerHTML = CATEGORY_IDS.filter(c => c !== 'all').map(c => `<option value="${c}">${CAT_EMOJI[c]} ${esc(catLabel(c))}</option>`).join('');
  $('g-city').innerHTML = CITIES.map(c => `<option value="${esc(c.name)}">${esc(c.name)}</option>`).join('');
  pickedIcon = '🏷️';
  $('g-icons').innerHTML = GROUP_ICONS.map(i => `<button class="icon-pick ${i === pickedIcon ? 'on' : ''}" data-icon="${i}">${i}</button>`).join('');
  openSheet('group-form-sheet');
}
async function submitGroup() {
  const name = $('g-name').value.trim();
  if (!name) { toast(t.errGroupName); return; }
  const btn = $('btn-create-group-submit');
  setBusy(btn, true, t.saving);
  try {
    const gid = await Data.createGroup({
      name, desc: $('g-desc').value.trim(), icon: pickedIcon,
      category: $('g-cat').value, city: $('g-city').value,
      owner: uid(), created_at: Date.now()
    });
    closeSheet('group-form-sheet');
    toast(t.groupCreated);
    S.commTab = 'mine'; syncCommTabs();
    await renderGroups();
    openGroup(gid);
  } catch (e) { toast(t.saveErr + (e.message || '')); }
  finally { setBusy(btn, false); }
}
async function toggleJoin(gid) {
  const g = S.groups[gid];
  if (!g || g.official) return;
  try {
    if (isMember(g)) { await Data.leaveGroup(gid, uid()); toast(t.groupLeft); }
    else { await Data.joinGroup(gid, uid()); toast(t.groupJoined); }
    await renderGroups();
    if (S.currentGroupId === gid && $('group-posts').classList.contains('active')) openGroup(gid);
  } catch (e) { toast(t.saveErr + (e.message || '')); }
}
function syncCommTabs() {
  $('tab-explore').classList.toggle('active', S.commTab === 'explore');
  $('tab-mine').classList.toggle('active', S.commTab === 'mine');
}

/* ── new post ── */
function openNewPost() {
  linkedStoreId = null; pendingPostImg = null;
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
    <button class="fav-card" data-pick="${id}">
      <span class="fav-ico">🏪</span>
      <span class="fav-info"><span class="fav-name">${esc(s.name)}</span>
      <span class="fav-addr">${s.location?.address_name ? '📍 ' + esc(s.location.address_name) : ''}</span></span>
    </button>`).join('') : emptyState('🔍', t.noResults);
}
async function submitPost() {
  const text = $('post-text').value.trim();
  if (!text) { toast(t.writeFirst); return; }
  const btn = $('btn-submit-post');
  setBusy(btn, true, t.publishing);
  let imageUrl = null;
  if (pendingPostImg) { try { imageUrl = await compressToBase64(pendingPostImg, 700, 0.78); } catch { /* post without image */ } }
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
    toast(t.saveErr + (e.message || ''));
  } finally { setBusy(btn, false); }
}

export function initCommunityEvents() {
  postStars = buildStars($('post-stars'), null, 0);
  $('tab-explore').addEventListener('click', () => { S.commTab = 'explore'; syncCommTabs(); renderGroups(); });
  $('tab-mine').addEventListener('click', () => { S.commTab = 'mine'; syncCommTabs(); renderGroups(); });
  $('btn-create-group').addEventListener('click', openCreateGroup);
  $('btn-create-group-submit').addEventListener('click', submitGroup);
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
    if (men) { showScreen('customer'); setTab('map'); flyToStore(men.dataset.mentioned); setTimeout(() => openDrawer(men.dataset.mentioned), 750); return; }
    const g = e.target.closest('[data-group]');
    if (g) { openGroup(g.dataset.group); return; }
    const like = e.target.closest('[data-like]');
    if (like) {
      const postId = like.dataset.like;
      like.classList.add('popping');
      try {
        const { liked, count } = await Data.toggleLike(S.currentGroupId, postId, uid());
        like.classList.toggle('liked', liked);
        like.querySelector('.like-ico').textContent = liked ? '❤️' : '🤍';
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
      shareText('LanGo', `💬 ${text}\n— LanGo`);
      return;
    }
    const gps = e.target.closest('[data-post-gps]');
    if (gps) { showScreen('customer'); setTab('map'); startNavigation(gps.dataset.postGps); return; }
    const ps = e.target.closest('[data-post-store]');
    if (ps) {
      showScreen('customer'); setTab('map');
      flyToStore(ps.dataset.postStore);
      setTimeout(() => openDrawer(ps.dataset.postStore), 750);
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
  $('post-img-file').addEventListener('change', e => {
    const file = e.target.files[0]; if (!file) return;
    pendingPostImg = file;
    const r = new FileReader();
    r.onload = ev => { const img = $('post-img-preview'); img.src = ev.target.result; img.hidden = false; $('post-img-hint').textContent = file.name; };
    r.readAsDataURL(file);
  });
  $('btn-submit-post').addEventListener('click', submitPost);
  on('lang:changed', () => {
    renderGroups();
    if ($('group-posts').classList.contains('active') && S.currentGroupId) openGroup(S.currentGroupId);
  });
  // Admin status resolves async after sign-in — refresh moderation gates once known.
  on('auth:changed', () => {
    if ($('group-posts').classList.contains('active') && S.currentGroupId) openGroup(S.currentGroupId);
  });
}
