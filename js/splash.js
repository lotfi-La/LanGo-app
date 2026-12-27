// LanGo r32 — opening glow, precise Cosmic match (Lotfi, 27 Dec 2026).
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
    if (!splash.classList.contains('active')) return;
    splash.classList.remove('active');
    var customer = document.getElementById('customer');
    if (customer && !document.querySelector('.screen.active')) customer.classList.add('active');
  }
  var failsafe = setTimeout(failsafeReveal, 2600);
  splash.addEventListener('click', function () {
    if (!window.__langoSplashReady) { clearTimeout(failsafe); failsafeReveal(); }
  });

  // ── WebGL glow shader ────────────────────────────────────────────
  var VERT = 'attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}';
  var FRAG = [
    'precision highp float;',
    'uniform vec2 uRes; uniform float uTime; uniform float uIntensity; uniform float uFlare;',
    // hash / value noise / fbm
    'float hash(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}',
    'float noise(vec2 p){vec2 i=floor(p),f=fract(p);vec2 u=f*f*(3.-2.*f);',
    ' return mix(mix(hash(i),hash(i+vec2(1,0)),u.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),u.x),u.y);}',
    'float fbm(vec2 p){float v=0.,a=.55;for(int i=0;i<3;i++){v+=a*noise(p);p=p*2.13+vec2(5.2,1.3);a*=.5;}return v;}',
    // soft-knee bright pass (bloom threshold)
    'float brightPass(float v,float th,float knee){float x=max(v-th,0.);return x*x/(x+knee);}',
    'vec3 aces(vec3 x){return clamp(x*(2.51*x+.03)/(x*(2.43*x+.59)+.14),0.,1.);}',
    'void main(){',
    ' vec2 uv=gl_FragCoord.xy/uRes;',
    ' float asp=uRes.x/uRes.y;',
    ' vec2 q=vec2((uv.x-.5)*asp,uv.y-.46);',          // aspect-corrected, centre slightly high
    ' float t=uTime;',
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
    ' vec2 qs=mat2(ca,-sa,sa,ca)*q;',                       // slow swirl
    ' vec2 flow=vec2(-.30,-.17);',                          // stream direction
    ' vec2 p=qs*1.85+flow*t*1.25;',                         // NEAR layer: faster
    ' vec2 warp=vec2(fbm(p+vec2(t*.16,-t*.11)),fbm(p+vec2(5.2-t*.13,1.3+t*.15)));',
    ' vec2 pw=p+(warp-.5)*2.6;',
    // motion-blur taps: average the fog along the flow (temporal smear)
    ' float fog=0.; float fog2=0.;',
    ' for(int i=0;i<4;i++){float k=float(i)/3.-.5;',
    '  fog+=fbm(pw+flow*k*.85);',
    // FAR layer: half speed, finer scale, counter-drift = parallax depth
    '  fog2+=fbm(qs*.95+vec2(11.7,3.1)-flow*t*.45+flow*k*.35);}',
    ' fog*=.25; fog2*=.25;',
    // three blurred light masses on EASED CURVED paths (easeInOut +
    // arc lift, like a premium product film), motion-blur trail behind
    ' float mass=0.; float massB=0.;',
    ' for(int i=0;i<3;i++){float fi=float(i);',
    '  float ph=fract(t*.13+fi*.37);',
    '  float eph=ph*ph*(3.-2.*ph);',                        // easeInOut
    '  vec2 c=mix(vec2(-.80,-.58),vec2(.80,.64),eph);',
    '  c.y+=.34*sin(eph*3.14159+fi*1.7);',                  // arc
    '  c.x+=.10*sin(t*.6+fi*2.4);',                         // gentle sway
    '  float fade=pow(sin(ph*3.14159),1.5);',
    '  float rad=mix(4.4,2.6,sin(ph*3.14159));',            // swell mid-path
    '  for(int j=0;j<3;j++){vec2 cc=c-vec2(.30,.20)*float(j)*.15;',
    '   float dd=dot(q-cc,q-cc);',
    '   float g=exp(-dd*rad*(i==1?1.9:1.))*fade*(1.-float(j)*.30);',
    '   if(i==1) massB+=g; else mass+=g;}}',
    // wide gaussian core + fog + sweeping masses = scene field
    ' float d2=dot(q,q);',
    ' float core=exp(-d2*4.6);',
    ' float field=fog*.46+fog2*.24+core*.70+mass*.55+massB*.30;',
    // multi-scale bloom: three exponential-falloff radii (blur mip chain)
    ' float b1=brightPass(field,.46,.14);',
    ' float halo=exp(-d2*7.0)*.9;',                    // tight halo
    ' float mid=exp(-d2*2.4)*.58;',                    // mid bloom
    ' float wash=exp(-d2*.85)*.20;',                    // wide atmospheric wash to edges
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
    ' col=mix(col,vec3(.98,.52,.34),exp(-pow(band-.15,2.)*20.)*.20*uIntensity*sheenEnv);',
    ' col=mix(col,vec3(.30,.56,.93),exp(-pow(band+.15,2.)*20.)*.20*uIntensity*sheenEnv);',
    // gentle warm vignette, corners a touch deeper cream (not dark)
    ' col*=1.-.05*smoothstep(.2,1.1,d2);',
    ' col=mix(vec3(dot(col,vec3(.299,.587,.114))),col,1.06);', // saturation grade
    // fine grain, barely-there on cream
    ' col+=(hash(gl_FragCoord.xy+fract(t)*371.)-.5)*.012;',
    ' gl_FragColor=vec4(col,1.);',
    '}'
  ].join('\n');

  var gl = null, prog = null, uRes, uTime, uIntensity, uFlare;
  function initGL() {
    if (!canvas) return false;
    try { gl = canvas.getContext('webgl', { antialias: false, depth: false, stencil: false }) ||
                 canvas.getContext('experimental-webgl'); } catch (e) { gl = null; }
    if (!gl) return false;
    function sh(type, src) {
      var s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
    }
    var vs = sh(gl.VERTEX_SHADER, VERT), fs = sh(gl.FRAGMENT_SHADER, FRAG);
    if (!vs || !fs) return false;
    prog = gl.createProgram();
    gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return false;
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
    // capped resolution: glow is diffuse, half-res is invisible, fast on weak phones
    var w = Math.min(300, Math.max(200, Math.round(window.innerWidth * 0.65)));
    canvas.width = w;
    canvas.height = Math.round(w * window.innerHeight / Math.max(1, window.innerWidth));
    gl.viewport(0, 0, canvas.width, canvas.height);
    return true;
  }
  var glOk = initGL();

  var speed = reduced ? 0.55 : 1;
  function render(tSec, intensity, flare) {
    if (!glOk) return;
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
  var risers = [
    { el: mark, delay: 0, dur: 450 },
    { el: title, delay: 70, dur: 450 },
    { el: sub, delay: 150, dur: 450 }
  ];
  function setRisers(elapsed, finalSharp) {
    // Seamless handoff from the OS PWA splash (Lotfi, 27 Dec 2026:
    // logo jumped between the orange first screen and the glow): the
    // first painted frame matches the system splash — creamy ground,
    // logo alone, centred and larger — then the logo glides up and
    // settles at its opening size as glow + writings fade in. No break.
    for (var i = 0; i < risers.length; i++) {
      var r = risers[i]; if (!r.el) continue;
      var p = finalSharp ? 1 : smooth(0, 1, (elapsed - r.delay) / r.dur);
      r.el.style.filter = 'none';
      if (r.el === mark) {
        var mp = finalSharp ? 1 : smooth(0, 1, elapsed / 780);
        r.el.style.opacity = '1';
        r.el.style.transform = 'translateY(' + ((1 - mp) * 92).toFixed(1) + 'px) scale(' +
          (1.18 - 0.18 * mp).toFixed(3) + ')';
      } else {
        var tp = finalSharp ? 1 : smooth(0, 1, (elapsed - 260 - r.delay) / r.dur);
        r.el.style.opacity = String(tp);
        r.el.style.transform = 'translateY(' + ((1 - tp) * 10).toFixed(1) + 'px)';
      }
    }
    if (canvas) canvas.style.opacity = String(finalSharp ? 1 : smooth(0, 1, elapsed / 850));
    if (veil) veil.style.opacity = String(finalSharp ? 0 : (1 - smooth(0, 1, elapsed / 1200)) * 0.10);
  }

  function leave() {
    if (leaving) return;
    leaving = true;
    clearTimeout(failsafe);
    splash.classList.add('splash-leaving');
    if (motionOff) { splash.style.opacity = '0'; return; }
    var t0 = nowMs();
    var fade = function (now) {
      var p = Math.min(1, (now - t0) / 340);
      var e = 1 - Math.pow(1 - p, 2);
      splash.style.opacity = String(1 - e);
      render(start ? (now - start) / 1000 : 1.6, 1, e * 0.9); // bloom flares as it reveals
      if (p < 1) requestAnimationFrame(fade);
    };
    requestAnimationFrame(fade);
  }
  window.LanGoSplash = { leave: leave };

  if (motionOff) {
    render(1.6, 0.95, 0);           // one still glow frame
    setRisers(0, true);             // sharp, visible content
    return;
  }
  // No WebGL (rare): CSS gradient fallback bg, but logo still emerges
  // sharp via the same rAF loop below (render() is a no-op).

  setRisers(0, false);
  function frame(now) {
    if (leaving || !splash.classList.contains('active')) return;
    if (start === null) start = now;
    var elapsed = now - start;
    var bloomRaw = Math.min(1, elapsed / 900);
    var bloomIn = 1 - Math.pow(1 - bloomRaw, 3); // easeOutCubic, premium settle
    render(elapsed / 1000, 0.25 + 0.75 * bloomIn, 0);
    setRisers(elapsed, false);
    if (elapsed < 2400) requestAnimationFrame(frame);
    else setRisers(0, true);
  }
  requestAnimationFrame(frame);
})();
