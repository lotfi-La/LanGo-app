// LanGo v2 — Instagram-style upload image editor.
// After picking a file: drag to position, pinch/slider/wheel zoom, aspect
// presets (حر / 1:1 / 4:5 / 16:9), rotate 90°, live preview of the exact
// result. Confirm returns a cropped File that then runs through the
// existing pipeline (processImageFile: 1200px cap, q0.82). «بدون قص»
// returns the original file; cancel returns null.
import { $, processImageFile } from './utils.js';
import { t } from './i18n.js';

const ASPECTS = { 'free': null, '1:1': 1, '4:5': 4 / 5, '16:9': 16 / 9 };
let session = null; // { resolve, img, natW, natH, rot, zoom, ox, oy, aspect, file }

function rotDims() {
  const s = session;
  return (s.rot % 180 === 0) ? { w: s.natW, h: s.natH } : { w: s.natH, h: s.natW };
}
function frameSize() {
  const stage = $('ie-stage');
  const maxW = Math.min(stage.clientWidth - 8, 560);
  const maxH = Math.max(180, stage.clientHeight - 8);
  const rd = rotDims();
  const ar = ASPECTS[session.aspect] || (rd.w / rd.h);
  let w = maxW, h = w / ar;
  if (h > maxH) { h = maxH; w = h * ar; }
  return { w: Math.round(w), h: Math.round(h) };
}
function baseScale(fw, fh) {
  const rd = rotDims();
  return Math.max(fw / rd.w, fh / rd.h); // cover-fit
}
function clampOffsets(fw, fh) {
  const s = session, rd = rotDims(), f = baseScale(fw, fh) * s.zoom;
  const maxX = Math.max(0, (rd.w * f - fw) / 2);
  const maxY = Math.max(0, (rd.h * f - fh) / 2);
  s.ox = Math.min(maxX, Math.max(-maxX, s.ox));
  s.oy = Math.min(maxY, Math.max(-maxY, s.oy));
}
function draw() {
  const s = session; if (!s || !s.img) return;
  const { w: fw, h: fh } = frameSize();
  const canvas = $('ie-canvas');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (canvas.width !== fw * dpr || canvas.height !== fh * dpr) {
    canvas.width = fw * dpr; canvas.height = fh * dpr;
    canvas.style.width = fw + 'px'; canvas.style.height = fh + 'px';
    const grid = document.querySelector('.ie-grid');
    const cr = canvas.getBoundingClientRect(), sr = $('ie-stage').getBoundingClientRect();
    grid.style.left = (cr.left - sr.left) + 'px'; grid.style.top = (cr.top - sr.top) + 'px';
    grid.style.width = fw + 'px'; grid.style.height = fh + 'px';
  }
  clampOffsets(fw, fh);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, fw, fh);
  const f = baseScale(fw, fh) * s.zoom;
  ctx.translate(fw / 2 + s.ox, fh / 2 + s.oy);
  ctx.rotate(s.rot * Math.PI / 180);
  ctx.scale(f, f);
  ctx.drawImage(s.img, -s.natW / 2, -s.natH / 2);
  const rd = rotDims();
  const outW = Math.round(fw / f), outH = Math.round(fh / f);
  $('ie-dims').textContent = `${outW}×${outH}`;
  s._out = { w: outW, h: outH, f };
}
function renderOutput() {
  const s = session;
  const { w: fw, h: fh } = frameSize();
  const f = baseScale(fw, fh) * s.zoom;
  let W = Math.max(1, Math.round(fw / f)), H = Math.max(1, Math.round(fh / f));
  const k = Math.min(1, 2400 / Math.max(W, H)); // pipeline caps at 1200 later
  const c = document.createElement('canvas');
  c.width = Math.round(W * k); c.height = Math.round(H * k);
  const ctx = c.getContext('2d');
  ctx.scale(k, k);
  ctx.translate(W / 2, H / 2);
  ctx.rotate(s.rot * Math.PI / 180);
  ctx.drawImage(s.img, -s.natW / 2 + s.ox / f, -s.natH / 2 + s.oy / f);
  const type = /png/.test(s.file.type || '') ? 'image/png' : 'image/jpeg';
  return new Promise(res => c.toBlob(b => {
    if (!b) { res(null); return; }
    const name = (s.file.name || 'image').replace(/\.[^.]+$/, '') + (type === 'image/png' ? '.png' : '.jpg');
    res(new File([b], name, { type }));
  }, type, 0.92));
}
function close(result) {
  const s = session; session = null;
  $('img-editor').hidden = true;
  document.body.style.overflow = '';
  if (s?.url) URL.revokeObjectURL(s.url);
  s?.resolve(result);
}
async function loadBitmap(file) {
  // Decode chain: orientation-aware bitmap → plain bitmap → Image element.
  // Some phone files (HEIC-derived, odd EXIF) reject one path but not others.
  if (typeof createImageBitmap === 'function') {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { /* next */ }
    try { return await createImageBitmap(file); } catch { /* next */ }
  }
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); res(img); };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('load failed')); };
    img.src = url;
  });
}

function setEditorLoading(on, failed = false) {
  const box = $('ie-loading');
  if (box) {
    box.hidden = !on && !failed;
    box.querySelector('[data-i18n]')?.replaceChildren(document.createTextNode(failed ? t.imgEditLoadFail : t.imgEditLoading));
    box.querySelector('.spinner')?.toggleAttribute('hidden', failed);
  }
  $('ie-confirm').disabled = on || failed;
  $('ie-zoom').disabled = on || failed;
}

/** Open the editor. Resolves: cropped File | original File (skip) | null (cancel).
    The overlay appears IMMEDIATELY (loading state) so a pick can never fall
    through to silent auto-processing; if decoding truly fails, the overlay
    stays with an error state and «بدون قص»/cancel choices. */
export function editImage(file, { aspect = 'free', founder = false } = {}) {
  return new Promise(async (resolve) => {
    session = {
      resolve, file, img: null, founder,
      natW: 0, natH: 0,
      rot: 0, zoom: 1, ox: 0, oy: 0,
      aspect: ASPECTS[aspect] !== undefined ? aspect : 'free'
    };
    document.querySelectorAll('#ie-aspects [data-aspect]').forEach(b =>
      b.classList.toggle('active', b.dataset.aspect === session.aspect));
    $('ie-zoom').value = '1';
    const enhBtn = $('ie-enhance'); if (enhBtn) enhBtn.hidden = !founder;
    $('ie-dims').textContent = '';
    $('img-editor').hidden = false;
    document.body.style.overflow = 'hidden';
    setEditorLoading(true);
    let img;
    try { img = await loadBitmap(file); }
    catch {
      if (session?.resolve !== resolve) return; // superseded/closed meanwhile
      setEditorLoading(false, true); // error state: skip (original) or cancel
      return;
    }
    if (session?.resolve !== resolve) return;
    session.img = img;
    session.natW = img.width; session.natH = img.height;
    setEditorLoading(false);
    requestAnimationFrame(draw);
  });
}

/** Edit (or skip) then run the standard pipeline. Returns processImageFile
    result, or null when the user cancelled. */
export async function pickAndProcessImage(file, { aspect = 'free', maxDim, quality, founder = false } = {}) {
  const edited = await editImage(file, { aspect, founder });
  if (!edited) return null;
  return processImageFile(edited, { maxDim, quality });
}

/* Founder «تحسين الصورة» (round 19): local canvas enhancement —
   auto levels (2–98 percentile stretch), mild contrast/brightness
   lift, 3x3 sharpen. No model, no network, free for founders. */
function enhanceSession() {
  const s = session; if (!s?.img) return;
  const w = s.natW, h = s.natH;
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d'); x.drawImage(s.img, 0, 0);
  const img = x.getImageData(0, 0, w, h);
  const d = img.data;
  const hist = new Array(256).fill(0);
  for (let i = 0; i < d.length; i += 4) hist[Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2])]++;
  const total = w * h;
  let lo = 0, hi = 255, acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= total * 0.02) { lo = v; break; } }
  acc = 0;
  for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc >= total * 0.02) { hi = v; break; } }
  const scale = hi > lo ? 255 / (hi - lo) : 1;
  for (let i = 0; i < d.length; i += 4) {
    for (let ch = 0; ch < 3; ch++) {
      let v = (d[i + ch] - lo) * scale;
      v = (v - 128) * 1.06 + 132;
      d[i + ch] = Math.max(0, Math.min(255, v));
    }
  }
  x.putImageData(img, 0, 0);
  const sd = x.getImageData(0, 0, w, h).data;
  const out = x.createImageData(w, h), od = out.data;
  const K = [0, -1, 0, -1, 5, -1, 0, -1, 0];
  for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) {
    const idx = (yy * w + xx) * 4;
    for (let ch = 0; ch < 3; ch++) {
      let v = 0;
      for (let ky = -1; ky <= 1; ky++) for (let kx = -1; kx <= 1; kx++) {
        const nx = Math.min(w - 1, Math.max(0, xx + kx)), ny = Math.min(h - 1, Math.max(0, yy + ky));
        v += sd[(ny * w + nx) * 4 + ch] * K[(ky + 1) * 3 + (kx + 1)];
      }
      od[idx + ch] = Math.max(0, Math.min(255, v));
    }
    od[idx + 3] = sd[idx + 3];
  }
  x.putImageData(out, 0, 0);
  s.img = c;
  draw();
}
export function initImageEditor() {
  const canvas = $('ie-canvas'); if (!canvas) return;
  const pointers = new Map();
  let pinchDist = 0, pinchMid = null;
  canvas.addEventListener('pointerdown', e => {
    try { canvas.setPointerCapture(e.pointerId); } catch { /* synthetic/inactive pointer */ }
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
      pinchMid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    }
  });
  canvas.addEventListener('pointermove', e => {
    if (!session || !pointers.has(e.pointerId)) return;
    const prev = pointers.get(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1) {
      session.ox += e.clientX - prev.x;
      session.oy += e.clientY - prev.y;
    } else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      if (pinchDist > 0) setZoom(session.zoom * d / pinchDist, false);
      if (pinchMid) { session.ox += mid.x - pinchMid.x; session.oy += mid.y - pinchMid.y; }
      pinchDist = d; pinchMid = mid;
    }
    draw();
  });
  const release = e => { pointers.delete(e.pointerId); if (pointers.size < 2) { pinchDist = 0; pinchMid = null; } };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('wheel', e => {
    if (!session) return;
    e.preventDefault();
    setZoom(session.zoom * Math.exp(-e.deltaY * 0.0015), true);
  }, { passive: false });
  function setZoom(z, redraw = true) {
    session.zoom = Math.min(4, Math.max(1, z));
    $('ie-zoom').value = String(session.zoom);
    if (redraw) draw();
  }
  $('ie-zoom').addEventListener('input', e => { if (session) setZoom(+e.target.value); });
  $('ie-aspects').addEventListener('click', e => {
    const b = e.target.closest('[data-aspect]'); if (!b || !session) return;
    session.aspect = b.dataset.aspect;
    document.querySelectorAll('#ie-aspects [data-aspect]').forEach(x => x.classList.toggle('active', x === b));
    draw();
  });
  $('ie-enhance')?.addEventListener('click', () => { if (session?.img && session.founder) enhanceSession(); });
  $('ie-rotate').addEventListener('click', () => {
    if (!session) return;
    session.rot = (session.rot + 90) % 360;
    draw();
  });
  $('ie-confirm').addEventListener('click', async () => { if (session?.img) close(await renderOutput()); });
  $('ie-skip').addEventListener('click', () => { if (session) close(session.file); });
  $('ie-cancel').addEventListener('click', () => close(null));
  window.addEventListener('resize', () => { if (session) draw(); });
}
