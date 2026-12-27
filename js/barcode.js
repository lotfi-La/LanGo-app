// LanGo v2 — barcode subsystem: ZXing scanning, photo decode, multi-source lookup.
// Dependency-free ES module. ZXing (vendor/zxing.min.js) is lazy-loaded on first use.
//
// Why ZXing instead of html5-qrcode: html5-qrcode wraps an older ZXing build with a
// cropped qrbox + low fps, which misses 1D codes at angles / in poor light. This module
// uses the full-frame TRY_HARDER decode path, high-res camera constraints, continuous
// autofocus + torch where available, a photo-upload fallback, and a 4-source lookup
// chain (local index → Open Food Facts → Open Products Facts → UPCitemdb).
//
// Round 10 live-decode fix: we deliberately do NOT use ZXing's BrowserMultiFormatReader
// live loop. In @zxing/library 0.21.3 that loop is broken for normal barcodes:
// HTMLCanvasElementLuminanceSource inverts luminance on alternate video frames
// (static FRAME_INDEX toggle), and OneDReader with TRY_HARDER rotates the luminance
// source on failure — which mutates BrowserCodeReader's cached capture canvas (dims
// swap, content rotated) and toggles FRAME_INDEX again. The parity locks so every
// upright attempt sees an inverted frame, and alternate frames are clipped by the
// swapped canvas size: live decode never succeeds while the preview looks perfect.
// It also reschedules only on miss exceptions (any canvas/draw throw kills scanning
// silently) and sizes its capture canvas once at the first frame. So this module runs
// its own getUserMedia + setTimeout decode loop over MultiFormatReader.decodeWithState,
// redrawing/resizing canvases per attempt, with a fast 1D reader for the stream loop
// and a full reader (QR/DataMatrix included) for periodic snapshot attempts.

const RECENT_KEY = 'lango_recent_scans';
const RECENT_MAX = 10;

let zxingPromise = null;

/** Lazy-load vendor/zxing.min.js once. Resolves with the global ZXing namespace. */
export function loadZXing() {
  if (typeof window !== 'undefined' && window.ZXing?.BrowserMultiFormatReader) {
    return Promise.resolve(window.ZXing);
  }
  if (zxingPromise) return zxingPromise;
  zxingPromise = new Promise((resolve, reject) => {
    const sc = document.createElement('script');
    sc.src = new URL('vendor/zxing.min.js', document.baseURI).href;
    sc.onload = () => {
      if (window.ZXing?.BrowserMultiFormatReader) resolve(window.ZXing);
      else { zxingPromise = null; reject(new Error('ZXing loaded but BrowserMultiFormatReader missing')); }
    };
    sc.onerror = () => { zxingPromise = null; reject(new Error('Failed to load vendor/zxing.min.js')); };
    document.head.appendChild(sc);
  });
  return zxingPromise;
}

const FORMATS_1D = ['EAN_13', 'EAN_8', 'UPC_A', 'UPC_E', 'CODE_128', 'CODE_39', 'ITF'];
const FORMATS_2D = ['QR_CODE', 'DATA_MATRIX'];

function buildHints(ZXing, { oneDOnly = false, tryHarder = true } = {}) {
  const F = ZXing.BarcodeFormat;
  const names = oneDOnly ? FORMATS_1D : [...FORMATS_1D, ...FORMATS_2D];
  const hints = new Map();
  hints.set(ZXing.DecodeHintType.POSSIBLE_FORMATS, names.map(n => F[n]));
  // TRY_HARDER makes OneDReader scan every row + a rotated rescan: ~500ms per
  // miss at 1080p vs ~40ms for the middle-row scan. The stream loop therefore
  // runs fast (no TRY_HARDER) attempts every tick and TRY_HARDER attempts on a
  // slower cadence; still/snapshot decodes always use TRY_HARDER.
  if (tryHarder) hints.set(ZXing.DecodeHintType.TRY_HARDER, true);
  // ALSO_INVERTED exists in newer ZXing builds; @zxing/library 0.21.3 does not expose it.
  // Guard it, and rely on explicit inverted attempts instead.
  if (ZXing.DecodeHintType.ALSO_INVERTED !== undefined) {
    hints.set(ZXing.DecodeHintType.ALSO_INVERTED, true);
  }
  return hints;
}

function makeReader(ZXing, opts) {
  const reader = new ZXing.MultiFormatReader();
  reader.setHints(buildHints(ZXing, opts));
  return reader;
}

function formatName(ZXing, result) {
  try { return ZXing.BarcodeFormat[result.getBarcodeFormat()] || 'UNKNOWN'; }
  catch { return 'UNKNOWN'; }
}

/** Classify a decode throw: 'checksum' = a candidate code was seen but unreadable. */
function errKind(ZXing, err) {
  if (err instanceof ZXing.ChecksumException || err instanceof ZXing.FormatException) return 'checksum';
  if (err instanceof ZXing.NotFoundException) return 'notfound';
  return 'other';
}

/**
 * One decode attempt on a canvas. Uses decodeWithState so the hints set on the
 * reader survive (MultiFormatReader.decode(bitmap) would reset them), and builds
 * the luminance source with isVideoFrame=false so ZXing's FRAME_INDEX inversion
 * roulette never applies — inversion is an explicit attempt option instead.
 * Returns {code, format}; throws the ZXing exception on a miss.
 */
function attemptDecode(ZXing, reader, canvas, { invert = false, binarizer = 'hybrid' } = {}) {
  let source = new ZXing.HTMLCanvasElementLuminanceSource(canvas);
  if (invert && typeof source.invert === 'function') source = source.invert();
  const bin = binarizer === 'global' ? new ZXing.GlobalHistogramBinarizer(source) : new ZXing.HybridBinarizer(source);
  const result = reader.decodeWithState(new ZXing.BinaryBitmap(bin));
  return { code: result.getText(), format: formatName(ZXing, result) };
}

function ensureCanvasSize(canvas, w, h) {
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  return canvas;
}

function rotatedCopy(src, deg, dst) {
  const swap = deg === 90 || deg === 270;
  ensureCanvasSize(dst, swap ? src.height : src.width, swap ? src.width : src.height);
  const ctx = dst.getContext('2d');
  ctx.save();
  ctx.translate(dst.width / 2, dst.height / 2);
  ctx.rotate(deg * Math.PI / 180);
  ctx.drawImage(src, -src.width / 2, -src.height / 2);
  ctx.restore();
  return dst;
}

/**
 * Hardened still-image decode over a canvas: hybrid → global-histogram → inverted
 * → rotated 90° → rotated 270°. `redraw` (optional) restores the canvas before
 * each attempt, because ZXing's OneDReader rotation fallback mutates the canvas
 * behind HTMLCanvasElementLuminanceSource. Returns {code, format} or null.
 */
function decodeStill(ZXing, reader, canvas, redraw) {
  const rot = document.createElement('canvas');
  const attempts = [
    () => attemptDecode(ZXing, reader, canvas),
    () => attemptDecode(ZXing, reader, canvas, { binarizer: 'global' }),
    () => attemptDecode(ZXing, reader, canvas, { invert: true }),
    () => attemptDecode(ZXing, reader, rotatedCopy(canvas, 90, rot)),
    () => attemptDecode(ZXing, reader, rotatedCopy(canvas, 270, rot)),
  ];
  for (const run of attempts) {
    try { redraw?.(); return run(); }
    catch { /* miss → next attempt */ }
  }
  return null;
}

/**
 * Decode a barcode from a canvas element (same hardened path as photo decode).
 * @param {HTMLCanvasElement} canvas
 * @returns {Promise<{code: string, format: string}|null>}
 */
export async function decodeCanvas(canvas) {
  if (!canvas || !canvas.width || !canvas.height) return null;
  const ZXing = await loadZXing();
  // Work on a copy: ZXing rotation fallbacks mutate the source canvas.
  const copy = document.createElement('canvas');
  ensureCanvasSize(copy, canvas.width, canvas.height);
  copy.getContext('2d').drawImage(canvas, 0, 0);
  const redraw = () => { ensureCanvasSize(copy, canvas.width, canvas.height); copy.getContext('2d').drawImage(canvas, 0, 0); };
  return decodeStill(ZXing, makeReader(ZXing), copy, redraw);
}

/* ═══════════ LIVE SCANNER ═══════════ */

let audioCtx = null;
function successFeedback() {
  try { navigator.vibrate?.(70); } catch { /* ignore */ }
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    audioCtx = audioCtx || new AC();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    const t0 = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'square';
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(0.12, t0 + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.1);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start(t0);
    osc.stop(t0 + 0.11);
  } catch { /* audio is best-effort */ }
}

const CAMERA_LADDER = [
  { video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false },
  { video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false },
  { video: { facingMode: { ideal: 'environment' } }, audio: false },
  { video: true, audio: false },
];

async function acquireStream() {
  let lastErr = null;
  for (const constraints of CAMERA_LADDER) {
    try { return await navigator.mediaDevices.getUserMedia(constraints); }
    catch (err) { lastErr = err; }
  }
  throw lastErr || new Error('getUserMedia failed');
}

/**
 * Start continuous camera scanning into `videoEl`.
 * @param {{videoEl: HTMLVideoElement,
 *          onResult: (code: string, format: string) => void,
 *          onState?: (state: 'scanning'|'found'|'error'|'hint', detail?: any) => void}} opts
 *   onState 'hint' detail is {level: 'searching'|'closer'}: 'closer' fires after 6s
 *   without a decode, or sooner when ZXing repeatedly sees a candidate it cannot
 *   checksum. The hint DOM inside the scanner modal is also toggled directly
 *   (#barcode-hint / #barcode-hint-closer / .barcode-frame.scan-stalled).
 * @returns {{stop: () => void, resume: () => void, setTorch: (on: boolean) => Promise<boolean>, isTorchSupported: () => boolean}}
 *   The controller is returned synchronously; camera start is async (watch onState).
 *   Single-shot semantics (round 17 — Lotfi: holding the camera on one
 *   barcode fired repeated consecutive reads): after a successful
 *   decode the scanner HOLDS that code — the result state shows, the
 *   same code is ignored for the rest of the session, and only a
 *   DIFFERENT code (detected on a slow background cadence) or an
 *   explicit resume() («مسح آخر») fires again. resume() also clears
 *   the held code so the same product can be scanned afresh.
 */
export function createScanner({ videoEl, onResult, onState } = {}) {
  if (!videoEl) throw new Error('createScanner: videoEl is required');
  let stopped = false;
  let stream = null;
  let track = null;
  let frameTimer = null;
  let snapTimer = null;
  let imageCapture = null;
  let snapCount = 0;
  let heldCode = ''; // code currently shown as the result (single-shot hold)
  let lastCode = '';
  let lastAt = 0;
  let tick = 0;
  let checksumStreak = 0;
  let hintLevel = 'searching';
  let hintClockStart = 0; // ms timestamp of last success (or loop start)

  const state = (s, d) => { try { onState?.(s, d); } catch { /* listener errors must not kill scanning */ } };
  const getTrack = () => track || stream?.getVideoTracks?.()[0] || videoEl.srcObject?.getVideoTracks?.()[0] || null;

  const frameCanvas = document.createElement('canvas');
  const roiCanvas = document.createElement('canvas');
  const snapCanvas = document.createElement('canvas');
  const rotCanvas = document.createElement('canvas');

  function setHint(level) {
    if (level === hintLevel) return;
    hintLevel = level;
    try {
      const modal = videoEl.closest?.('.barcode-modal') || document.getElementById('barcode-modal');
      const closer = level === 'closer';
      modal?.querySelector('#barcode-frame, .barcode-frame')?.classList.toggle('scan-stalled', closer);
      const main = modal?.querySelector('#barcode-hint');
      const hintCloser = modal?.querySelector('#barcode-hint-closer');
      if (main && hintCloser) { main.hidden = closer; hintCloser.hidden = !closer; }
    } catch { /* hint DOM is decorative; never break scanning */ }
    state('hint', { level });
  }

  function maybeHint() {
    if (hintLevel === 'closer' || stopped) return;
    if (checksumStreak >= 3 || Date.now() - hintClockStart >= 6000) setHint('closer');
  }

  function handleSuccess(code, format) {
    if (stopped) return;
    const now = Date.now();
    // Single-shot hold: the shown code never re-fires until resume()
    // or a different code is presented.
    if (code === heldCode) return;
    if (code === lastCode && now - lastAt < 3000) return; // identical-decode debounce
    heldCode = code;
    lastCode = code; lastAt = now;
    checksumStreak = 0;
    hintClockStart = now;
    setHint('searching');
    successFeedback();
    // Success flash on the frame (animations.css); removed by timer, never by animationend.
    const frameEl = videoEl?.closest?.('#barcode-modal')?.querySelector('#barcode-frame, .barcode-frame')
      || document.querySelector('#barcode-frame, .barcode-frame');
    if (frameEl) {
      frameEl.classList.add('scan-success-flash');
      setTimeout(() => frameEl.classList.remove('scan-success-flash'), 600);
    }
    state('found', { code, format });
    try { onResult?.(code, format); } catch { /* ignore */ }
    // Snapshot fallback pauses while a result is held; resume() restarts it.
    if (snapTimer) { clearTimeout(snapTimer); snapTimer = null; }
  }

  function noteMiss(ZXing, err) {
    // MultiFormatReader misses carry no checksum information, so they must not
    // reset the streak — only the EAN probe's own notfound does that.
    if (errKind(ZXing, err) === 'checksum') checksumStreak++;
    maybeHint();
  }

  // MultiFormatReader (and OneDReader's row loop) collapse checksum failures into
  // NotFoundException. Calling EAN13Reader.decodeRow directly on a few rows
  // surfaces ChecksumException ("a code is visible but unreadable") for the hint
  // machine. Throws ChecksumException if any probed row checksum-fails.
  function eanProbe(ZXing, probe, hints, canvas) {
    const source = new ZXing.HTMLCanvasElementLuminanceSource(canvas);
    const bitmap = new ZXing.BinaryBitmap(new ZXing.HybridBinarizer(source));
    const h = bitmap.getHeight();
    let checksum = false;
    for (const frac of [0.5, 0.4, 0.6]) {
      const row = Math.max(0, Math.min(h - 1, Math.floor(h * frac)));
      let bits;
      try { bits = bitmap.getBlackRow(row, null); } catch { continue; }
      try {
        const result = probe.decodeRow(row, bits, hints);
        return { code: result.getText(), format: formatName(ZXing, result) };
      } catch (err) { if (errKind(ZXing, err) === 'checksum') checksum = true; }
    }
    if (checksum) throw ZXing.ChecksumException.getChecksumInstance();
    throw ZXing.NotFoundException.getNotFoundInstance();
  }

  function drawVideoFrame(canvas) {
    const vw = videoEl.videoWidth, vh = videoEl.videoHeight;
    const scale = Math.min(1, 1280 / Math.max(vw, vh)); // round 27: 1920px attempts saturated the A24 CPU
    ensureCanvasSize(canvas, Math.round(vw * scale), Math.round(vh * scale));
    canvas.getContext('2d').drawImage(videoEl, 0, 0, canvas.width, canvas.height);
    return canvas;
  }

  function drawVideoROI(canvas) {
    const vw = videoEl.videoWidth, vh = videoEl.videoHeight;
    const sw = Math.round(vw * 0.7), sh = Math.round(vh * 0.5);
    const sx = Math.round((vw - sw) / 2), sy = Math.round((vh - sh) / 2);
    const dw = Math.min(1200, Math.round(sw * 1.6)), dh = Math.round(sh * (dw / sw));
    ensureCanvasSize(canvas, dw, dh);
    canvas.getContext('2d').drawImage(videoEl, sx, sy, sw, sh, 0, 0, dw, dh);
    return canvas;
  }

  function frameTick(ZXing, readerFast, readerHard) {
    if (stopped) return;
    try {
      if (videoEl.readyState >= 2 && videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
        tick++;
        let hit = null;
        if (heldCode) {
          // Result held: one light attempt per slow tick, only to notice
          // a DIFFERENT code being presented (same code stays ignored).
          try { hit = attemptDecode(ZXing, readerFast, drawVideoFrame(frameCanvas)); } catch { /* keep holding */ }
          if (hit && hit.code !== heldCode) handleSuccess(hit.code, hit.format);
        } else {
        // 1) Full frame at native resolution (capped at 1920 long edge), fast
        //    middle-row scan — catches well-framed codes within one tick.
        try { hit = attemptDecode(ZXing, readerFast, drawVideoFrame(frameCanvas)); }
        catch (err) { noteMiss(ZXing, err); }
        // 2) EAN-13 checksum probe on the ROI (cheap; also decodes EAN/UPC
        //    directly). Fresh ROI draw: a previous attempt may have rotated it.
        if (!hit) {
          try { hit = eanProbe(ZXing, probeEAN, probeHints, drawVideoROI(roiCanvas)); }
          catch (errP) {
            if (errKind(ZXing, errP) === 'checksum') { checksumStreak++; maybeHint(); }
            else checksumStreak = 0; // probe saw no candidate → streak broken
          }
        }
        // 3) Center ROI upscaled — helps small/far codes. TRY_HARDER (all rows +
        //    rotation) every 3rd tick, fast scan otherwise.
        if (!hit) {
          try { hit = attemptDecode(ZXing, tick % 3 === 2 ? readerHard : readerFast, drawVideoROI(roiCanvas)); }
          catch (err2) { noteMiss(ZXing, err2); }
        }
        // 4) Inverted full frame every 4th tick (white-on-black codes).
        if (!hit && tick % 4 === 3) {
          try { hit = attemptDecode(ZXing, readerFast, drawVideoFrame(frameCanvas), { invert: true }); }
          catch (err3) { noteMiss(ZXing, err3); }
        }
        if (hit) handleSuccess(hit.code, hit.format);
        maybeHint();
        }
      }
    } catch { /* a bad tick must never kill the loop */ }
    // setTimeout loop (not rAF): immune to animation×0 / rAF throttling.
    // While a result is held the loop slows to a background cadence.
    if (!stopped) frameTimer = setTimeout(() => frameTick(ZXing, readerFast, readerHard), heldCode ? 600 : 110);
  }

  async function snapshotTick(ZXing, readerFull) {
    if (stopped) return;
    try {
      if (videoEl.readyState >= 2 && videoEl.videoWidth > 0) {
        snapCount++;
        let source = null; // ImageBitmap from ImageCapture, else null → draw video
        if (imageCapture) {
          // Round 27: grabFrame only — takePhoto stalled the preview
          // for over a second on the A24 and starved the stream loop.
          try { source = await imageCapture.grabFrame(); } catch { source = null; }
        }
        const drawSnap = () => {
          if (source) {
            ensureCanvasSize(snapCanvas, source.width, source.height);
            snapCanvas.getContext('2d').drawImage(source, 0, 0);
          } else drawVideoFrame(snapCanvas);
          return snapCanvas;
        };
        drawSnap();
        const hit = decodeStill(ZXing, readerFull, snapCanvas, drawSnap)
          || (() => { try { return attemptDecode(ZXing, readerFull, drawVideoROI(roiCanvas)); } catch { return null; } })();
        if (hit) handleSuccess(hit.code, hit.format);
        else maybeHint();
        try { source?.close?.(); } catch { /* ignore */ }
      }
    } catch { /* snapshot failures are non-fatal */ }
    scheduleSnap();
  }

  function scheduleSnap() {
    if (stopped || !snapZXing || heldCode) return; // paused while a result is held
    if (snapTimer) clearTimeout(snapTimer);
    snapTimer = setTimeout(() => snapshotTick(snapZXing, snapReader), 1400); // round 27: was 800ms full-res stills competing with the stream loop
  }
  let snapZXing = null;
  let snapReader = null;
  let probeEAN = null;
  let probeHints = null;

  const onTrackEnded = () => {
    if (stopped) return;
    state('error', { name: 'TrackEnded', message: 'Camera track ended' });
    controller.stop();
  };

  function cleanup() {
    if (frameTimer) clearTimeout(frameTimer);
    if (snapTimer) clearTimeout(snapTimer);
    frameTimer = snapTimer = null;
    try { track?.removeEventListener?.('ended', onTrackEnded); } catch { /* ignore */ }
    try { stream?.getTracks?.().forEach(t => t.stop()); } catch { /* ignore */ }
    stream = null; track = null; imageCapture = null;
    try { videoEl.srcObject = null; } catch { /* ignore */ }
    setHint('searching');
  }

  const controller = {
    stop() {
      if (stopped) return;
      stopped = true;
      cleanup();
    },
    /* «مسح آخر»: clear the held result and scan again at full cadence. */
    resume() {
      if (stopped) return;
      heldCode = '';
      lastCode = ''; lastAt = 0;
      checksumStreak = 0;
      hintClockStart = Date.now();
      setHint('searching');
      state('scanning', { torch: controller.isTorchSupported() });
      scheduleSnap();
    },
    isTorchSupported() {
      try {
        const caps = getTrack()?.getCapabilities?.();
        return !!caps && 'torch' in caps;
      } catch { return false; }
    },
    async setTorch(on) {
      const t = getTrack();
      if (!t) return false;
      // Round 28 speed («زر الاضائة بطيئة»): applyConstraints can take
      // ~1s to settle and trying the wrong shape first doubles it.
      // Remember the shape that worked and use only it afterwards;
      // callers toggle the button optimistically without awaiting.
      const shapes = controller._torchShape === 'flat'
        ? [{ torch: !!on }]
        : [{ advanced: [{ torch: !!on }] }, { torch: !!on }];
      for (const shape of shapes) {
        try {
          await t.applyConstraints(shape);
          controller._torchShape = 'advanced' in shape ? 'advanced' : 'flat';
          return true;
        } catch { /* next shape */ }
      }
      return false;
    },
  };

  (async () => {
    try {
      const ZXing = await loadZXing();
      if (stopped) return;
      videoEl.setAttribute('playsinline', '');
      videoEl.muted = true;
      videoEl.autoplay = true;
      stream = await acquireStream();
      if (stopped) { cleanup(); return; }
      track = stream.getVideoTracks()[0] || null;
      videoEl.srcObject = stream;
      // Play, with one retry after canplay; a video that never plays is fatal.
      try { await videoEl.play(); }
      catch {
        await new Promise(res => {
          const done = () => res();
          videoEl.addEventListener('canplay', done, { once: true });
          setTimeout(done, 2500);
        });
        await videoEl.play();
      }
      if (stopped) { cleanup(); return; }
      // Wait briefly for real frame dimensions before starting the loops.
      for (let i = 0; i < 30 && !(videoEl.videoWidth > 0); i++) {
        await new Promise(r => setTimeout(r, 100));
        if (stopped) { cleanup(); return; }
      }
      // Best-effort continuous autofocus (non-fatal if unsupported).
      try {
        const caps = track?.getCapabilities?.();
        if (!caps?.focusMode || caps.focusMode.includes('continuous')) {
          await track?.applyConstraints({ advanced: [{ focusMode: 'continuous' }] });
        }
      } catch { /* ignore */ }
      try { track?.addEventListener?.('ended', onTrackEnded); } catch { /* ignore */ }
      try { if (typeof ImageCapture !== 'undefined' && track) imageCapture = new ImageCapture(track); } catch { imageCapture = null; }
      hintClockStart = Date.now();
      state('scanning', { torch: controller.isTorchSupported() });
      // Round 27: torch capability can appear a moment after play()
      // on Android — re-emit so the button shows up when it exists.
      if (!controller.isTorchSupported()) {
        let tries = 0;
        const poll = setInterval(() => {
          if (stopped || ++tries > 10) { clearInterval(poll); return; }
          if (controller.isTorchSupported()) { clearInterval(poll); state('scanning', { torch: true }); }
        }, 300);
      }
      // Round 27 fast path: Chrome Android's native BarcodeDetector
      // (hardware-accelerated) runs beside ZXing and usually wins in
      // ~100ms; ZXing stays as the fallback for everything it misses.
      try {
        if (typeof BarcodeDetector !== 'undefined') {
          const formats = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf', 'qr_code'];
          const supported = await BarcodeDetector.getSupportedFormats().catch(() => formats);
          const use = formats.filter(f => supported.includes(f));
          if (use.length) {
            const detector = new BarcodeDetector({ formats: use });
            let fails = 0;
            const nativeTick = async () => {
              if (stopped) return;
              try {
                if (videoEl.readyState >= 2 && videoEl.videoWidth > 0) {
                  const hits = await detector.detect(videoEl);
                  fails = 0;
                  const hit = hits?.find(h => h.rawValue);
                  if (hit) handleSuccess(String(hit.rawValue), String(hit.format || '').toUpperCase());
                }
              } catch { if (++fails > 20) return; }
              if (!stopped) setTimeout(nativeTick, heldCode ? 600 : 90);
            };
            nativeTick();
          }
        }
      } catch { /* native detector is an accelerator only */ }
      probeEAN = new ZXing.EAN13Reader();
      probeHints = buildHints(ZXing, { oneDOnly: true });
      frameTick(ZXing,
        makeReader(ZXing, { oneDOnly: true, tryHarder: false }),
        makeReader(ZXing, { oneDOnly: true, tryHarder: true }));
      snapZXing = ZXing;
      snapReader = makeReader(ZXing);
      scheduleSnap();
    } catch (err) {
      if (!stopped) state('error', { name: err?.name || 'Error', message: err?.message || String(err) });
    }
  })();

  return controller;
}

async function loadImageSource(fileOrUrl) {
  if (typeof fileOrUrl === 'string') {
    return await new Promise((resolve, reject) => {
      const img = new Image();
      if (!fileOrUrl.startsWith('data:') && !fileOrUrl.startsWith('blob:')) img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('image load failed'));
      img.src = fileOrUrl;
    });
  }
  if (fileOrUrl instanceof Blob) {
    if (typeof createImageBitmap === 'function') {
      try { return await createImageBitmap(fileOrUrl); } catch { /* fall through */ }
    }
    const url = URL.createObjectURL(fileOrUrl);
    try { return await loadImageSource(url); }
    finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
  }
  if (fileOrUrl && (fileOrUrl instanceof HTMLImageElement || fileOrUrl instanceof HTMLCanvasElement)) return fileOrUrl;
  throw new Error('decodeImageFile: expected File, Blob, URL string, or image element');
}

/**
 * Decode a barcode from a photo (file picker / gallery fallback).
 * Same hardened hints/attempts as the live path: full-res still attempts
 * (hybrid → global → inverted → rotated), then a center-crop upscale, then
 * half-scale. @param {File|Blob|string|HTMLImageElement|HTMLCanvasElement} fileOrUrl
 * @returns {Promise<{code: string, format: string}|null>}
 */
export async function decodeImageFile(fileOrUrl) {
  const ZXing = await loadZXing();
  const src = await loadImageSource(fileOrUrl);
  const w = src.naturalWidth || src.width;
  const h = src.naturalHeight || src.height;
  if (!w || !h) return null;
  const reader = makeReader(ZXing);

  const draw = scale => {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * scale));
    c.height = Math.max(1, Math.round(h * scale));
    c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
    return c;
  };
  const fullScale = Math.min(1, 2400 / Math.max(w, h));
  const full = draw(fullScale);
  const redrawFull = () => { ensureCanvasSize(full, Math.round(w * fullScale), Math.round(h * fullScale)); full.getContext('2d').drawImage(src, 0, 0, full.width, full.height); };
  let hit = decodeStill(ZXing, reader, full, redrawFull);
  if (hit) return hit;

  // Center-crop upscale (code small in a wide photo).
  const crop = document.createElement('canvas');
  const sw = Math.round(w * 0.7), sh = Math.round(h * 0.6);
  const sx = Math.round((w - sw) / 2), sy = Math.round((h - sh) / 2);
  const drawCrop = () => {
    ensureCanvasSize(crop, Math.min(1800, Math.round(sw * 1.6)), Math.round(sh * 1.6));
    crop.getContext('2d').drawImage(src, sx, sy, sw, sh, 0, 0, crop.width, crop.height);
    return crop;
  };
  hit = decodeStill(ZXing, reader, drawCrop(), drawCrop);
  if (hit) return hit;

  if (Math.max(w, h) > 900) {
    const half = draw(Math.min(0.5, 1200 / Math.max(w, h)));
    const redrawHalf = () => { const s = Math.min(0.5, 1200 / Math.max(w, h)); ensureCanvasSize(half, Math.round(w * s), Math.round(h * s)); half.getContext('2d').drawImage(src, 0, 0, half.width, half.height); };
    hit = decodeStill(ZXing, reader, half, redrawHalf);
    if (hit) return hit;
  }
  return null;
}

/* ═══════════ LOOKUP ═══════════ */

/* Category mapping (round 12 — chips were auto-filed as pet food):
   matching is TOKEN-based, never substring. OFF tags like
   'en:appetizers' contain the substring 'pet', which the old
   includes() test read as pet food. Tags are split on ':'/'-'/'_'
   boundaries and matched as whole tokens or whole hyphen-phrases.
   Food/snack tokens are checked BEFORE pets; pets fires only on
   explicit pet-food tokens. */
const tokenize = s => String(s || '').toLowerCase().split(/[^a-z0-9\u0600-\u06FF]+/).filter(Boolean);
const CATEGORY_TOKEN_RULES = [
  ['pets', ['pet-food', 'dog-food', 'cat-food', 'pet-treats', 'aliments-pour-animaux', 'animal-food', 'nourriture-pour-animaux']],
  ['food', ['chips', 'crisps', 'salty-snacks', 'snacks', 'snack', 'appetizers', 'food', 'beverages', 'beverage', 'dairy', 'meat', 'breakfasts', 'desserts', 'spreads', 'meals', 'drinks', 'juices', 'coffees', 'teas', 'cereals', 'pastas', 'rices', 'oils', 'sauces', 'cheeses', 'milks', 'yogurts', 'breads', 'biscuits', 'chocolates', 'candies', 'confectioneries', 'frozen-foods', 'canned-foods', 'fruits', 'vegetables', 'groceries', 'plant-based-foods', 'sodas', 'waters']],
  ['cars', ['automotive', 'vehicles', 'car-parts', 'tires', 'motorcycles']],
  ['appliances', ['appliances', 'refrigerators', 'washing-machines', 'air-conditioners', 'ovens', 'freezers']],
  ['furniture', ['furniture', 'sofas', 'wardrobes', 'mattresses']],
  ['building', ['construction', 'cement', 'paints', 'plumbing', 'building-materials']],
  ['sports', ['sports', 'fitness', 'bicycles', 'cycling']],
  ['kids', ['toys', 'baby', 'kids', 'children']],
  ['books', ['books', 'stationery', 'office-supplies']],
  ['pharmacy', ['pharmacy', 'medicines', 'medicaments', 'dietary-supplements', 'vitamins', 'first-aid', 'medical-supplies', 'drugs']],
  ['beauty', ['beauty', 'personal-care', 'hair-care', 'skin-care', 'cosmetics', 'shampoos', 'soaps', 'hygiene', 'fragrances', 'makeup', 'make-up', 'perfumes', 'deodorants', 'toothpastes']],
  ['electronics', ['electronics', 'cell-phones', 'smartphones', 'computers', 'audio', 'televisions', 'batteries', 'headphones', 'earbuds', 'headsets', 'speakers', 'cables', 'chargers']],
  ['clothing', ['clothing', 'apparel', 'fashion', 'shoes', 'textiles', 'garments', 'footwear']],
  ['home', ['household', 'cleaning', 'kitchen', 'detergents', 'laundry', 'home-care', 'dishwashing', 'paper-products']],
];
/* Keyword fallback (ar/fr/en) when tags are absent or ambiguous.
   Whole-token match on the product name/brand text. */
const KEYWORD_RULES = [
  ['pets', ['قطط', 'كلاب', 'حيوانات', 'chat', 'chien', 'pet', 'pets', 'croquettes']],
  ['food', ['شيبس', 'رقائق', 'شوكولاتة', 'عصير', 'حليب', 'قهوة', 'سكر', 'سميد', 'بسكويت', 'شاي', 'زيت', 'أرز', 'معكرونة', 'جبن', 'زبادي', 'حلويات', 'حلوى', 'chips', 'crisps', 'chocolat', 'lait', 'jus', 'cafe', 'café', 'sucre', 'semoule', 'biscuit', 'biscuits', 'huile', 'riz', 'fromage', 'yaourt', 'snack', 'snacks', 'nougat', 'caramel', 'bonbons', 'sweets', 'candy']],
  ['electronics', ['سماعات', 'هاتف', 'شاحن', 'كابل', 'مكبر', 'headphone', 'headphones', 'earbuds', 'earphones', 'écouteurs', 'ecouteurs', 'casque', 'charger', 'cable', 'usb', 'bluetooth', 'speaker', 'smartphone', 'telephone', 'téléphone']],
  ['beauty', ['شامبو', 'صابون', 'عطر', 'كريم', 'معجون', 'shampooing', 'savon', 'shampoo', 'soap', 'perfume', 'parfum', 'crème', 'creme', 'lotion', 'toothpaste', 'dentifrice', 'cosmetic', 'cosmetics']],
  ['home', ['منظف', 'غسيل', 'détergent', 'detergent', 'lessive']],
];

/** Map OFF/OPF categories_tags or free text to a LanGo category id. */
export function guessCategory(tagsOrText, fallback = 'general', nameText = '') {
  const tags = Array.isArray(tagsOrText) ? tagsOrText : [tagsOrText].filter(Boolean);
  const phrases = new Set();
  const tokens = new Set();
  for (const tag of tags) {
    const clean = String(tag).toLowerCase().replace(/^[a-z]{2}:/, '');
    phrases.add(clean);
    for (const tok of tokenize(clean)) tokens.add(tok);
  }
  const hit = rules => {
    for (const [cat, keys] of rules) {
      if (keys.some(k => phrases.has(k) || (k.includes('-') ? phrases.has(k) : tokens.has(k)))) return cat;
    }
    return null;
  };
  const fromTags = hit(CATEGORY_TOKEN_RULES);
  if (fromTags) return fromTags;
  // 'bars' trap: cereal bars are food, soap bars are beauty — decide by
  // surrounding tokens; with no context, food wins for OFF products.
  if (tokens.has('bars') || phrases.has('bars')) {
    if (tokens.has('soap') || tokens.has('soaps')) return 'beauty';
    return 'food';
  }
  const nameTokens = new Set(tokenize(`${nameText} ${Array.isArray(tagsOrText) ? '' : tagsOrText || ''}`));
  for (const [cat, keys] of KEYWORD_RULES) {
    if (keys.some(k => nameTokens.has(k))) return cat;
  }
  return fallback;
}

/* fetchJSON with an outcome status so the lookup chain can LOG what
   each source did (round 17 — UPCitemdb trial is rate-limited and
   CORS-blocked on GitHub Pages; its failures must be visible in the
   result's attempts list, not silently swallowed). */
async function fetchJSONStatus(url, timeoutMs = 4000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
    if (!res.ok) return { data: null, status: res.status === 404 ? 'miss' : `http-${res.status}` };
    return { data: await res.json(), status: 'ok' };
  } catch (e) { return { data: null, status: e?.name === 'AbortError' ? 'timeout' : 'error' }; }
  finally { clearTimeout(timer); }
}
async function fetchJSON(url, timeoutMs = 6000) {
  return (await fetchJSONStatus(url, timeoutMs)).data;
}

const firstBrand = s => String(s || '').split(',')[0].trim();

/* Best available product image (round 12 — «صور رديئة»): prefer the
   full-size front image, then display, then the plain front URL.
   Never downscale to .400. like the old code did. */
export function pickBestImage(p) {
  const sel = p?.selected_images?.front || {};
  const langs = ['ar', 'fr', 'en'];
  for (const size of ['full', 'display']) {
    const bucket = sel[size] || {};
    for (const l of langs) if (bucket[l]) return bucket[l];
    const any = Object.values(bucket)[0];
    if (any) return any;
  }
  if (p?.image_front_url) return p.image_front_url.replace(/\.(400|200|small|thumb)\./g, '.full.');
  if (p?.image_url) return p.image_url.replace(/\.(400|200|small|thumb)\./g, '.full.');
  const small = sel.small || {};
  for (const l of langs) if (small[l]) return small[l];
  return p?.image_front_small_url || '';
}
/* UPCitemdb images: prefer the largest (no small/thumb tokens; the
   biggest numeric size token wins). */
export function pickLargestImage(images) {
  const list = (images || []).filter(u => typeof u === 'string' && u);
  if (!list.length) return '';
  const score = u => {
    let s = 0;
    if (/small|thumb|_s\.|_t\./i.test(u)) s -= 100;
    const m = u.match(/(\d{3,4})x(\d{3,4})/) || u.match(/[_-](\d{3,4})\./);
    if (m) s += Number(m[1]);
    return s;
  };
  return [...list].sort((a, b) => score(b) - score(a))[0];
}

async function fromOpenFacts(base, code, sourceId, attempts) {
  const fields = 'product_name,product_name_ar,product_name_fr,brands,image_front_url,image_url,image_front_small_url,selected_images,categories_tags';
  const { data, status } = await fetchJSONStatus(`${base}/api/v2/product/${encodeURIComponent(code)}.json?fields=${fields}`, 3500);
  const p = data?.status === 1 ? data.product : null;
  attempts?.push({ source: sourceId, status: p ? 'hit' : (status === 'ok' ? 'miss' : status) });
  if (!p) return null;
  const name = (p.product_name_ar || p.product_name_fr || p.product_name || '').trim();
  const fallback = sourceId === 'openfoodfacts' ? 'food' : sourceId === 'openbeautyfacts' ? 'beauty' : sourceId === 'openpetfoodfacts' ? 'pets' : 'general';
  return {
    source: sourceId,
    source_url: `${base}/product/${encodeURIComponent(code)}`,
    name,
    brand: firstBrand(p.brands),
    image_url: pickBestImage(p),
    categoryGuess: guessCategory(p.categories_tags, fallback, `${name} ${p.brands || ''}`),
  };
}

async function fromUPCitemdb(code, attempts) {
  const { data, status } = await fetchJSONStatus(`https://api.upcitemdb.com/prod/trial/lookup?upc=${encodeURIComponent(code)}`, 2500);
  const item = data?.code === 'OK' ? data.items?.[0] : null;
  attempts?.push({ source: 'upcitemdb', status: item ? 'hit' : (status === 'ok' ? 'miss' : status) });
  if (!item) return null;
  return {
    source: 'upcitemdb',
    name: (item.title || '').trim(),
    brand: (item.brand || '').trim(),
    image_url: pickLargestImage(item.images),
    categoryGuess: guessCategory(item.category, 'general', `${item.title || ''} ${item.brand || ''}`),
  };
}

/* Round 31 (Lotfi: «نقدر نربط بأكثر من مكتبه» / «اربط عدة مكتبات
   لمختلف المنتجات»): specialised open libraries beside the four
   Open*Facts. All keyless + CORS-open, short timeouts, run as a
   parallel second wave only when the first wave left gaps.
   - ProductGuru (myproduct.guru): general/electronics, ~43M claimed,
     name+brand+category, no image, 60 req/min/IP, CC BY 4.0 own
     fields / ODbL for OFF-derived fields.
   - Open Library: books, ISBN-13 (978/979) only, cover image.
   - MusicBrainz: music releases by barcode (rate-limited; a 503
     busy answer is recorded, never blocks the verdict).
   - Wikidata (SPARQL, GTIN property P3962): sparse but open (CC0),
     label + image; last resort.
   Rejected after live tests 27 Dec 2026: Nudger MCP (403 with a
   browser Origin — no CORS), Open EAN/GTIN DB (needs a registered
   queryid, no CORS, shared trial id exhausted), gtinfetch.ai
   (CORS-open but returned a wrong product for a known code —
   a wrong name is worse than none), Google Books (429 keyless),
   Datakick (dead). Auto parts have no open API (TecDoc is paid);
   electronics rely on ProductGuru + UPCitemdb + Wikidata. */
async function fromProductGuru(code, attempts) {
  const { data, status } = await fetchJSONStatus(`https://myproduct.guru/lookup/${encodeURIComponent(code)}.json`, 3000);
  const hit = data?.found && data.name ? data : null;
  attempts?.push({ source: 'productguru', status: hit ? 'hit' : (status === 'ok' ? 'miss' : status) });
  if (!hit) return null;
  return {
    source: 'productguru',
    source_url: hit.web_url || `https://myproduct.guru/lookup/${encodeURIComponent(code)}.json`,
    name: String(hit.name).trim(),
    brand: String(hit.brand || '').trim(),
    image_url: '',
    categoryGuess: guessCategory(hit.category_name, 'general', `${hit.name} ${hit.brand || ''}`),
  };
}

async function fromOpenLibrary(code, attempts) {
  if (!/^97[89]\d{10}$/.test(code)) return null; // ISBN-13 only
  const { data, status } = await fetchJSONStatus(`https://openlibrary.org/isbn/${encodeURIComponent(code)}.json`, 3000);
  const hit = data?.title ? data : null;
  attempts?.push({ source: 'openlibrary', status: hit ? 'hit' : (status === 'ok' ? 'miss' : status) });
  if (!hit) return null;
  const cover = hit.covers?.[0];
  return {
    source: 'openlibrary',
    source_url: `https://openlibrary.org/isbn/${encodeURIComponent(code)}`,
    name: String(hit.title).trim(),
    brand: firstBrand(hit.publishers?.[0]),
    image_url: cover ? `https://covers.openlibrary.org/b/id/${cover}-L.jpg` : '',
    categoryGuess: 'books',
  };
}

async function fromGoogleBooks(code, attempts) {
  if (!/^97[89]\d{10}$/.test(code)) return null; // ISBN-13 only
  const { data, status } = await fetchJSONStatus(
    `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent('isbn:' + code)}&maxResults=1`, 3000);
  const info = data?.items?.[0]?.volumeInfo;
  attempts?.push({ source: 'googlebooks', status: info?.title ? 'hit' : (status === 'ok' ? 'miss' : status) });
  if (!info?.title) return null;
  return {
    source: 'googlebooks',
    source_url: info.infoLink || `https://books.google.com/books?vid=ISBN${code}`,
    name: String(info.title).trim(),
    brand: firstBrand(info.publisher),
    image_url: (info.imageLinks?.thumbnail || '').replace(/^http:/, 'https:'),
    categoryGuess: 'books',
  };
}

async function fromMusicBrainz(code, attempts) {
  const { data, status } = await fetchJSONStatus(
    `https://musicbrainz.org/ws/2/release/?query=${encodeURIComponent('barcode:' + code)}&fmt=json`, 3000);
  const rel = data?.releases?.[0];
  attempts?.push({ source: 'musicbrainz', status: rel ? 'hit' : (status === 'ok' ? 'miss' : status) });
  if (!rel?.title) return null;
  const artist = rel['artist-credit']?.[0]?.name || '';
  return {
    source: 'musicbrainz',
    source_url: `https://musicbrainz.org/release/${rel.id}`,
    name: artist ? `${rel.title} — ${artist}` : String(rel.title).trim(),
    brand: artist,
    image_url: '',
    categoryGuess: 'general',
  };
}

async function fromWikidata(code, attempts) {
  const variants = [...new Set([code, code.padStart(13, '0'), code.padStart(14, '0'),
    code.replace(/^0+/, '')])].filter(v => /^\d{8,14}$/.test(v));
  const values = variants.map(v => `"${v}"`).join(' ');
  const query = `SELECT ?item ?itemLabel ?image WHERE { VALUES ?gtin { ${values} } ?item wdt:P3962 ?gtin. OPTIONAL { ?item wdt:P18 ?image. } SERVICE wikibase:label { bd:serviceParam wikibase:language "ar,fr,en". } } LIMIT 1`;
  const { data, status } = await fetchJSONStatus(
    `https://query.wikidata.org/sparql?query=${encodeURIComponent(query)}&format=json`, 3500);
  const row = data?.results?.bindings?.[0];
  const name = row?.itemLabel?.value || '';
  const hit = row && name && !/^Q\d+$/.test(name) ? row : null;
  attempts?.push({ source: 'wikidata', status: hit ? 'hit' : (status === 'ok' ? 'miss' : status) });
  if (!hit) return null;
  return {
    source: 'wikidata',
    source_url: hit.item?.value || 'https://www.wikidata.org',
    name: name.trim(),
    brand: '',
    image_url: hit.image?.value || '',
    categoryGuess: guessCategory('', 'general', name),
  };
}

/**
 * Look up a barcode: local index first, then (round 30, Lotfi's
 * «اربط المكتبة كاملة») the four Open*Facts libraries in parallel —
 * Food, Products, Beauty, Pet Food — → UPCitemdb (best-effort: trial is rate-limited
 * and CORS-blocked on Pages), merging fields (first non-empty value
 * wins per field; a 'general' category guess does not block a later,
 * more specific one). Every source's outcome is recorded in
 * `attempts` and logged — failures are never silent.
 * @param {string} code
 * @param {(code: string) => Promise<{name?: string, image_url?: string, brand?: string, category?: string}|null>} [localLookupFn]
 * @returns {Promise<{found: boolean, source: string|null, sources: string[], attempts: Array<{source: string, status: string}>, name: string,
 *                    brand: string, image_url: string, categoryGuess: string, code: string}>}
 *   `source` is the first source that contributed data; `sources` lists every contributor.
 *   categoryGuess ∈ food|clothing|beauty|pharmacy|electronics|home|general.
 */
export async function lookupBarcode(code, localLookupFn, cacheFn = null) {
  const clean = String(code || '').trim();
  const out = { found: false, source: null, source_url: '', sources: [], attempts: [], name: '', brand: '', image_url: '', categoryGuess: 'general', code: clean };
  if (!clean) return out;

  const merge = hit => {
    if (!hit) return;
    let contributed = false;
    for (const f of ['name', 'brand', 'image_url']) {
      if (!out[f] && hit[f]) { out[f] = hit[f]; contributed = true; }
    }
    if (out.categoryGuess === 'general' && hit.categoryGuess && hit.categoryGuess !== 'general') {
      out.categoryGuess = hit.categoryGuess; contributed = true;
    }
    if (contributed || hit.name || hit.image_url) {
      if (!out.source) { out.source = hit.source; out.source_url = hit.source_url || ''; }
      if (!out.sources.includes(hit.source)) out.sources.push(hit.source);
    }
  };
  const complete = () => !!(out.name && out.brand && out.image_url && out.categoryGuess !== 'general');

  let localHit = false;
  if (typeof localLookupFn === 'function') {
    try {
      const d = await localLookupFn(clean);
      localHit = !!d;
      out.attempts.push({ source: 'local', status: d ? 'hit' : 'miss' });
      if (d) merge({
        source: 'local',
        name: (d.name || '').trim(),
        brand: (d.brand || '').trim(),
        image_url: d.image_url || '',
        categoryGuess: d.categoryGuess || d.category || 'general',
      });
    } catch { out.attempts.push({ source: 'local', status: 'error' }); }
  }
  // Round 27: the three Open*Facts sources run in parallel — the
  // sequential chain could take 4 × 6s before answering exists/not.
  if (!complete()) {
    const hits = await Promise.all([
      fromOpenFacts('https://world.openfoodfacts.org', clean, 'openfoodfacts', out.attempts),
      fromOpenFacts('https://world.openproductsfacts.org', clean, 'openproductsfacts', out.attempts),
      fromOpenFacts('https://world.openbeautyfacts.org', clean, 'openbeautyfacts', out.attempts),
      fromOpenFacts('https://world.openpetfoodfacts.org', clean, 'openpetfoodfacts', out.attempts),
    ]);
    hits.forEach(merge);
  }
  // Round 31 second wave (parallel, only on gaps): specialised
  // libraries — ProductGuru (general/electronics), Open Library
  // (books), MusicBrainz (music), Wikidata (CC0 last resort) —
  // beside UPCitemdb. Merge order = priority order.
  if (!complete()) {
    const hits = await Promise.all([
      fromProductGuru(clean, out.attempts),
      fromOpenLibrary(clean, out.attempts),
      fromGoogleBooks(clean, out.attempts),
      fromUPCitemdb(clean, out.attempts),
      fromMusicBrainz(clean, out.attempts),
      fromWikidata(clean, out.attempts),
    ]);
    hits.forEach(merge);
  }

  out.found = !!(out.name || out.brand || out.image_url);
  // Round 30: a library hit the local index did not have is saved
  // back into barcode_index (create-only, with source attribution)
  // so the next scan of this code is answered locally. Best-effort
  // and never blocking the verdict: anonymous customers cannot
  // write under the rules, and that failure is silent by design.
  if (!localHit && out.found && out.name && out.source && out.source !== 'local' && typeof cacheFn === 'function') {
    try {
      const r = cacheFn(clean, { name: out.name, brand: out.brand || null, image_url: out.image_url || null,
        category: out.categoryGuess || 'general', source: out.source, source_url: out.source_url || null });
      if (r && typeof r.catch === 'function') r.catch(() => {});
      out.cached = true;
    } catch { /* cache is best-effort */ }
  }
  try { console.info('[LanGo barcode]', clean, out.attempts.map(a => `${a.source}:${a.status}`).join(' ')); } catch { /* logging is best-effort */ }
  return out;
}

/* ═══════════ RECENT SCANS ═══════════ */

/** @returns {Array<{code: string, name: string, ts: number}>} newest first, max 10. */
export function loadRecentScans() {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    return Array.isArray(raw) ? raw.filter(r => r && r.code).slice(0, RECENT_MAX) : [];
  } catch { return []; }
}

/** Add a scan (dedupe by code, newest first). Returns the updated list. */
export function pushRecentScan({ code, name = '', ts = Date.now() } = {}) {
  if (!code) return loadRecentScans();
  const list = loadRecentScans().filter(r => r.code !== code);
  list.unshift({ code: String(code), name: String(name || ''), ts });
  const trimmed = list.slice(0, RECENT_MAX);
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(trimmed)); } catch { /* storage full/blocked */ }
  return trimmed;
}
