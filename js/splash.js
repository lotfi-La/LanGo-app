// LanGo r32 — opening glow, precise Cosmic match (Lotfi, 27 Dec 2026).
// v2.3.14 optimisation (Lotfi: smoother, lighter, no quality loss;
// PC opening slow): shader noise calls halved (motion-blur taps 4->3
// near / 4->1 far, far fbm 3->2 octaves renormalised, mass trail
// 3->2 taps weight/centroid-compensated), split precision (highp
// only for hash/noise/coords, mediump colour math, highp fallback),
// canvas capped 236px wide start on every viewport (desktop never
// renders larger than phone-class) with adaptive down/upscaling,
// glow fps capped at 30 only when the device cannot hold 60 (DOM
// logo glide stays every rAF), riser style writes stop once settled,
// pause on document.hidden, loop + GL context released at reveal.
// CSS full-screen blur removed (css/app.css): the diffuse shader
// upscaled ~6x is already softer than the blur was.
//
// Reference: instagram.com/reel/DhbavI4IJOK (Loophouse "Cosmic") — fog +
// movement only, no writings. Watched-frame facts: deep dark background,
// darkest corners; a shape whose core is near-white/overexposed; pale
// colour then deeper bloom around it; smooth diffuse volumetric haze,
// edges dissolving with no hard outline; bloom bleeding to every edge of
// the frame; slow colour/brightness cycle, subtle pulse, near-static
// composition. Adapted to LanGo colours: orange-red #EB5B38 dominant,
// blue #1B6AC9 accent. Full screen, pure glow — no bubble/droplet.
// Lotfi verdict on precise dark version: «جيدة لكن ارجع لألوان اول
// تجربة و ابرز الكتابات» — same precise bloom, but back to first-
// experiment colours (creamy #FAF8F5, light airy) and writings sharp
// and prominent from the start (ink title, no dissolve/blur).
//
// Technique (proper bloom, as taught — not ad-hoc gradients):
//   1. Scene field: domain-warped fractal noise (isotropic, so no
//      vertical column) + a wide gaussian core, aspect-corrected so the
//      glow spreads across the whole frame and bleeds off every edge.
//   2. Bright-pass with a soft-knee threshold isolates the hot regions.
//   3. Multi-scale blur: the bright field is summed at three radii with
//      exponential falloff (the shader equivalent of multi-pass blur
//      mip chain) — tight halo, mid bloom, wide atmospheric wash.
//   4. Additive compositing over a deep graded background whose hue
//      cycles slowly (maroon -> coral -> orange -> blue wash), then
//      filmic (ACES-approx) tonemapping, vignette and fine grain.
// Implemented as one WebGL1 fragment shader, no libraries, no external
// assets, rendered at capped resolution. Logo/name emerge FROM the glow:
// heavy blur + overexposure at first, sharpening as the reveal nears
// (presentation only — the artwork itself is untouched). No skip button,
// no progress bar: tap anywhere skips, invisibly.
//
// requestAnimationFrame drives everything, so it animates even at
// Android animation scale x0. Reveal is timer-driven (js/app.js), never
// animationend; 2.6s failsafe. Reduced motion (what x0 reports) softens
// and slows instead of skipping, else Lotfi would never see it; the real
// off switch is the in-app «الحركات» toggle: one still frame, sharp logo.
(function () {
  'use strict';
  var splash = document.getElementById('splash');
  if (!splash) return;
  var canvas = splash.querySelector('.splash-glow');
  var veil = splash.querySelector('.splash-veil');
  var mark = splash.querySelector('.splash-mark');
  var title = splash.querySelector('.splash-title');
  var sub = splash.querySelector('.splash-sub');

  var motionOff = false;
  try { motionOff = localStorage.getItem('lango_motion') === '0'; } catch (e) { /* ignore */ }
  var reduced = false;
  try { reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { /* ignore */ }

  var leaving = false;
  var start = null; // anchored to first rAF frame, so slow boot/shader compile
  // does not eat the emergence timeline before first paint
  function nowMs() { return (window.performance && performance.now) ? performance.now() : Date.now(); }

  function failsafeReveal() {
    if (typeof stopOpeningSound === 'function' && !window.__langoSoundByTap) stopOpeningSound(200);
    if (typeof stopLoop === 'function') stopLoop();
    if (!splash.classList.contains('active')) return;
    splash.classList.remove('active');
    var customer = document.getElementById('customer');
    if (customer && !document.querySelector('.screen.active')) customer.classList.add('active');
  }
  var failsafe = setTimeout(failsafeReveal, 2600);
  splash.addEventListener('click', function () {
    if (!window.__langoSplashReady) { clearTimeout(failsafe); failsafeReveal(); }
  });

  // ── Opening sound (v2.3.16 reliability, Lotfi: always immediate) ─
  // WebAudio, not <audio>: the site CSP (default-src 'self') blocks
  // data: media, and decodeAudioData gives exact start/stop control.
  // Decoded immediately at splash start (54KB, ~ms) so it starts in
  // sync with the glow; if decode somehow lands >1.2s late it is
  // dropped rather than starting out of sync. Single instance, never
  // replays. Autoplay-blocked (context suspended): first tap/key
  // while the splash is still up starts it (that tap also skips, so
  // it plays over the reveal); no interaction = no late surprise.
  // Hard stop (short fade, no click) on skip / timer reveal / page
  // hidden; listeners removed and context closed on end/stop.
  // Device silent/mute respected via the OS audio route; gain 0.9.
  var soundState = 'idle'; // idle|decoding|playing|blocked|ended|stopped|late
  var soundCtx = null, soundGain = null, soundSrc = null, soundBuf = null;
  var soundT0 = nowMs(), soundStartedByTap = false, soundArmed = false, soundPendingTap = false;
  var soundCleanupTimer = 0, soundRetryTimer = 0, soundGlowReady = false;
  var soundDecodeMs = -1, soundStartMs = -1;
  function disarmSound() {
    if (!soundArmed) return;
    soundArmed = false;
    document.removeEventListener('pointerdown', soundOnInteract, true);
    document.removeEventListener('mousedown', soundOnInteract, true);
    document.removeEventListener('touchend', soundOnInteract, true);
    document.removeEventListener('keydown', soundOnInteract, true);
  }
  function cleanupSound() {
    disarmSound();
    clearTimeout(soundCleanupTimer);
    clearInterval(soundRetryTimer); soundRetryTimer = 0;
    try { if (soundSrc) { soundSrc.onended = null; soundSrc.disconnect(); } } catch (e) { /* ignore */ }
    try { if (soundGain) soundGain.disconnect(); } catch (e) { /* ignore */ }
    if (soundCtx && soundCtx.state !== 'closed') {
      try { var cp = soundCtx.close(); if (cp && cp.catch) cp.catch(function () {}); } catch (e) { /* ignore */ }
    }
    soundSrc = null; soundGain = null; soundCtx = null; soundBuf = null;
  }
  function stopOpeningSound(fadeMs) {
    if (soundState !== 'playing') {
      // Blocked by autoplay (regular tab): keep the first-interaction
      // listener armed past the reveal instead of giving up.
      if (soundState === 'blocked' && nowMs() - soundT0 <= 60000) { armSound(); return; }
      disarmSound(); if (soundState === 'blocked') soundState = 'stopped'; return;
    }
    soundState = 'stopped';
    disarmSound();
    var fade = (fadeMs || 150) / 1000;
    try {
      var t = soundCtx.currentTime;
      soundGain.gain.cancelScheduledValues(t);
      soundGain.gain.setValueAtTime(soundGain.gain.value, t);
      soundGain.gain.linearRampToValueAtTime(0, t + fade);
      soundSrc.stop(t + fade + 0.02);
    } catch (e) { /* ignore */ }
    soundCleanupTimer = setTimeout(cleanupSound, (fadeMs || 150) + 120);
  }
  function startOpeningSound() {
    if (!soundCtx || !soundBuf || soundState === 'playing' ||
        soundState === 'ended' || soundState === 'stopped') return;
    if (window.__langoOpeningSoundPlayed) return; // single instance
    window.__langoOpeningSoundPlayed = true; soundPendingTap = false;
    try {
      soundSrc = soundCtx.createBufferSource();
      soundSrc.buffer = soundBuf;
      soundGain = soundCtx.createGain();
      soundGain.gain.value = 0.9;
      soundSrc.connect(soundGain);
      soundGain.connect(soundCtx.destination);
      soundSrc.onended = function () {
        if (soundState === 'playing') soundState = 'ended';
        cleanupSound();
      };
      soundSrc.start(0);
      soundState = 'playing';
      soundStartMs = Math.round(nowMs() - soundT0);
      disarmSound();
    } catch (e) { soundState = 'stopped'; cleanupSound(); }
  }
  function maybeStartSound(fromTap) {
    if (!soundCtx || !soundBuf) return;
    if (soundState === 'playing' || soundState === 'ended' ||
        soundState === 'stopped' || soundState === 'late') return;
    if (soundCtx.state === 'running') {
      if (!fromTap && !soundGlowReady && nowMs() - soundT0 < 400) return; // frame() retries
      if (!fromTap && (leaving || !splash.classList.contains('active')) &&
        nowMs() - soundT0 > 60000) return; // regular-tab window
      startOpeningSound();
    } else {
      soundState = 'blocked';
      armSound();
    }
  }
  function soundOnInteract() {
    // Regular browser tab (not installed): autoplay is blocked until
    // the first interaction, which may come after the splash has
    // revealed (Lotfi, 27 Dec 2026: sound in app, silent in tab).
    // First interaction anywhere within 60s plays it at once.
    if (nowMs() - soundT0 > 60000) { disarmSound(); cleanupSound(); return; }
    disarmSound();
    soundStartedByTap = true; window.__langoSoundByTap = true;
    soundPendingTap = true; // decode may still be running: start on decode
    if (!soundCtx) return;
    try {
      var rp = soundCtx.resume();
      if (rp && rp.then) rp.then(function () { maybeStartSound(true); }).catch(function () {});
      else maybeStartSound(true);
    } catch (e) { /* ignore */ }
    // Also start synchronously inside the gesture (iOS): the source
    // begins the moment the context flips to running.
    if (soundBuf && soundState !== 'playing') startOpeningSound();
  }
  function armSound() {
    if (soundArmed || soundState === 'playing') return;
    soundArmed = true;
    document.addEventListener('pointerdown', soundOnInteract, true);
    document.addEventListener('mousedown', soundOnInteract, true);
    document.addEventListener('touchend', soundOnInteract, true);
    document.addEventListener('keydown', soundOnInteract, true);
  }
  try {
    var AC = window.AudioContext || window.webkitAudioContext;
    if (AC && window.LanGoOpeningSound &&
        !window.__langoOpeningSoundPlayed) {
      var boot = window.LanGoOpeningAudio;
      soundCtx = (boot && boot.ctx) ? boot.ctx : new AC({ latencyHint: 'interactive' });
      soundState = 'decoding';
      armSound(); // capture a tap even while decoding
      // Autoplay can flip to running late (engagement/PWA heuristics):
      // never miss that moment — statechange + a short retry loop
      // during the splash, each resume() chained into maybeStart.
      var tryResume = function () {
        if (!soundCtx || soundState === 'playing' || soundState === 'ended' ||
            soundState === 'stopped') return;
        if (soundCtx.state === 'running') { maybeStartSound(soundPendingTap); return; }
        try {
          var rp = soundCtx.resume();
          if (rp && rp.then) rp.then(function () { maybeStartSound(soundPendingTap); })
            .catch(function () {});
        } catch (e) { /* ignore */ }
      };
      try { soundCtx.onstatechange = tryResume; } catch (e) { /* ignore */ }
      tryResume();
      soundRetryTimer = setInterval(function () {
        if (soundState === 'playing' || soundState === 'ended' ||
            soundState === 'stopped' || nowMs() - soundT0 > 3000) {
          clearInterval(soundRetryTimer); soundRetryTimer = 0; return;
        }
        tryResume();
      }, 500);
      var onDecoded = function (buf) {
        soundBuf = buf;
        soundDecodeMs = Math.round(nowMs() - soundT0);
        if (soundPendingTap) { maybeStartSound(true); return; }
        if (soundCtx && soundCtx.state !== 'running') {
          try {
            var rp = soundCtx.resume(); // autoplay attempt (engaged PWA)
            if (rp && rp.then) rp.then(function () { maybeStartSound(false); })
              .catch(function () { maybeStartSound(false); });
            else maybeStartSound(false);
          } catch (e) { maybeStartSound(false); }
        } else maybeStartSound(false);
      };
      var onDecodeFail = function () { soundState = 'stopped'; cleanupSound(); };
      if (boot && boot.buf) onDecoded(boot.buf);
      else if (boot) boot.onReady = onDecoded;
      else {
        // Fallback decode on an OfflineAudioContext: it always runs,
        // even while the playback context is suspended by autoplay
        // policy (decode on a suspended context can stall).
        var bin = atob(window.LanGoOpeningSound.split(',')[1] || '');
        var bytes = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        var OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
        var decoder = OAC ? new OAC(1, 44100 * 3, 44100) : soundCtx;
        var dp = decoder.decodeAudioData(bytes.buffer, onDecoded, onDecodeFail);
        if (dp && dp.catch) dp.catch(function () { /* callback path handles */ });
      }
    }
  } catch (e) { soundState = 'stopped'; cleanupSound(); }
  // Skip tap: stop at once — unless this tap just unlocked the sound
  // (autoplay was blocked), then let it play over the reveal.
  splash.addEventListener('pointerdown', function () {
    if (soundState === 'playing' && !soundStartedByTap)
      stopOpeningSound(140);
  }, true);
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { if (soundState === 'playing') stopOpeningSound(60); }
    else if (soundCtx && soundBuf) maybeStartSound(soundPendingTap);
  });

  // ── WebGL glow shader ────────────────────────────────────────────
  var VERT = 'attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}';
  var FRAG = [
    'precision mediump float;',
    'uniform highp vec2 uRes; uniform highp float uTime; uniform float uIntensity; uniform float uFlare;',
    // hash / value noise / fbm — highp only here: the hash fract()
    // needs fp32 range; colour math below is mediump (fp16 on mobile
    // GPUs, ~2x ALU rate) with no visible change on a diffuse glow.
    'highp float hash(highp vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}',
    'highp float noise(highp vec2 p){highp vec2 i=floor(p),f=fract(p);highp vec2 u=f*f*(3.-2.*f);',
    ' return mix(mix(hash(i),hash(i+vec2(1,0)),u.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),u.x),u.y);}',
    'highp float fbm(highp vec2 p){highp float v=0.,a=.55;for(int i=0;i<3;i++){v+=a*noise(p);p=p*2.13+vec2(5.2,1.3);a*=.5;}return v;}',
    // 2-octave fbm for the far layer, renormalised (x.9625/.825) so
    // its mean/range match the 3-octave version it replaces
    'highp float fbm2(highp vec2 p){highp float v=.55*noise(p)+.275*noise(p*2.13+vec2(5.2,1.3));return v*1.1667;}',
    // soft-knee bright pass (bloom threshold)
    'float brightPass(float v,float th,float knee){float x=max(v-th,0.);return x*x/(x+knee);}',
    'void main(){',
    ' highp vec2 uv=gl_FragCoord.xy/uRes;',
    ' float asp=uRes.x/uRes.y;',
    ' vec2 q=vec2((uv.x-.5)*asp,uv.y-.46);',          // aspect-corrected, centre slightly high
    ' highp float t=uTime;',
    // colour cycle phase (warm->blue), livelier now (Lotfi: more movement)
    ' float cyc=.5+.5*sin(t*.9);',
    ' float cyc2=.5+.5*sin(t*.9+2.1);',
    // FLOW + BLUR focus (Lotfi: «ركز لي على ال blur», Flow glow blur,
    // AI-app/PS5 opening glass): the whole fog field ADVECTS — it
    // streams diagonally across the full screen, swirls slowly around
    // the centre, and is sampled with MOTION BLUR (the field averaged
    // along its own flow direction, like a long-exposure smear), so
    // every coloured mass is a heavy soft blur with no edges at all.
    // LUXURY choreography (Lotfi: «خليه فخم أكثر» — movement, not
    // colours): depth parallax (far fog drifts slow/small, near fog
    // streams faster/larger), eased curved paths, one refined sheen.
    ' float ang=.13*sin(t*.38); float ca=cos(ang),sa=sin(ang);',
    ' highp vec2 qs=mat2(ca,-sa,sa,ca)*q;',                 // slow swirl
    ' highp vec2 flow=vec2(-.30,-.17);',                    // stream direction
    ' highp vec2 p=qs*1.85+flow*t*1.25;',                   // NEAR layer: faster
    ' highp vec2 warp=vec2(fbm(p+vec2(t*.16,-t*.11)),fbm(p+vec2(5.2-t*.13,1.3+t*.15)));',
    ' highp vec2 pw=p+(warp-.5)*2.6;',
    // motion-blur taps: average the fog along the flow (temporal smear)
    ' float fog=0.;',
    ' for(int i=0;i<3;i++){float k=float(i)*.5-.5;',
    '  fog+=fbm(pw+flow*k*.85);}',
    ' fog*=.3333;',
    // FAR layer: half speed, finer scale, counter-drift = parallax
    // depth. Its old motion-blur offsets were <=0.05 noise units —
    // one centre tap of 2-octave fbm is visually identical.
    ' float fog2=fbm2(qs*.95+vec2(11.7,3.1)-flow*t*.45);',
    // three blurred light masses on EASED CURVED paths (easeInOut +
    // arc lift, like a premium product film), motion-blur trail behind
    ' float mass=0.; float massB=0.;',
    ' for(int i=0;i<3;i++){float fi=float(i);',
    '  float ph=fract(t*.13+fi*.37);',
    '  float eph=ph*ph*(3.-2.*ph);',                        // easeInOut
    '  vec2 c=mix(vec2(-.80,-.58),vec2(.80,.64),eph);',
    '  c.y+=.34*sin(eph*3.14159+fi*1.7);',                  // arc
    '  c.x+=.10*sin(t*.6+fi*2.4);',                         // gentle sway
    '  float sph=sin(ph*3.14159); float fade=sph*sqrt(sph);',
    '  float rad=mix(4.4,2.6,sph);',                        // swell mid-path
    // trail: 2 taps (weights 1.15/.95, second at 1.58 steps) match
    // the old 3-tap trail total weight, centroid and spread
    '  for(int j=0;j<2;j++){float fj=float(j);',
    '   vec2 cc=c-vec2(.30,.20)*(fj*1.58)*.15;',
    '   float dd=dot(q-cc,q-cc);',
    '   float g=exp(-dd*rad*(i==1?1.9:1.))*fade*(1.15-fj*.20);',
    '   if(i==1) massB+=g; else mass+=g;}}',
    // wide gaussian core + fog + sweeping masses = scene field
    ' float d2=dot(q,q);',
    ' float core=exp(-d2*4.6);',
    ' float field=fog*.46+fog2*.24+core*.70+mass*.55+massB*.30;',
    // multi-scale bloom: three exponential-falloff radii (blur mip chain)
    ' float b1=brightPass(field,.46,.14);',
    ' float halo=exp(-d2*7.0)*.9;',                    // tight halo
    ' float mid=exp(-d2*2.4)*.58;',                    // mid bloom
    ' float bloom=b1*1.25+halo*.10+mid*.06;',
    // first-experiment colours: creamy #FAF8F5 base, light and airy.
    // On a light ground bloom composites by tinting (normal blending),
    // not additive: fog banks dye the cream orange / blue / amber.
    ' vec3 bg=vec3(.980,.973,.961);',
    ' vec3 col=bg;',
    // blue accent wash in the fog banks, breathing with the cycle
    ' float blueAmt=smoothstep(.68,1.,fog2)*(.05+.04*cyc);',
    ' col=mix(col,vec3(.36,.58,.92),blueAmt*.6);',
    ' col=mix(col,vec3(.106,.416,.788),blueAmt*smoothstep(.6,.98,fog2)*.35);',
    // amber whisper in the warm banks
    ' col=mix(col,vec3(.961,.702,.008),smoothstep(.55,.9,fog)*.14*cyc2);',
    // warm bloom ramp by energy: peach -> coral -> orange-red #EB5B38
    ' float e=clamp(bloom*1.45,0.,1.3);',
    ' vec3 warm=mix(vec3(1.,.85,.72),vec3(.98,.55,.38),smoothstep(.04,.5,e));',
    ' warm=mix(warm,vec3(.922,.357,.220),smoothstep(.5,.95,e));',
    ' float warmAmt=clamp(e*.9,0.,.78)*uIntensity;',
    ' col=mix(col,warm,warmAmt);',
    // blue accent survives over the warm where fog banks are cool
    ' col=mix(col,vec3(.30,.55,.92),smoothstep(.6,.98,fog2)*(.07+.09*cyc)*(1.-clamp(e,0.,1.)));',
    // softened white-hot core: bright peach-white heart behind the
    // writings, so ink text stays high-contrast and prominent
    ' float pulse=.97+.03*sin(t*1.6);',
    ' float hot=brightPass(field,1.0,.2)*1.6+exp(-d2*20.)*.8;',
    ' col=mix(col,vec3(1.,.99,.97),clamp(hot,0.,.5)*uIntensity*pulse);',
    ' col=mix(col,vec3(1.,.93,.85),uFlare*(exp(-d2*1.6)*.55+.18));', // reveal flare
    // blue sweeping mass keeps its colour over the warm field
    ' col=mix(col,vec3(.20,.48,.90),clamp(massB*.20,0.,.24)*uIntensity);',
    // GLASS sheen pass (opening-glass / PS5): a soft diagonal specular
    // band refracts across the whole screen once, with orange/blue
    // chromatic fringes either side — heavily blurred, no hard line.
    // ONE refined sheen pass, timed to cross as the writings settle
    // (~0.55s -> 1.65s, easeInOut), not a looping stripe
    ' float sheenRaw=clamp((t-.55)/1.1,0.,1.);',
    ' float sheenPh=sheenRaw*sheenRaw*(3.-2.*sheenRaw);',
    ' float sheenEnv=sin(sheenRaw*3.14159);',
    ' float band=(q.x*.72+q.y*.70)-mix(-1.15,1.15,sheenPh);',
    ' float sheen=exp(-band*band*7.)*sheenEnv;',
    ' col=mix(col,vec3(1.,.995,.985),clamp(sheen*.5,0.,.55)*uIntensity);',
    ' float bo1=band-.15; float bo2=band+.15;',
    ' col=mix(col,vec3(.98,.52,.34),exp(-bo1*bo1*20.)*.20*uIntensity*sheenEnv);',
    ' col=mix(col,vec3(.30,.56,.93),exp(-bo2*bo2*20.)*.20*uIntensity*sheenEnv);',
    // gentle warm vignette, corners a touch deeper cream (not dark)
    ' col*=1.-.05*smoothstep(.2,1.1,d2);',
    ' col=mix(vec3(dot(col,vec3(.299,.587,.114))),col,1.06);', // saturation grade
    // fine grain, barely-there on cream
    ' highp vec2 gp=gl_FragCoord.xy; col+=(hash(gp+fract(t)*371.)-.5)*.012;',
    ' gl_FragColor=vec4(col,1.);',
    '}'
  ].join('\n');

  // ── Adaptive resolution ──────────────────────────────────────────
  // Internal canvas is capped phone-class on EVERY viewport (desktop
  // must not render larger than a phone: the glow is diffuse and CSS
  // upscales it ~6x on PC, so extra pixels buy nothing visible).
  // Start low for a smooth first glide, scale down further if frame
  // times stay high, scale up one step if comfortably at 60fps.
  var vw = Math.max(1, window.innerWidth), vh = Math.max(1, window.innerHeight);
  var aspect = vh / vw;
  var startW = Math.min(236, Math.max(200, Math.round(vw * 0.60)));
  var maxW = Math.min(260, Math.max(startW, Math.round(vw * 0.70)));
  var minW = Math.max(140, Math.round(startW * 0.62));
  var curW = startW;

  var gl = null, prog = null, uRes, uTime, uIntensity, uFlare;
  function setCanvasWidth(w) {
    curW = w;
    if (!canvas) return;
    canvas.width = w;
    canvas.height = Math.max(1, Math.round(w * aspect));
    if (gl) gl.viewport(0, 0, canvas.width, canvas.height);
  }
  function initGL() {
    if (!canvas) return false;
    try { gl = canvas.getContext('webgl', { antialias: false, depth: false, stencil: false,
                                            alpha: false, powerPreference: 'low-power' }) ||
                 canvas.getContext('experimental-webgl'); } catch (e) { gl = null; }
    if (!gl) return false;
    function sh(type, src) {
      var s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
    }
    function build(frag) {
      var vs = sh(gl.VERTEX_SHADER, VERT), fs = sh(gl.FRAGMENT_SHADER, frag);
      if (!vs || !fs) return null;
      var pr = gl.createProgram();
      gl.attachShader(pr, vs); gl.attachShader(pr, fs); gl.linkProgram(pr);
      return gl.getProgramParameter(pr, gl.LINK_STATUS) ? pr : null;
    }
    // Split-precision shader first; all-highp retry if a driver
    // rejects mixed precision (never lose the glow over precision).
    prog = build(FRAG) || build(FRAG.replace('precision mediump float;', 'precision highp float;'));
    if (!prog) return false;
    gl.useProgram(prog);
    var buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    var loc = gl.getAttribLocation(prog, 'p');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    uRes = gl.getUniformLocation(prog, 'uRes');
    uTime = gl.getUniformLocation(prog, 'uTime');
    uIntensity = gl.getUniformLocation(prog, 'uIntensity');
    uFlare = gl.getUniformLocation(prog, 'uFlare');
    setCanvasWidth(startW);
    return true;
  }
  var glOk = initGL();
  if (!glOk && canvas) setCanvasWidth(startW);

  var speed = reduced ? 0.55 : 1;
  var renders = 0;
  function render(tSec, intensity, flare) {
    if (!glOk) return;
    renders++;
    gl.uniform2f(uRes, canvas.width, canvas.height);
    gl.uniform1f(uTime, tSec * speed);
    gl.uniform1f(uIntensity, intensity);
    gl.uniform1f(uFlare, flare || 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  function smooth(a, b, x) {
    var t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  }

  // Writings prominent (Lotfi: «ابرز الكتابات»): logo/name/tagline
  // sharp and readable almost immediately — no dissolve, no blur
  // emergence; only a gentle 6px rise + fade from 0.85 opacity.
  // Seamless handoff from the OS PWA splash: first frame matches the
  // system splash (logo alone, centred, larger), then the logo
  // glides up and settles as glow + writings fade in. No break.
  // Style writes are cached and stop entirely once each element has
  // settled — after ~1.2s the DOM side costs nothing per frame.
  var risers = [
    { el: mark, delay: 0, dur: 450, doneAt: 780 },
    { el: title, delay: 70, dur: 450, doneAt: 780 },
    { el: sub, delay: 150, dur: 450, doneAt: 860 }
  ];
  var writeCache = new WeakMap();
  function write(el, prop, val) {
    var c = writeCache.get(el);
    if (!c) { c = {}; writeCache.set(el, c); }
    if (c[prop] !== val) { c[prop] = val; el.style[prop] = val; }
  }
  risers.forEach(function (r) { if (r.el) write(r.el, 'filter', 'none'); });
  if (mark) write(mark, 'opacity', '1');
  var risersSettled = false;
  function setRisers(elapsed, finalSharp) {
    if (risersSettled && !finalSharp) return;
    for (var i = 0; i < risers.length; i++) {
      var r = risers[i]; if (!r.el) continue;
      if (!finalSharp && elapsed > r.doneAt && r.settled) continue;
      if (r.el === mark) {
        var mp = finalSharp ? 1 : smooth(0, 1, elapsed / 780);
        write(r.el, 'transform', 'translateY(' + ((1 - mp) * 92).toFixed(1) + 'px) scale(' +
          (1.18 - 0.18 * mp).toFixed(3) + ')');
      } else {
        var tp = finalSharp ? 1 : smooth(0, 1, (elapsed - 260 - r.delay) / r.dur);
        write(r.el, 'opacity', tp.toFixed(3));
        write(r.el, 'transform', 'translateY(' + ((1 - tp) * 10).toFixed(1) + 'px)');
      }
      if (finalSharp || elapsed >= r.doneAt) r.settled = true;
    }
    if (canvas && (finalSharp || elapsed <= 900))
      write(canvas, 'opacity', (finalSharp ? 1 : smooth(0, 1, elapsed / 850)).toFixed(3));
    if (veil && (finalSharp || elapsed <= 1250))
      write(veil, 'opacity', (finalSharp ? 0 : (1 - smooth(0, 1, elapsed / 1200)) * 0.10).toFixed(3));
    if (finalSharp || elapsed >= 1250) risersSettled = true;
  }

  var rafId = 0, running = false;
  function stopLoop() {
    running = false;
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
  }
  function releaseGL() {
    // Reveal is done: free the GPU context instead of holding it for
    // the whole session. The splash never re-opens.
    if (gl) {
      try {
        var ext = gl.getExtension('WEBGL_lose_context');
        if (ext) ext.loseContext();
      } catch (e) { /* ignore */ }
    }
    glOk = false;
  }

  function leave() {
    if (leaving) return;
    leaving = true;
    // Reveal: sound stops with the splash (300ms fade, no abrupt cut),
    // unless a tap just unlocked it — then it finishes over the site.
    if (!soundStartedByTap) stopOpeningSound(300);
    else disarmSound();
    clearTimeout(failsafe);
    stopLoop();
    splash.classList.add('splash-leaving');
    if (motionOff) { splash.style.opacity = '0'; releaseGL(); return; }
    var t0 = nowMs(), lastGlow = 0;
    var fade = function (now) {
      var p = Math.min(1, (now - t0) / 340);
      var e = 1 - Math.pow(1 - p, 2);
      splash.style.opacity = String(1 - e);
      // bloom flares as it reveals; glow respects the slow-device cap,
      // the DOM fade itself stays every rAF
      if (p >= 1 || !glowInterval || now - lastGlow >= glowInterval - 1) {
        lastGlow = now;
        render(start ? (now - start) / 1000 : 1.6, 1, e * 0.9);
      }
      if (p < 1) requestAnimationFrame(fade);
      else releaseGL();
    };
    requestAnimationFrame(fade);
  }

  // ── Frame pacing: adaptive quality + smart fps cap ───────────────
  // Cap the GLOW at 30fps only when the device cannot hold 60 (frame
  // EMA > 23ms); the DOM logo glide keeps updating every rAF, so the
  // movement the eye tracks stays smooth. Cap lifts if frames recover.
  var ema = 0, frames = 0, lastFrame = 0, lastGlowAt = 0;
  var glowInterval = 0, goodFrames = 0, lastAdapt = 0, upscales = 0;
  function adapt(now, elapsed) {
    if (frames <= 6 || !ema) return; // ignore boot/compile jank
    if (ema > 23 && !glowInterval && elapsed > 300) { glowInterval = 1000 / 30; goodFrames = 0; }
    else if (glowInterval) {
      if (ema < 17.3) { if (++goodFrames > 50) { glowInterval = 0; goodFrames = 0; } }
      else goodFrames = 0;
    }
    if (now - lastAdapt < 350) return;
    if (ema > 21 && curW > minW) {
      setCanvasWidth(Math.max(minW, Math.round(curW * 0.82)));
      lastAdapt = now;
    } else if (ema < 17.4 && elapsed > 650 && curW < maxW && upscales < 1 && !glowInterval) {
      setCanvasWidth(Math.min(maxW, Math.round(curW * 1.12)));
      upscales++;
      lastAdapt = now;
    }
  }

  window.LanGoSplash = {
    leave: leave,
    stats: function () {
      return { canvasW: canvas ? canvas.width : 0, canvasH: canvas ? canvas.height : 0,
               emaMs: Math.round(ema * 10) / 10, glowFpsCap: glowInterval ? 30 : 0,
               frames: frames, renders: renders, risersSettled: risersSettled,
               sound: soundState, soundCtx: soundCtx ? soundCtx.state : 'none',
               soundArmed: soundArmed, soundPendingTap: soundPendingTap,
               soundDecodeMs: soundDecodeMs, soundStartMs: soundStartMs };
    }
  };

  if (motionOff) {
    soundGlowReady = true; maybeStartSound(false);
    render(1.6, 0.95, 0);           // one still glow frame
    setRisers(0, true);             // sharp, visible content
    return;
  }
  // No WebGL (rare): CSS gradient fallback bg, but logo still emerges
  // sharp via the same rAF loop below (render() is a no-op).

  var hiddenAt = 0;
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      hiddenAt = nowMs();
      stopLoop(); // pause: no rendering while hidden
    } else if (!leaving && splash.classList.contains('active') && !running) {
      if (start !== null && hiddenAt) start += nowMs() - hiddenAt; // timeline doesn't jump
      hiddenAt = 0;
      lastFrame = 0;
      running = true;
      rafId = requestAnimationFrame(frame);
    }
  });

  setRisers(0, false);
  function frame(now) {
    rafId = 0;
    if (leaving || !splash.classList.contains('active')) { running = false; return; }
    if (document.hidden) { running = false; return; } // visibilitychange resumes
    if (start === null) { start = now; soundGlowReady = true; maybeStartSound(false); }
    var elapsed = now - start;
    if (lastFrame) {
      var dt = now - lastFrame;
      if (dt > 0 && dt <= 120) ema = ema ? ema * 0.85 + dt * 0.15 : dt;
    }
    lastFrame = now;
    frames++;
    adapt(now, elapsed);
    var bloomRaw = Math.min(1, elapsed / 900);
    var bloomIn = 1 - Math.pow(1 - bloomRaw, 3); // easeOutCubic, premium settle
    if (!glowInterval || now - lastGlowAt >= glowInterval - 1) {
      lastGlowAt = now;
      render(elapsed / 1000, 0.25 + 0.75 * bloomIn, 0);
    }
    setRisers(elapsed, false);
    if (elapsed < 2400) rafId = requestAnimationFrame(frame);
    else { running = false; setRisers(0, true); }
  }
  running = true;
  rafId = requestAnimationFrame(frame);
})();
