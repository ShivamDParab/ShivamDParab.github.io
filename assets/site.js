/*
  The stage behind the page: a small simulated thermal camera.

  Every picture is drawn twice. Once in grey on a coarse grid, where brightness means temperature; that grid then
  spreads, glows and cools like real heat (see simulate). And once as thin crisp lines on top, the way a thermal
  camera overlays edges from its normal lens. Changing picture needs no animation of its own: the old one cools
  while the new one warms up.

  The page tells one story from top to bottom, and the pictures follow it: the chip behind the name draws the trace
  under the quote, the trace unfolds into a landscape, each project at work has a picture of its own, and a heating wire
  connects the stops of the timeline.

  A click or tap sends a shockwave through the picture (see strike). Of the words on the page, only the name joins in.

  The page works without this file. All text is in index.html; this only adds the pictures and the two demos.
*/
(() => {
  'use strict';

  const root = document.documentElement;
  const $ = (id) => document.getElementById(id);
  const stage = $('stage'), heatCanvas = $('heat'), edgeCanvas = $('edges'), lensCanvas = $('lens');
  const heatCtx = heatCanvas.getContext('2d'), edge = edgeCanvas.getContext('2d');
  const sourceCanvas = document.createElement('canvas');
  const source = sourceCanvas.getContext('2d', { willReadFrequently: true });
  if (!heatCtx || !edge || !source) return;

  const printCanvas = $('print'), printCtx = printCanvas.getContext('2d');
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  root.classList.add('live');

  // ---------------------------------------------------------------- helpers

  const TAU = Math.PI * 2;
  const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
  const mix = (a, b, t) => a + (b - a) * t;
  const ramp = (a, b, v) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };
  const grey = (v) => { const g = Math.round(clamp(v) * 255); return `rgb(${g},${g},${g})`; };
  const DISPLAY = '"Special Gothic Condensed One", "Arial Narrow", sans-serif';
  const TEXT = '"Special Gothic", system-ui, sans-serif';

  // ---------------------------------------------------------------- palettes: temperature 0..1 to colour

  const PALETTES = {
    iron: [[0, '#07061a'], [0.13, '#130f42'], [0.29, '#431379'], [0.44, '#8f1570'], [0.57, '#cc2848'], [0.7, '#ef5b2b'], [0.83, '#fb9f28'], [0.93, '#ffdc66'], [1, '#fffaea']],
    // white-hot with an isotherm alarm: everything is grey until it crosses the limit
    alarm: [[0, '#08080f'], [0.2, '#1b1c29'], [0.42, '#494b5e'], [0.6, '#878a99'], [0.76, '#d3d3d2'], [0.82, '#ff9a3c'], [0.91, '#ff4a1c'], [1, '#ffe27a']],
    ice: [[0, '#03101c'], [0.16, '#07294a'], [0.34, '#0a4c7d'], [0.5, '#12749f'], [0.65, '#3fa9b8'], [0.78, '#a9dcc9'], [0.89, '#ffdf94'], [1, '#fffaf0']],
    moss: [[0, '#03110f'], [0.16, '#06302c'], [0.34, '#0b5849'], [0.52, '#1d8a62'], [0.67, '#7cbb5c'], [0.82, '#e8d766'], [1, '#fffbe8']],
    infra: [[0, '#0a0413'], [0.16, '#260a42'], [0.36, '#571388'], [0.55, '#9426bd'], [0.72, '#cf52dd'], [0.86, '#f5a3ee'], [1, '#fff4ff']],
  };
  const STEPS = 1024;
  const luts = Object.fromEntries(Object.entries(PALETTES).map(([name, stops]) => {
    const lut = new Uint32Array(STEPS);
    const rgb = stops.map(([at, hex]) => [at, parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)]);
    for (let i = 0, s = 0; i < STEPS; i++) {
      const v = i / (STEPS - 1);
      while (s < rgb.length - 2 && v > rgb[s + 1][0]) s++;
      const a = rgb[s], b = rgb[s + 1], t = clamp((v - a[0]) / (b[0] - a[0]));
      lut[i] = (255 << 24) | (mix(a[3], b[3], t) << 16) | (mix(a[2], b[2], t) << 8) | mix(a[1], b[1], t);
    }
    return [name, lut];
  }));

  // Thermal paper: the white section darkens a little where it is warm.
  const paper = new Uint32Array(STEPS).map((_, i) => ((clamp((i / STEPS - 0.05) * 0.62) * 255) << 24) | (0x3a << 16) | (0x10 << 8) | 0x15);

  // ---------------------------------------------------------------- size and layout

  const screenful = document.createElement('i'); // 100svh: a screen with the phone's address bar showing
  screenful.style.cssText = 'position:fixed;top:0;height:100svh;visibility:hidden;pointer-events:none';
  document.body.append(screenful);
  let vw = 0, vh = 0, frameH = 0, wide = true, live = true, stale = true, dpr = 1;
  let gw = 0, gh = 0, fieldH = 0, field, next, glow, glow2, bw = 0, bh = 0, image, pixels, nothing;
  let coarse = 1, sharp = 2; // both give way if this device can't keep up
  let column, share, line; // for spreading the coarse glow over a fine row
  const noise = new Float32Array(4096).map(() => (Math.random() - 0.5) * 14);

  function resize() {
    vw = stage.clientWidth; vh = stage.clientHeight;
    frameH = screenful.offsetHeight || vh;
    wide = vw >= 640 && vw / frameH > 1.25;
    live = frameH >= (wide ? 330 : 400); // zoomed in further than that, the words need the whole screen
    root.classList.toggle('live', live);
    root.classList.toggle('stacked', !wide);
    root.classList.toggle('low', wide && frameH < 480);
    if (!live) {
      root.classList.remove('on-paper', 'on-line'); root.classList.add('at-top');
      for (const { copy } of copies) copy.style.opacity = '';
    }
    dpr = Math.min(devicePixelRatio || 1, sharp);
    edgeCanvas.width = lensCanvas.width = Math.round(vw * dpr); edgeCanvas.height = lensCanvas.height = Math.round(vh * dpr);

    const cell = clamp(Math.sqrt((vw * vh) / 96000), 2.6, 6) * coarse;
    gw = Math.max(60, Math.round(vw / cell)); gh = Math.max(60, Math.round(vh / cell));
    for (const c of [heatCanvas, sourceCanvas, printCanvas]) { c.width = gw; c.height = gh; }
    nothing = new Uint8ClampedArray(gw * gh * 4);
    const before = field && { field, w: field.length / fieldH, h: fieldH };
    field = new Float32Array(gw * gh); next = new Float32Array(gw * gh);
    if (before) for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) field[y * gw + x] = before.field[((y / gh) * before.h | 0) * before.w + ((x / gw) * before.w | 0)];
    fieldH = gh;
    bw = (gw >> 2) + 2; bh = (gh >> 2) + 2;
    glow = new Float32Array(bw * bh); glow2 = new Float32Array(bw * bh);
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) glow[y * bw + x] = field[Math.min(gh - 1, y * 4) * gw + Math.min(gw - 1, x * 4)];
    column = new Uint16Array(gw); share = new Float32Array(gw); line = new Float32Array(bw);
    for (let x = 0; x < gw; x++) { const g = x / 4 + 0.5; column[x] = Math.min(bw - 2, g | 0); share[x] = g - column[x]; }
    image = heatCtx.createImageData(gw, gh);
    pixels = new Uint32Array(image.data.buffer);
    stale = true;
    for (const s of wire.stops) s.pad = undefined;
    if (live) { place(); seat(); }
  }

  // Where each picture stands: next to the words on a wide screen, above them otherwise. All of it is measured from
  // the words, so a picture never ends up behind them. `k` is 0 where they leave no room for one.
  const at = {}, trace = $('trace');
  function place() {
    const h = frameH, low = wide && h < 480, bar = h < 480 ? 48 : 60;
    const copy = (id) => $(id).querySelector('.copy');
    const above = (id) => copy(id).offsetTop - bar;
    const beside = (id) => copy(id).offsetLeft + copy(id).offsetWidth + 24;
    const title = $('top').querySelector('h1'), name = title.offsetTop, left = copy('predict').offsetLeft;
    const end = vw - (low ? 16 : left); // the right edge of the pictures; the scale stands in the margin beyond it
    const big = at.big = Math.round(clamp(h * 0.05, 23, 46)); // type inside the pictures
    at.small = wide && h > 560 ? 15 : 13;

    // the quote's trace is drawn by a small chip at its right end; in the next section it becomes the front line of a landscape
    const gap = trace.offsetHeight, pen = Math.min(gap * 0.39, vw * 0.15);
    at.pen = { x: vw - left - pen * 1.04, y: trace.offsetTop + gap * 0.54, R: pen };
    const land = copy('wonderbiz'), under = land.offsetTop + land.offsetHeight;
    at.land = low ? { x0: beside('wonderbiz'), x1: vw + 14, y0: bar + 4, y1: h - 14, n: 13 }
      : wide ? { x0: -14, x1: vw + 14, y0: under + h * 0.02, y1: h * 0.95, n: 19 } : { x0: -14, x1: vw + 14, y0: bar + 6, y1: land.offsetTop - 22, n: 14 };

    if (wide) {
      const R = Math.min(h * 0.54, vw * 0.36), under = name + title.offsetHeight;
      at.hero = { x: Math.max(vw * 0.71, beside('top') - 16 + R * 1.03), y: Math.max(under + R * 0.58, Math.min(under + R * 0.68, h - R * 0.56)), R }; // its traces run on behind the name, the chip itself doesn't
      const screens = (id) => { const room = end - beside(id); return { x: beside(id) + room / 2, y: h * 0.47, s: Math.min(h * 0.52, room / 1.72), k: 1 }; };
      at.device = screens('platform'); at.trio = screens('sync');
      at.student = at.palm = { x: vw * 0.73, y: h * 0.63, s: Math.min(h * 0.212, vw * 0.14), k: 1 };
      const edge = beside('contact') - 24, w = Math.min(h * 0.212, (vw - edge) / 4.2);
      at.wave = { x: edge + (vw - edge) * 0.52, y: h * 0.65, s: w, k: 1 };
    } else {
      const R = Math.min(vw * 0.62, name / 1.2);
      at.hero = { x: vw * 0.5, y: name - R * 0.62, R };
      // `tall`: height of the picture in its own units, `up`: how much of that is above its middle
      const fit = (id, x, tall, up, most, spare = 10) => {
        const room = above(id) - spare, size = Math.max(8, Math.min(most, room / tall));
        return { x: vw * x, y: bar + Math.max(0, room - size * tall) / 2 + size * up, R: size, s: size, k: room > 84 ? 1 : 0 };
      };
      at.device = fit('platform', 0.5, 1.34, 0.6, vw * 0.52);
      at.trio = fit('sync', 0.5, 1.18, 0.37, vw * 0.52, 42);
      at.palm = fit('palm', 0.55, 4.2, 2.56, vw * 0.25);
      at.student = fit('education', 0.55, 4.2, 2.56, vw * 0.25);
      at.wave = fit('contact', 0.55, 4.2, 2.56, vw * 0.25);
    }

    // a plain box for the pictures that fill one: `tall` is the most height they use for their width
    const box = (id, tall, least) => {
      const x0 = wide ? beside(id) + (low ? 0 : vw * 0.02) : left, y0 = bar + (wide && !low ? h * 0.05 : 4);
      const room = wide ? h - y0 - (low ? 14 : h * 0.07) : above(id) - 20, w = Math.min(end - x0, room * (wide ? 1.6 : 2.4)), high = Math.min(room, w * tall);
      return { x: x0 + (end - x0 - w) / 2, y: y0 + (room - high) / 2, w, h: high, k: room > (least || 150) ? 1 : 0 };
    };
    at.drift = box('migrate', 0.92, 96); at.post = box('sealed', 0.8); at.cover = box('coverage', 1.16); at.reviews = box('reviews', 0.86, 110);

    // the chart runs the full width above the words; on a low screen it stands beside them too
    const cx = low ? beside('predict') : left;
    at.chart = { x: cx, w: vw - (low ? 16 : left) - cx, y0: low ? h - 46 : Math.min(h * 0.53, above('predict') + bar - 52), y1: bar + (wide ? 34 : 14) };
    at.chart.k = at.chart.y0 - at.chart.y1 > 44 ? 1 : 0;
  }

  // ---------------------------------------------------------------- MotorPredict: a toy model of one motor, driven by its load

  const LIMIT = 100, AMBIENT = 30, LAG = 16; // deg C, deg C, seconds
  const motor = { load: 0.6, temp: 0, touched: false };
  const settles = (load) => AMBIENT + 62 * load * load; // where the temperature would level off
  motor.temp = settles(motor.load);
  const N = 36; // seconds of history on the chart
  let slice = 0, kick = 0; // `kick` is how hard the visitor has just clicked or scrolled: it jolts the readings and the chip
  const waver = Array.from({ length: N + 1 }, (_, i) => (Math.sin(i * 1.7) + Math.sin(i * 0.61)) * 1.5 * clamp((N - 1 - i) / 4));
  const history = waver.map((w) => motor.temp + w);

  // With reduced motion there is no clock. The picture is a still, taken eight seconds after the load changed.
  function pose() {
    const was = settles(0.6), end = settles(motor.load), since = (s) => (s > 0 ? (end - was) * (1 - Math.exp(-s / LAG)) : 0);
    waver.forEach((w, i) => { history[i] = was + w + since(Math.min(8, 9 + i - N)); });
    motor.temp = was + since(8);
  }

  function runMotor(dt, scrolled) {
    kick = Math.max(kick * Math.exp(-dt * 2.2), clamp(Math.abs(scrolled) / 160));
    motor.temp += (settles(motor.load) + kick * 6 - motor.temp) * (1 - Math.exp(-dt / LAG));
    slice += dt;
    history[N] = motor.temp;
    if (slice >= 1) { slice %= 1; history.shift(); history.push(motor.temp); }
  }

  // Seconds until the limit at this load, or Infinity if it levels off below it.
  function timeLeft() {
    const end = settles(motor.load);
    if (motor.temp >= LIMIT) return 0;
    return end <= LIMIT ? Infinity : -LAG * Math.log((end - LIMIT) / (end - motor.temp));
  }

  // ---------------------------------------------------------------- picture 1: a chip at work

  const shape = (draw) => { const p = new Path2D(); draw(p); return p; };
  const circle = (p, r, x = 0, y = 0) => { p.moveTo(x + r, y); p.arc(x, y, r, 0, TAU); };

  // Drawn around its middle. The package reaches to 0.5 on each side, the traces that fan out from its pins to 1.
  const PINS = 11, CORES = 4, DIE = 0.33;
  const wires = [];
  for (let side = 0; side < 4; side++) for (let i = 0; i < PINS; i++) {
    const o = (i - (PINS - 1) / 2) * 0.08, out = 0.62 + (0.4 - Math.abs(o)) * 0.42, aside = o * 0.75, far = out + Math.abs(aside);
    const end = o ? Math.max(far + 0.03, [0.98, 0.84, 0.93, 0.79, 0.89][(i * 3 + side * 2) % 5]) : 1;
    const c = [1, 0, -1, 0][side], s = [0, 1, 0, -1][side];
    const p = [[0.56, o], [out, o], [far, o + aside], [end, o + aside]].map(([u, v]) => [u * c - v * s, u * s + v * c]), len = [0];
    for (let n = 1; n < p.length; n++) len.push(len[n - 1] + Math.hypot(p[n][0] - p[n - 1][0], p[n][1] - p[n - 1][1]));
    wires.push({ p, len, all: len[len.length - 1] });
  }
  const chip = {
    body: shape((p) => p.rect(-0.5, -0.5, 1, 1)),
    die: shape((p) => p.rect(-DIE - 0.03, -DIE - 0.03, DIE * 2 + 0.06, DIE * 2 + 0.06)),
    mark: shape((p) => circle(p, 0.018, -0.44, -0.44)),
    pins: shape((p) => { for (let i = 0; i < PINS; i++) { const o = (i - (PINS - 1) / 2) * 0.08 - 0.018; p.rect(0.5, o, 0.06, 0.036); p.rect(-0.56, o, 0.06, 0.036); p.rect(o, 0.5, 0.036, 0.06); p.rect(o, -0.56, 0.036, 0.06); } }),
    wires: shape((p) => { for (const w of wires) w.p.forEach(([x, y], n) => (n ? p.lineTo(x, y) : p.moveTo(x, y))); }),
    ends: shape((p) => { for (const w of wires) circle(p, 0.014, ...w.p[3]); }),
    parts: shape((p) => { for (const x of [-0.86, 0.86]) for (const y of [-0.86, 0.86]) { p.rect(x - 0.06, y - 0.05, 0.12, 0.036); p.rect(x - 0.06, y + 0.014, 0.12, 0.036); } }),
  };

  function drawChip(c, hot, P, k, t) {
    if (k < 0.01) return;
    const cell = (DIE * 2) / CORES, side = cell * 0.84;
    c.save(); c.translate(P.x, P.y); c.scale(P.R, P.R); c.lineJoin = 'round';
    const fill = (p, v) => { c.fillStyle = grey(v * k); c.fill(p); };
    const line = (p, a, w = 1) => { c.lineWidth = w / P.R; c.strokeStyle = `rgba(255,246,228,${a * k})`; c.stroke(p); };
    if (hot) {
      c.lineWidth = Math.max(0.016, 2.5 / P.R); c.strokeStyle = grey(0.27 * k); c.stroke(chip.wires);
      fill(chip.ends, 0.45); fill(chip.parts, 0.3); fill(chip.pins, 0.42); fill(chip.body, 0.31); fill(chip.die, 0.46);
    } else { line(chip.wires, 0.34); line(chip.ends, 0.6); line(chip.parts, 0.45); line(chip.pins, 0.5); line(chip.body, 0.7, 1.3); line(chip.mark, 0.6); line(chip.die, 0.55); }
    // each core warms up and cools down as work is handed to it, and wakes under the pointer
    for (let i = 0; i < CORES * CORES; i++) {
      const col = i % CORES, row = (i / CORES) | 0, x = -DIE + col * cell + (cell - side) / 2, y = -DIE + row * cell + (cell - side) / 2;
      if (hot) {
        const busy = Math.sin(t * 0.9 + i * 2.4) * Math.sin(t * 0.37 + i * 1.3 + 1);
        const near = pointer.on && !calm.matches ? hump(Math.hypot(P.x + (x + side / 2) * P.R - pointer.x, P.y + (y + side / 2) * P.R - pointer.y), 0, P.R * 0.16) : 0;
        c.fillStyle = grey(clamp(0.7 + busy * 0.24 + near * 0.3 + kick * 0.06) * k); c.fillRect(x, y, side, side);
      } else {
        c.lineWidth = 1 / P.R; c.strokeStyle = `rgba(255,246,228,${0.6 * k})`; c.strokeRect(x, y, side, side);
        if (P.R > 120) { c.strokeStyle = `rgba(255,246,228,${0.3 * k})`; c.strokeRect(x + side * 0.12, y + side * 0.12, side * 0.44, side * 0.76); for (const n of [0.12, 0.4, 0.68]) c.strokeRect(x + side * 0.66, y + side * n, side * 0.22, side * 0.2); }
      }
    }
    // signals on their way in and out
    c.fillStyle = hot ? grey(0.92 * k) : `rgba(255,250,238,${0.9 * k})`; c.beginPath();
    wires.forEach((w, i) => {
      if (i % 2) return;
      const u = wrap(t * (0.26 + (i % 5) * 0.05) + i * 0.37, 1.5); if (u > 1) return;
      const [x, y] = along(w, w.all * (i % 4 ? u : 1 - u)), r = hot ? Math.max(0.02, 2.6 / P.R) : 2 / P.R;
      c.moveTo(x + r, y); c.arc(x, y, r, 0, TAU);
    });
    c.fill(); c.restore();
  }

  // ---------------------------------------------------------------- the trace: what the code listens to

  // Under the quote it is the signal that the chip sends: calm, then a tremor, then calm again. Then the camera tips back
  // and the older traces show behind it, each one a moment further away. Scrolling lets the trouble in them build up.
  const wrap = (x, every) => ((x % every) + every) % every;
  const hump = (x, middle, width) => Math.exp(-(((x - middle) / width) ** 2));
  const tremor = (x) => Math.sin(x * 0.2) * (0.07 + 0.93 * hump(wrap(x, 760), 380, 105)) + Math.sin(x * 0.083) * 0.05;
  // Height 0..1 of the trace numbered `m`, at `x` from 0 to 1 across. Neighbours look alike, so peaks join into ridges.
  const ridge = (x, m, build) => {
    const swirl = Math.sin(x * 19 + m * 0.55) + 0.75 * Math.sin(x * 43 - m * 0.8 + 2) + 0.5 * Math.sin(x * 88 + m * 1.3);
    const where = hump(x, 0.64 + 0.09 * Math.sin(m * 0.16), 0.17) * (0.22 + 0.78 * build) + hump(x, 0.2, 0.09) * (0.1 + 0.2 * build);
    return (0.05 + where) * ((swirl / 2.25 + 1) / 2) ** 1.5;
  };

  // So many lines of changing brightness are slow to draw on a canvas, so their heat is written into the grid directly.
  const relief = []; // back to front
  function stampRelief(data) {
    const sx = vw / gw, sy = gh / vh;
    for (const { seen, from, step, base, on, split } of relief) {
      const floor = Math.min(gh - 1, base * sy), last = seen.length / 3 - 2;
      for (let x = 0, before = -1; x < gw; x++) {
        const along = ((x + 0.5) * sx - from) / step; if (along < 0 || along > last + 1) continue;
        const n = Math.min(last, along | 0) * 3, u = along - n / 3, y = mix(seen[n + 1], seen[n + 4], u) * sy, heat = mix(seen[n + 2], seen[n + 5], u) * on * 255;
        for (let j = Math.max(0, Math.ceil(y)); j <= floor; j++) { const i = (j * gw + x) << 2; data[i] = mix(data[i], 13 * on, split); }
        if (before < 0) before = y;
        const top = Math.min(y, before) - 0.8, end = Math.max(y, before) + 0.8; before = y;
        for (let j = Math.max(0, Math.floor(top)); j < Math.min(gh, end); j++) { const i = (j * gw + x) << 2, v = heat * (Math.min(j + 1, end) - Math.max(j, top)); if (v > data[i]) data[i] = v; }
      }
    }
  }

  function drawTrace(c, hot, k, split, build, t) {
    if (k < 0.01) return;
    const P = at.pen, L = at.land, rows = split > 0.01 ? L.n : 1, pace = calm.matches ? 9 : t * 0.9, born = pace % 1, newest = Math.floor(pace);
    const from = mix(-12, L.x0, split), to = mix(P.x - P.R * 1.01, L.x1, split), tall = (L.y1 - L.y0) * 0.62, ran = t * 84;
    const back = L.y0 + tall * 0.5;
    c.save(); c.lineJoin = 'round'; c.lineCap = hot ? 'butt' : 'round';
    for (let i = rows - 1; i >= 0; i--) {
      const depth = i ? i - 1 + born : 0, far = Math.min(1, depth / (L.n - 1)), m = i ? newest - i + 1 : pace;
      const on = i ? k * split * ramp(1, 0.55, far) : k; if (on < 0.01) continue;
      const base = mix(P.y, mix(L.y1, back, far * (1.3 - 0.3 * far)), split), high = tall * mix(1, 0.5, far) * (i ? ramp(-0.4, 1, depth) : 0.35);
      const step = hot ? (split < 0.9 && !i ? 6 : clamp(vw / 90, 4, 18)) : split < 0.9 && !i ? 2.5 : clamp(vw / 205, 2, 9), path = new Path2D(), seen = [];
      for (let x = from, n = 0; x < to + step; x += step, n++) {
        const near = pointer.on && !calm.matches ? 0.35 * hump(Math.hypot(x - pointer.x, (base - pointer.y) * 1.6), 0, 110) : 0;
        const v = split > 0.01 ? ridge(x / vw, m, build) + near * split + (waves.length ? Math.abs(swell(x, base)) * 0.5 : 0) : 0;
        const wave = split < 1 ? tremor(x + ran) * (1 + near * 2.5) : 0;
        const y = base - mix(wave * P.R * 0.94, v * high, split);
        n ? path.lineTo(x, y) : path.moveTo(x, y);
        if (hot) seen.push(x, y, mix(0.4 + Math.abs(wave) * 0.5, 0.2 + v * 1.05, split));
      }
      if (hot && split > 0.01) { relief.push({ seen, from, step, base, on, split }); continue; }
      if (split > 0.01) { // nearer traces stand in front of the older ones
        const body = new Path2D(path); body.lineTo(to + step, base + 2); body.lineTo(from, base + 2); body.closePath();
        c.save(); c.globalAlpha = split; c.globalCompositeOperation = 'destination-out'; c.fill(body); c.restore();
      }
      if (hot) {
        c.lineWidth = 7;
        for (let n = 3; n < seen.length; n += 3) { c.strokeStyle = grey(seen[n + 2] * on); c.beginPath(); c.moveTo(seen[n - 3], seen[n - 2]); c.lineTo(seen[n], seen[n + 1]); c.stroke(); }
      } else { c.lineWidth = mix(1.5, mix(1.5, 0.9, far), split); c.strokeStyle = `rgba(255,250,238,${0.85 * on * mix(1, 0.45, far)})`; c.stroke(path); }
    }
    c.restore();
  }

  // ---------------------------------------------------------------- picture 2: live readings and where they are heading

  const chartY = (deg) => mix(at.chart.y0, at.chart.y1, clamp((deg - 20) / 105, -0.05, 1.1));
  const NOW = 0.62; // where "now" stands on the chart, as a share of its width

  function drawChart(c, hot, k) {
    if (k < 0.01) return;
    const C = at.chart, nowX = C.x + C.w * NOW, end = settles(motor.load), span = 30, ahead = C.w * (1 - NOW);
    const later = (s) => end + (motor.temp - end) * Math.exp(-s / LAG);
    const slide = calm.matches ? 0 : slice;
    const past = new Path2D(), soon = new Path2D();
    for (let i = 0; i < N; i++) {
      const x = C.x + C.w * NOW * ((i + 1 - slide) / N), y = chartY(mix(history[i], history[i + 1], slide));
      i ? past.lineTo(x, y) : past.moveTo(x, y);
    }
    past.lineTo(nowX, chartY(motor.temp));
    for (let s = 0; s <= span; s += 1.5) { const x = nowX + (s / span) * ahead, y = chartY(later(s)); s ? soon.lineTo(x, y) : soon.moveTo(x, y); }
    const yLimit = chartY(LIMIT), left = timeLeft();

    if (hot) {
      c.save(); c.lineCap = c.lineJoin = 'round';
      const under = new Path2D(past); under.lineTo(nowX, C.y0 + 8); under.lineTo(C.x, C.y0 + 8); under.closePath();
      c.fillStyle = grey(0.27 * k); c.fill(under);
      c.lineWidth = 9; c.strokeStyle = grey(0.86 * k); c.stroke(past);
      c.lineWidth = 7; c.strokeStyle = grey((left < Infinity ? 0.74 : 0.46) * k); c.stroke(soon);
      c.fillStyle = grey(k); c.beginPath(); c.arc(nowX, chartY(motor.temp), 11, 0, TAU); c.fill();
      if (left > 0 && left < span) { c.beginPath(); c.arc(nowX + (left / span) * ahead, yLimit, 12 + Math.sin(performance.now() / 160) * 4, 0, TAU); c.fill(); }
      c.restore();
      return;
    }
    const ink = (a) => `rgba(255,248,232,${a * k})`;
    c.save();
    c.lineWidth = 1; c.strokeStyle = ink(0.28); c.beginPath(); c.moveTo(C.x, C.y0 + 8); c.lineTo(C.x + C.w, C.y0 + 8); c.stroke();
    c.setLineDash([3, 6]); c.strokeStyle = ink(0.85); c.beginPath(); c.moveTo(C.x, yLimit); c.lineTo(C.x + C.w, yLimit); c.stroke();
    c.setLineDash([7, 7]); c.lineWidth = 2; c.stroke(soon);
    c.setLineDash([]); c.stroke(past);
    c.lineWidth = 1; c.strokeStyle = ink(0.35); c.beginPath(); c.moveTo(nowX, C.y0 + 8); c.lineTo(nowX, Math.min(yLimit, chartY(motor.temp))); c.stroke();
    const size = at.small;
    c.font = `500 ${size}px ${TEXT}`; c.fillStyle = ink(0.95);
    c.textAlign = 'left'; c.fillText(`Limit ${LIMIT} °C`, C.x, yLimit - 9);
    c.fillText('Last 36 seconds', C.x, C.y0 + 8 + size + 7);
    c.textAlign = 'right'; c.fillText(C.w > 640 ? 'Forecast, next 30 seconds' : 'Forecast', C.x + C.w, C.y0 + 8 + size + 7);
    c.textAlign = 'center'; c.fillText('Now', nowX, C.y0 + 8 + size + 7);
    c.textAlign = 'left';
    c.font = `400 ${at.big}px ${DISPLAY}`;
    const step = at.big * 1.05, over = motor.temp >= LIMIT, cooling = end < motor.temp - 1;
    const y = (over && !cooling ? yLimit : chartY(motor.temp)) + step + 9;
    c.textAlign = cooling ? 'right' : 'left'; c.fillText(`${Math.round(motor.temp)} °C`, nowX + (cooling ? -14 : 14), y);
    if (over && end > LIMIT) { c.textAlign = 'left'; c.fillText('Too hot', nowX + 14, yLimit + step * 2 + 9); }
    else if (over) { const safe = LAG * Math.log((motor.temp - end) / (LIMIT - end)); c.textAlign = 'left'; c.fillText(`Safe in ${Math.ceil(safe)} s`, nowX + (safe / span) * ahead + 16, yLimit - 14); }
    else if (left < span) { c.textAlign = 'right'; c.fillText(`${Math.ceil(left)} s left`, nowX + (left / span) * ahead - 16, yLimit - 14); }
    c.restore();
  }

  // ---------------------------------------------------------------- picture 3: one app, three screens

  const SCREENS = { // [x, y, w, h] inside the screen, for desktop, tablet and phone
    nav: [[0, 0, 0.15, 1], [0, 0, 0.12, 1], [0, 0, 0, 1]],
    tabs: [[0, 1, 1, 0], [0, 1, 1, 0], [0, 0.91, 1, 0.09]],
    head: [[0.15, 0, 0.85, 0.11], [0.12, 0, 0.88, 0.075], [0, 0, 1, 0.09]],
    a: [[0.185, 0.165, 0.235, 0.19], [0.17, 0.115, 0.24, 0.12], [0.07, 0.125, 0.41, 0.105]],
    b: [[0.455, 0.165, 0.235, 0.19], [0.435, 0.115, 0.24, 0.12], [0.52, 0.125, 0.41, 0.105]],
    d: [[0.725, 0.165, 0.24, 0.19], [0.7, 0.115, 0.245, 0.12], [0.07, 0.255, 0.86, 0.08]],
    chart: [[0.185, 0.41, 0.505, 0.52], [0.17, 0.28, 0.775, 0.35], [0.07, 0.365, 0.86, 0.29]],
    list: [[0.725, 0.41, 0.24, 0.52], [0.17, 0.67, 0.775, 0.28], [0.07, 0.685, 0.86, 0.195]],
  };
  const FRAMES = [[1.62, 1.02], [0.86, 1.16], [0.54, 1.12]]; // width and height, in units of `s`
  const HEAT = { nav: 0.34, tabs: 0.34, head: 0.4, a: 0.66, b: 0.6, d: 0.7, chart: 0.46, list: 0.42 };
  const beatsData = Array.from({ length: 13 }, (_, i) => 0.34 + 0.3 * Math.abs(Math.sin(i * 1.35)) + 0.14 * Math.sin(i * 0.7));
  let pulseAt = -9, pulses = 0;

  function drawScreen(c, hot, x, y, s, form, k, flash) {
    if (k < 0.01) return;
    const f = Math.min(1, Math.floor(form)), u = form - f;
    const size = (n) => mix(FRAMES[f][n], FRAMES[f + 1][n], u) * s;
    const w = size(0), h = size(1), x0 = x - w / 2, y0 = y - h / 2;
    // blocks first move up or down to their new row and only then change width, so they never cross each other
    const rect = (name) => SCREENS[name][f].map((v, n) => mix(v, SCREENS[name][f + 1][n], n % 2 ? ramp(0, 0.52, u) : ramp(0.48, 1, u)) * (n % 2 ? h : w));
    const round = (p, a, b, cw, ch, r) => (p.roundRect ? p.roundRect(a, b, cw, ch, r) : p.rect(a, b, cw, ch));
    const bezel = Math.max(4, s * 0.028), stand = 1 - ramp(0, 0.45, form);
    c.save(); c.translate(x0, y0);
    const body = new Path2D(); round(body, -bezel, -bezel, w + 2 * bezel, h + 2 * bezel, bezel + 4 + form * s * 0.02);
    const foot = new Path2D();
    if (stand > 0.02) { foot.moveTo(w * 0.42, h + bezel); foot.lineTo(w * 0.4, h + s * 0.17); foot.lineTo(w * 0.31, h + s * 0.2); foot.lineTo(w * 0.69, h + s * 0.2); foot.lineTo(w * 0.6, h + s * 0.17); foot.lineTo(w * 0.58, h + bezel); }
    const [cx, cy, cw, ch] = rect('chart'), bars = new Path2D(), n = beatsData.length;
    for (let i = 0; i < n; i++) { const bh = beatsData[i] * ch * 0.86, bwid = (cw * 0.9) / n; bars.rect(cx + cw * 0.05 + i * bwid + bwid * 0.16, cy + ch * 0.94 - bh, bwid * 0.68, bh); }
    const [lx, ly, lw, lh] = rect('list'), rows = new Path2D();
    for (let i = 0; i < 5; i++) rows.rect(lx + lw * 0.07, ly + lh * (0.1 + i * 0.18), lw * (0.82 - ((i * 37) % 5) * 0.09), Math.max(1.5, lh * 0.055));

    if (hot) {
      if (stand > 0.02) { c.fillStyle = grey(0.26 * k * stand); c.fill(foot); }
      c.fillStyle = grey((0.36 + flash * 0.16) * k); c.fill(body);
      c.fillStyle = grey(0.17 * k); c.fillRect(0, 0, w, h);
      for (const name of Object.keys(SCREENS)) { const [a, b, rw, rh] = rect(name); c.fillStyle = grey((HEAT[name] + flash * 0.2) * k); c.fillRect(a, b, rw, rh); }
      c.fillStyle = grey((0.8 + flash * 0.2) * k); c.fill(bars);
      c.fillStyle = grey(0.62 * k); c.fill(rows);
    } else {
      c.save(); c.globalCompositeOperation = 'destination-out'; c.globalAlpha = k; c.fill(body); c.restore();
      c.lineWidth = 1.2; c.strokeStyle = `rgba(255,252,244,${0.8 * k})`; c.stroke(body);
      if (stand > 0.02) { c.strokeStyle = `rgba(255,252,244,${0.6 * k * stand})`; c.stroke(foot); }
      c.lineWidth = 1; c.strokeStyle = `rgba(255,252,244,${0.42 * k})`;
      for (const name of Object.keys(SCREENS)) { const [a, b, rw, rh] = rect(name); if (rw > 2 && rh > 2) c.strokeRect(a + 0.5, b + 0.5, rw - 1, rh - 1); }
      c.strokeStyle = `rgba(255,252,244,${0.6 * k})`; c.stroke(bars); c.stroke(rows);
    }
    c.restore();
  }

  function drawScreens(c, hot, k, form, together, t) {
    if (k < 0.01) return;
    const O = at.device, D = at.trio, s = D.s;
    const since = t - pulseAt, travel = 1.1, hit = clamp(1 - (since - travel) / 0.7) * (since > travel ? 1 : 0);
    if (together < 0.02) { drawScreen(c, hot, O.x, O.y, O.s, form, k, 0); return; }
    // the phone it ended on slides aside, and the other two warm up next to it
    const small = wide ? 0.68 : 0.62;
    const spots = [
      [D.x, D.y - s * 0.02, s * small, 0, ramp(0.35, 0.9, together)],
      [D.x + s * (wide ? 0.63 : 0.62), D.y + s * 0.13, s * small * 0.84, 1, ramp(0.45, 1, together)],
      [mix(O.x, D.x - s * (wide ? 0.66 : 0.62), together), mix(O.y, D.y + s * 0.17, together), mix(O.s, s * small * 0.8, together), 2, 1],
    ];
    for (const [x, y, size, f, on] of spots) drawScreen(c, hot, x, y, size, f === 2 ? 2 : f, k * on, hit * together);

    // one change goes out and reaches all three at the same moment
    const from = { x: D.x, y: D.y + s * (wide ? 0.84 : 0.8) }, on = k * ramp(0.6, 1, together);
    const wires = spots.map(([x, y, size, f]) => ({ x, y: y + (FRAMES[f][1] * size) / 2 + size * (f ? 0.05 : 0.22) }));
    c.save();
    for (const to of wires) {
      const p = new Path2D(); p.moveTo(from.x, from.y); p.bezierCurveTo(from.x, mix(from.y, to.y, 0.6), to.x, mix(from.y, to.y, 0.4), to.x, to.y);
      if (!hot) { c.lineWidth = 1; c.strokeStyle = `rgba(255,252,244,${0.5 * on})`; c.stroke(p); }
      if (since < travel) {
        const u = clamp(since / travel), v = 1 - u, bez = (a, b, d, e) => v ** 3 * a + 3 * v * v * u * b + 3 * v * u * u * d + u ** 3 * e;
        const px = bez(from.x, from.x, to.x, to.x), py = bez(from.y, mix(from.y, to.y, 0.6), mix(from.y, to.y, 0.4), to.y);
        c.fillStyle = hot ? grey(on) : `rgba(255,252,244,${on})`; c.beginPath(); c.arc(px, py, hot ? 9 : 3, 0, TAU); c.fill();
      }
    }
    c.fillStyle = hot ? grey(0.8 * on) : `rgba(255,252,244,${on})`; c.beginPath(); c.arc(from.x, from.y, hot ? 13 : 4, 0, TAU); c.fill();
    if (!hot) {
      c.font = `500 ${at.small}px ${TEXT}`; c.textAlign = 'center'; c.textBaseline = 'alphabetic';
      c.fillText('One change, sent once', from.x, from.y + at.small + 13);
    }
    c.restore();
  }

  // ---------------------------------------------------------------- picture 4: three copies of a schema, compared

  // Migration files, migration history and the live schema, row by row. When someone changes the live one by hand,
  // the comparison stops at that row and the gate to production shuts. `d` is how far that has happened, 0 to 1.
  const WIDTHS = [1, 0.82, 0.92, 0.68, 0.88, 0.76, 0.96], GATE = 0.62;
  const parcels = [0.05, 0.19, 0.33, 0.47, 0.7, 0.84, 0.97];

  function runParcels(dt, shut) {
    let limit = GATE - 0.03;
    parcels.sort((a, b) => b - a);
    for (let i = 0; i < parcels.length; i++) {
      const x = parcels[i];
      let to = x + dt * 0.13;
      if (shut && x < GATE) { to = Math.max(x, Math.min(to, limit)); limit -= 0.05; }
      parcels[i] = to > 1 ? Math.min(0, Math.min(...parcels) - 0.06) : to;
    }
  }

  function drawDrift(c, hot, k, d, t) {
    if (k < 0.01) return;
    const A = at.drift, n = A.h < 190 ? 5 : WIDTHS.length, DRIFTED = n - 3, piped = A.h > 150; // little room: fewer rows, no pipeline
    const head = at.small + (piped ? 14 : 6), foot = piped ? clamp(A.h * 0.2, 50, 110) : 0;
    const space = A.w * 0.09, cw = (A.w - 2 * space) / 3, rh = (A.h - head - foot) / n, bh = rh * 0.6;
    const scan = calm.matches ? -1 : Math.min(((t % 3.6) / 3.6) * 1.2, mix(1.2, (DRIFTED + 0.5) / n, d));
    const ink = (a) => `rgba(255,252,246,${a * k})`;
    const rowY = (r) => A.y + head + (r + 0.5) * rh;
    const block = (col, r) => {
      const moved = col === 2 && r === DRIFTED ? d : 0;
      return { x: A.x + col * (cw + space) + cw * 0.3 * moved, w: cw * mix(WIDTHS[r], 0.66, moved) };
    };
    c.save();
    for (let r = 0; r < n; r++) {
      const y = rowY(r), near = scan < 0 ? 0 : clamp(1 - Math.abs((r + 0.5) / n - scan) * 6), skipped = r > DRIFTED ? d : 0;
      for (let col = 0; col < 3; col++) {
        const { x, w } = block(col, r), wrong = r === DRIFTED ? d : 0;
        if (hot) {
          const calmHeat = mix(0.3 + near * 0.2, 0.12, skipped);
          c.fillStyle = grey((col === 2 ? mix(calmHeat, 0.94 + Math.sin(t * 5) * 0.06, wrong) : calmHeat + wrong * 0.1) * k);
          c.fillRect(x, y - bh / 2, w, bh);
        } else {
          c.lineWidth = 1 + wrong * (col === 2 ? 1 : 0); c.strokeStyle = ink(mix(0.55 + near * 0.35, 0.22, skipped)); c.strokeRect(x, y - bh / 2, w, bh);
          if (col < 2) {
            const to = block(col + 1, r).x, from = x + w + 5, split = col === 1 ? wrong : 0;
            c.lineWidth = 1; c.strokeStyle = ink(mix(0.3 + near * 0.6, 0.1, skipped)); c.beginPath();
            c.moveTo(from, y); c.lineTo(mix(to - 5, from + (to - from) * 0.28, split), y);
            if (split > 0.05) { c.moveTo(mix(to - 5, from + (to - from) * 0.66, split), y); c.lineTo(to - 5, y); }
            c.stroke();
            if (split > 0.5) { const m = mix(from, to - 5, 0.47), q = 5; c.lineWidth = 2; c.strokeStyle = ink(split); c.beginPath(); c.moveTo(m - q, y - q); c.lineTo(m + q, y + q); c.moveTo(m + q, y - q); c.lineTo(m - q, y + q); c.stroke(); }
          }
        }
      }
    }
    const label = (text, x, y, side = 'left') => { c.font = `500 ${at.small}px ${TEXT}`; c.textBaseline = 'alphabetic'; c.textAlign = side; c.fillStyle = ink(0.95); c.fillText(text, x, y); };
    if (!hot) (cw > 100 ? ['Migration files', 'History', 'Live schema'] : ['Files', 'History', 'Live']).forEach((name, i) => label(name, A.x + i * (cw + space), A.y + at.small));
    if (!piped) { c.restore(); return; }
    const py = A.y + A.h - at.small - 16, gx = A.x + A.w * GATE, half = Math.min(foot * 0.3, 26), open = (1 - d) * half * 0.62;
    if (hot) {
      c.fillStyle = grey(mix(0.4, 1, d) * k); c.fillRect(gx - 4, py - half, 8, half - open); c.fillRect(gx - 4, py + open, 8, half - open);
      c.fillStyle = grey(0.62 * k);
      for (const p of parcels) if (p >= 0) { c.beginPath(); c.arc(A.x + p * A.w, py, 7, 0, TAU); c.fill(); }
    } else {
      if (scan >= 0 && scan <= 1) { const y = A.y + head + scan * rh * n; c.lineWidth = 1; c.strokeStyle = ink(0.7); c.beginPath(); c.moveTo(A.x - 8, y); c.lineTo(A.x + A.w + 8, y); c.stroke(); }
      c.lineWidth = 1; c.strokeStyle = ink(0.4); c.beginPath(); c.moveTo(A.x, py); c.lineTo(A.x + A.w, py); c.stroke();
      c.lineWidth = 2.5; c.strokeStyle = ink(0.95); c.beginPath(); c.moveTo(gx, py - half); c.lineTo(gx, py - open); c.moveTo(gx, py + open); c.lineTo(gx, py + half); c.stroke();
      c.fillStyle = ink(0.95);
      for (const p of parcels) if (p >= 0) { c.beginPath(); c.arc(A.x + p * A.w, py, 3, 0, TAU); c.fill(); }
      label('Pipeline', A.x, py + at.small + 12); label('Production', A.x + A.w, py + at.small + 12, 'right');
    }
    c.restore();
  }

  // ---------------------------------------------------------------- picture 5: a request goes out sealed, its answer comes back

  // The camera can't see into the parcel while it is encrypted: its shell is warm, its inside stays cold.
  const TRIP = 6;
  const ticket = (t) => (0x1000 + ((Math.floor(t / TRIP) * 7919 + 30011) % 0xefff)).toString(16).toUpperCase();

  function drawPost(c, hot, k, t) {
    if (k < 0.01) return;
    const A = at.post, u = (t % TRIP) / TRIP, pw = A.w * 0.27, ph = Math.min(A.h - at.small * 2 - 24, pw * 1.9);
    const top = A.y + (A.h - ph - at.small - 12) / 2, mid = top + ph / 2, lane = ph * 0.24;
    const ink = (a) => `rgba(252,255,246,${a * k})`;
    const left = A.x, right = A.x + A.w - pw, size = Math.min(pw * 0.36, ph * 0.2);
    const out = ramp(0.1, 0.44, u), back = ramp(0.56, 0.88, u); // the two journeys
    const sent = 1 - ramp(0.02, 0.14, u) + ramp(0.9, 1, u), opened = ramp(0.44, 0.5, u) * (1 - ramp(0.62, 0.9, u)), done = ramp(0.88, 0.93, u) * (1 - ramp(0.97, 1, u));
    const x0 = left + pw * 0.5, x1 = right + pw * 0.5;
    c.save(); c.textBaseline = 'alphabetic';

    for (const [x, glow0] of [[left, Math.max(done, clamp(sent) * 0.5)], [right, opened]]) {
      const rows = new Path2D();
      for (let i = 0; i < 6; i++) rows.rect(x + pw * 0.12, top + ph * (0.2 + i * 0.13), pw * (0.74 - ((i * 29) % 4) * 0.1), Math.max(2, ph * 0.035));
      if (hot) {
        c.fillStyle = grey((0.24 + glow0 * 0.14) * k); c.fillRect(x, top, pw, ph);
        c.fillStyle = grey((0.36 + glow0 * 0.1) * k); c.fillRect(x, top, pw, ph * 0.11);
        c.fillStyle = grey((0.42 + glow0 * 0.5) * k); c.fill(rows);
      } else {
        c.lineWidth = 1.2; c.strokeStyle = ink(0.8); c.strokeRect(x, top, pw, ph);
        c.lineWidth = 1; c.strokeStyle = ink(0.45); c.strokeRect(x, top, pw, ph * 0.11); c.stroke(rows);
      }
    }

    const gap0 = left + pw, gap1 = right, slots = 5, cell = (gap1 - gap0) / (slots + 1.4);
    for (const y of [mid - lane, mid + lane]) {
      if (hot) { c.fillStyle = grey(0.15 * k); c.fillRect(gap0, y - size * 0.62, gap1 - gap0, size * 1.24); continue; }
      c.lineWidth = 1; c.strokeStyle = ink(0.34); c.beginPath();
      for (const e of [-0.62, 0.62]) { c.moveTo(gap0, y + size * e); c.lineTo(gap1, y + size * e); }
      for (let i = 0; i <= slots; i++) { const x = gap0 + cell * (0.7 + i); c.moveTo(x, y - size * 0.62); c.lineTo(x, y - size * 0.46); c.moveTo(x, y + size * 0.46); c.lineTo(x, y + size * 0.62); }
      c.stroke();
    }

    const parcel = (x, y, on) => {
      if (on < 0.01) return;
      const shut = ramp(gap0 - size * 0.7, gap0 + size * 0.1, x) * (1 - ramp(gap1 - size * 0.1, gap1 + size * 0.7, x)), h = size * 0.78;
      if (hot) {
        c.fillStyle = grey(mix(0.95, 0.74, shut) * k * on); c.fillRect(x - size / 2, y - h / 2, size, h);
        const e = size * 0.15; c.fillStyle = grey(mix(0.95, 0.02, shut) * k * on); c.fillRect(x - size / 2 + e, y - h / 2 + e, size - 2 * e, h - 2 * e);
        return;
      }
      c.lineWidth = 1.6; c.strokeStyle = ink(on); c.strokeRect(x - size / 2, y - h / 2, size, h);
      const q = size * 0.13; // a small padlock
      c.globalAlpha = shut; c.fillStyle = ink(on); c.fillRect(x - q, y - q * 0.3, q * 2, q * 1.5);
      c.beginPath(); c.arc(x, y - q * 0.3, q * 0.66, Math.PI, TAU); c.stroke(); c.globalAlpha = 1;
    };
    parcel(mix(x0, x1, out), mid - lane, ramp(0.02, 0.08, u) * (1 - ramp(0.46, 0.52, u)));
    parcel(mix(x1, x0, back), mid + lane, ramp(0.5, 0.56, u) * (1 - ramp(0.9, 0.95, u)));

    if (!hot) {
      const id = ticket(t), cx = (gap0 + gap1) / 2, narrow = gap1 - gap0 < 210;
      c.font = `500 ${at.small}px ${TEXT}`; c.textAlign = 'center'; c.fillStyle = ink(0.95);
      c.fillText(wide && A.w > 480 ? 'Admin Portal' : 'Admin', left + pw / 2, top + ph + at.small + 10);
      c.fillText(wide && A.w > 480 ? 'Customer Portal' : 'Customer', right + pw / 2, top + ph + at.small + 10);
      c.fillText('RabbitMQ', cx, mid + at.small * 0.35);
      c.fillStyle = ink(0.95 * ramp(0.06, 0.14, u) * (1 - ramp(0.95, 1, u))); c.fillText(narrow ? `Sent ${id}` : `Request ${id}`, cx, mid - lane - size * 0.62 - 9);
      c.fillStyle = ink(0.95 * ramp(0.54, 0.62, u) * (1 - ramp(0.95, 1, u))); c.fillText(narrow ? `Done ${id}` : `Acknowledged ${id}`, cx, mid + lane + size * 0.62 + at.small + 7);
    }
    c.restore();
  }

  // ---------------------------------------------------------------- picture 6: code coverage, one square per percent

  const turn = Array.from({ length: 100 }, (_, i) => i); // the order in which the squares warm up
  for (let i = 99, seed = 21; i > 0; i--) { seed = (seed * 1103515245 + 12345) % 2147483648; const j = seed % (i + 1); [turn[i], turn[j]] = [turn[j], turn[i]]; }

  function drawCover(c, hot, k, percent) {
    if (k < 0.01) return;
    const A = at.cover, type = clamp(A.h * 0.17, 40, 120), s = Math.min(A.w, A.h - type - 6), cell = s / 10, side = cell * 0.84;
    const x0 = A.x + (A.w - s) / 2, y0 = A.y + (A.h - s - type - 6) / 2 + type + 6;
    c.save(); c.lineWidth = 1;
    for (let i = 0; i < 100; i++) {
      const x = x0 + (i % 10) * cell + (cell - side) / 2, y = y0 + Math.floor(i / 10) * cell + (cell - side) / 2;
      const on = clamp(percent - turn[i]), fresh = percent < 91.9 ? clamp(1 - (percent - turn[i]) / 16) : 0;
      if (hot) { c.fillStyle = grey(mix(0.07, 0.5 + ((i * 37) % 11) * 0.016 + fresh * 0.45, on) * k); c.fillRect(x, y, side, side); }
      else { c.strokeStyle = `rgba(255,250,238,${mix(0.3, 0.62, on) * k})`; c.strokeRect(x, y, side, side); }
    }
    if (!hot) {
      c.fillStyle = `rgba(255,250,238,${k})`; c.textAlign = 'left'; c.textBaseline = 'alphabetic';
      c.font = `400 ${type}px ${DISPLAY}`;
      const text = `${Math.round(percent)}%`; c.fillText(text, x0, y0 - type * 0.18);
      const after = c.measureText('92%').width + 14;
      c.font = `500 ${at.small}px ${TEXT}`; c.fillText('code coverage', x0 + after, y0 - type * 0.18);
    }
    c.restore();
  }

  // ---------------------------------------------------------------- pictures 7 and 8: a hand, scanned, then waving

  // Drawn around the middle of the palm, in units of about half a palm width.
  const digit = (p, x0, y0, x1, y1, w0, w1, bow = 0) => {
    const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy), nx = -dy / len, ny = dx / len, L = [], Rr = [];
    for (let i = 0; i <= 14; i++) {
      const t = i / 14, b = Math.sin(t * Math.PI) * bow;
      const w = mix(w0, w1, t) * (1 + 0.05 * Math.sin(t * Math.PI * 3.1 + 0.4));
      const x = x0 + dx * t + nx * b, y = y0 + dy * t + ny * b;
      L.push([x - nx * w, y - ny * w]); Rr.push([x + nx * w, y + ny * w]);
    }
    p.moveTo(...L[0]); L.forEach((q) => p.lineTo(...q));
    const end = Math.atan2(ny, nx);
    p.arc(x1, y1, w1 * (1 + 0.05 * Math.sin(Math.PI * 3.1 + 0.4)), end + Math.PI, end + TAU);
    Rr.reverse().forEach((q) => p.lineTo(...q)); p.closePath();
  };
  const hand = shape((p) => {
    p.moveTo(-0.86, -0.5); p.bezierCurveTo(-0.6, -0.86, 0.6, -0.86, 0.84, -0.42); p.bezierCurveTo(0.92, 0.1, 0.8, 0.62, 0.56, 1.02);
    p.lineTo(0.5, 1.95); p.lineTo(-0.5, 1.95); p.lineTo(-0.52, 1.1); p.bezierCurveTo(-0.96, 0.7, -0.94, 0.1, -0.86, -0.5); p.closePath();
    digit(p, -0.6, -0.5, -0.82, -2.02, 0.235, 0.178, 0.03);
    digit(p, -0.16, -0.6, -0.2, -2.34, 0.24, 0.182);
    digit(p, 0.27, -0.56, 0.4, -2.16, 0.23, 0.172, -0.02);
    digit(p, 0.65, -0.36, 0.98, -1.6, 0.195, 0.145, -0.05);
    digit(p, -0.5, 0.5, -1.62, -0.62, 0.33, 0.19, 0.2);
  });
  const veins = shape((p) => {
    const v = (...n) => { p.moveTo(n[0], n[1]); for (let i = 2; i < n.length; i += 6) p.bezierCurveTo(...n.slice(i, i + 6)); };
    v(-0.14, 1.9, -0.2, 1.4, -0.3, 1.0, -0.4, 0.62, -0.5, 0.2, -0.62, -0.1, -0.6, -0.5, -0.6, -0.9, -0.74, -1.2, -0.78, -1.62);
    v(0.14, 1.9, 0.2, 1.4, 0.12, 1.1, 0.16, 0.66, 0.2, 0.24, 0.02, -0.08, -0.12, -0.44, -0.2, -0.8, -0.14, -1.3, -0.18, -1.92);
    v(0.16, 0.66, 0.36, 0.4, 0.4, 0.0, 0.34, -0.4, 0.3, -0.8, 0.4, -1.2, 0.38, -1.74);
    v(0.3, 1.5, 0.46, 1.0, 0.56, 0.6, 0.6, 0.2, 0.62, -0.1, 0.62, -0.3, 0.7, -0.52, 0.78, -0.8, 0.86, -1.0, 0.92, -1.28);
    v(-0.4, 0.62, -0.7, 0.5, -0.86, 0.26, -1.06, 0.0, -1.2, -0.2, -1.36, -0.34, -1.48, -0.46);
    v(-0.58, -0.28, -0.34, -0.16, -0.1, -0.2, 0.06, -0.06, 0.24, 0.1, 0.42, 0.02, 0.6, 0.1);
    v(-0.36, 0.76, -0.16, 0.62, -0.06, 0.4, 0.17, 0.44);
    v(-0.5, 0.18, -0.3, 0.24, -0.22, 0.06, -0.08, -0.1);
    v(0.4, 0.1, 0.5, 0.3, 0.44, 0.5, 0.52, 0.72);
    v(-0.12, -0.44, 0.02, -0.52, 0.2, -0.5, 0.34, -0.4);
    v(-0.72, 0.42, -0.74, 0.24, -0.8, 0.1, -0.78, -0.1);
  });
  // The outline of overlapping shapes: stroke everything, then cut out the inside.
  const outline = document.createElement('canvas');
  let outlined = 0;
  function handOutline(s) {
    const px = Math.round(s * dpr);
    if (outlined !== px) {
      outlined = px;
      outline.width = px * 3.2; outline.height = px * 4.8;
      const o = outline.getContext('2d');
      o.translate(px * 1.9, px * 2.7); o.scale(px, px);
      o.lineWidth = (2.6 * dpr) / px; o.lineJoin = 'round'; o.strokeStyle = '#fff'; o.stroke(hand);
      o.globalCompositeOperation = 'destination-out'; o.fill(hand);
    }
    return outline;
  }

  function drawHand(c, hot, P, k, { tilt = 0, scan = -1, warm = 0.6, veined = 0.09, lines = 0, probe = null }) {
    if (k < 0.01) return;
    c.save(); c.translate(P.x, P.y + P.s * 1.6); c.rotate(tilt); c.translate(0, -P.s * 1.6); c.scale(P.s, P.s);
    if (hot) {
      const skin = c.createRadialGradient(0, 0.2, 0.2, 0, -0.2, 2.5);
      skin.addColorStop(0, grey(warm * k)); skin.addColorStop(1, grey(warm * 0.62 * k));
      c.fillStyle = skin; c.fill(hand);
      c.lineCap = 'round';
      if (veined > 0) { c.lineWidth = 0.07; c.strokeStyle = grey((warm + veined) * k); c.stroke(veins); }
      if (scan >= 0) {
        const y = mix(-2.5, 1.9, scan);
        c.save(); c.clip(hand);
        c.fillStyle = grey(0.66 * k); c.fillRect(-2, y - 0.025, 4, 0.05);
        c.beginPath(); c.rect(-2, y - 0.5, 4, 0.54); c.clip();
        c.lineWidth = 0.05; c.strokeStyle = grey(0.82 * k); c.stroke(veins);
        c.restore();
      }
      if (probe) {
        c.save(); c.beginPath(); c.arc(probe.x, probe.y, 0.52, 0, TAU); c.clip();
        c.lineWidth = 0.055; c.strokeStyle = grey(0.88 * k); c.stroke(veins); c.restore();
      }
    } else {
      const s = P.s;
      c.save(); c.globalAlpha = 0.75 * k; c.drawImage(handOutline(s), -1.9, -2.7, 3.2, 4.8); c.restore();
      c.lineWidth = 1.3 / s; c.lineCap = 'round';
      if (lines) { c.strokeStyle = `rgba(255,244,255,${lines * k})`; c.stroke(veins); }
      if (scan >= 0) {
        const y = mix(-2.5, 1.9, scan), g = c.createLinearGradient(0, y - 2.4, 0, y + 0.02);
        g.addColorStop(0, 'rgba(255,244,255,0)'); g.addColorStop(1, `rgba(255,244,255,${0.95 * k})`);
        c.save(); c.beginPath(); c.rect(-2.2, -3, 4.4, y + 3); c.clip(); c.strokeStyle = g; c.stroke(veins); c.restore();
        c.strokeStyle = `rgba(255,244,255,${0.9 * k})`; c.beginPath(); c.moveTo(-1.85, y); c.lineTo(1.25, y); c.stroke();
      }
      if (probe) {
        const g = c.createRadialGradient(probe.x, probe.y, 0.1, probe.x, probe.y, 0.6);
        g.addColorStop(0, `rgba(255,244,255,${k})`); g.addColorStop(1, 'rgba(255,244,255,0)');
        c.strokeStyle = g; c.stroke(veins);
      }
    }
    if (!wide) {
      const g = c.createLinearGradient(0, 0.95, 0, 1.85);
      g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,1)');
      if (!hot) c.globalCompositeOperation = 'destination-out';
      c.fillStyle = g; c.fillRect(-0.8, 0.95, 1.6, 1.1);
    }
    c.restore();
  }

  // ---------------------------------------------------------------- picture 9: reviews, sorted by how warm they sound

  // Each card is a made-up review: bars for words. One at a time is read, and it drops to the cold or to the warm pile.
  const READ = 2.4, happy = (n) => ((n * 7919 + 13) >> 2) % 5 > 1;
  function drawReviews(c, hot, k, t) {
    if (k < 0.01) return;
    const A = at.reviews, n = Math.floor(t / READ) + 40, u = (t / READ) % 1, drop = ramp(0.62, 0.96, u);
    const label = at.small + 12, gap = Math.max(8, A.w * 0.03), cw = (A.w - gap * 3) / 2, show = A.h < 260 ? 2 : 3;
    const ch = Math.min(cw * 0.4, (A.h - label) / (show + 1) - gap), y0 = A.y + (A.h - (ch + gap) * (show + 1) - label) / 2;
    const pile = y0 + ch + gap + label, ink = (a) => `rgba(250,252,255,${a * k})`;
    c.save(); c.lineWidth = 1;
    const card = (m, x, y, read, on) => {
      if (on < 0.01) return;
      const warm = happy(m), lines = 3, pad = ch * 0.17, lh = (ch - pad * 2) / lines, bar = lh * 0.46;
      if (hot) { c.fillStyle = grey(mix(0.24, warm ? 0.5 : 0.1, read) * k * on); c.fillRect(x, y, cw, ch); }
      else { c.strokeStyle = ink(mix(0.75, warm ? 0.75 : 0.45, read) * on); c.strokeRect(x, y, cw, ch); }
      for (let l = 0, w = 0; l < lines; l++) {
        let wx = x + pad; const end = x + cw - pad - (l === lines - 1 ? cw * 0.3 : 0);
        for (; wx < end - cw * 0.05; w++) {
          const wide = Math.min(end - wx, cw * (0.07 + ((m * 31 + w * 17) % 7) * 0.022)), mood = (m * 5 + w * 3) % 7 === 0;
          const seen = clamp(read * 14 - w), wy = y + pad + l * lh + (lh - bar) / 2;
          if (hot) { c.fillStyle = grey(mix(0.42, mood ? (warm ? 1 : 0.02) : warm ? 0.66 : 0.26, seen) * k * on); c.fillRect(wx, wy, wide, bar); }
          else { c.strokeStyle = ink(mix(0.45, mood ? 1 : 0.35, seen) * on); c.strokeRect(wx, wy, wide, bar); }
          wx += wide + cw * 0.035;
        }
      }
    };
    const side = (m) => A.x + (happy(m) ? cw + gap * 2 : gap * 0), mid = A.x + (A.w - cw) / 2;
    for (let m = n - 1, rank = [0, 0]; m > n - 24; m--) {
      const col = +happy(m), push = col === +happy(n) ? drop : 0, r = rank[col]++;
      if (r < show) card(m, side(m), pile + (r + push) * (ch + gap), 1, 1 - clamp(r + push - (show - 1)));
    }
    card(n, mix(mid, side(n), ramp(0.6, 0.82, u)), mix(y0, pile, drop), ramp(0.08, 0.56, u), ramp(0, 0.1, u));
    if (!hot) {
      c.font = `500 ${at.small}px ${TEXT}`; c.textAlign = 'left'; c.textBaseline = 'alphabetic'; c.fillStyle = ink(0.95);
      c.fillText('Cold', A.x, pile - 9); c.textAlign = 'right'; c.fillText('Warm', A.x + A.w - gap, pile - 9);
    }
    c.restore();
  }

  // ---------------------------------------------------------------- picture 10: the timeline, a heating wire

  // It runs from stop to stop, crossing the page between them. `way` says how far the heat has come: 0 is the start of
  // the wire, 1 the first stop, 2 the second. It follows the scroll a little late, so the heat flows along the wire.
  const ICONS = Object.fromEntries(Object.entries({ // what stands at each stop, in units of half its height
    book: [(p) => { for (const d of [-1, 1]) { p.moveTo(0, -0.5); p.bezierCurveTo(d * 0.3, -0.78, d * 0.75, -0.76, d * 1.1, -0.62); p.lineTo(d * 1.1, 0.58); p.bezierCurveTo(d * 0.75, 0.44, d * 0.3, 0.42, 0, 0.7); p.closePath(); } },
      (p) => { for (const d of [-1, 1]) for (let i = 0; i < 4; i++) { p.moveTo(d * 0.2, -0.36 + i * 0.24); p.quadraticCurveTo(d * 0.5, -0.5 + i * 0.24, d * (i === 3 ? 0.62 : 0.9), -0.46 + i * 0.24); } }],
    drop: [(p) => { p.moveTo(0, -1); p.bezierCurveTo(0.24, -0.5, 0.68, -0.08, 0.68, 0.34); p.arc(0, 0.34, 0.68, 0, Math.PI); p.bezierCurveTo(-0.68, -0.08, -0.24, -0.5, 0, -1); p.closePath(); },
      (p) => { p.moveTo(0, -0.38); p.bezierCurveTo(0.12, -0.12, 0.34, 0.08, 0.34, 0.36); p.arc(0, 0.36, 0.34, 0, Math.PI); p.bezierCurveTo(-0.34, 0.08, -0.12, -0.12, 0, -0.38); }],
    truck: [(p) => { p.rect(-1.15, -0.62, 1.35, 1); p.moveTo(0.28, -0.28); p.lineTo(0.76, -0.28); p.lineTo(1.12, 0.06); p.lineTo(1.12, 0.38); p.lineTo(0.28, 0.38); p.closePath(); },
      (p) => { circle(p, 0.21, -0.68, 0.5); circle(p, 0.21, 0.7, 0.5); p.moveTo(-0.95, -0.12); p.lineTo(-0.02, -0.12); }],
    paper: [(p) => { p.moveTo(-0.7, -0.95); p.lineTo(0.38, -0.95); p.lineTo(0.7, -0.62); p.lineTo(0.7, 0.95); p.lineTo(-0.7, 0.95); p.closePath(); },
      (p) => { for (let i = 0; i < 6; i++) { p.moveTo(-0.46, -0.6 + i * 0.25); p.lineTo([0.2, 0.46, 0.46, 0.3, 0.46, 0.1][i], -0.6 + i * 0.25); } }],
    links: [(p) => { circle(p, 0.3); for (let i = 0; i < 5; i++) { const a = -Math.PI / 2 + (i / 5) * TAU; circle(p, [0.2, 0.14, 0.17, 0.12, 0.19][i], 0.82 * Math.cos(a), 0.82 * Math.sin(a)); } },
      (p) => { for (let i = 0; i < 5; i++) { const a = -Math.PI / 2 + (i / 5) * TAU; p.moveTo(0.3 * Math.cos(a), 0.3 * Math.sin(a)); p.lineTo(0.64 * Math.cos(a), 0.64 * Math.sin(a)); } }],
    leaf: [(p) => { p.moveTo(-0.72, 0.72); p.bezierCurveTo(-1.1, -0.4, -0.1, -0.95, 0.95, -0.9); p.bezierCurveTo(1.02, 0.2, 0.4, 1.06, -0.72, 0.72); p.closePath(); },
      (p) => { p.moveTo(-1, 1); p.quadraticCurveTo(-0.3, 0.1, 0.62, -0.58); for (const [x, y, a, b] of [[-0.42, 0.34, -0.5, -0.12], [-0.06, 0.02, -0.06, -0.44], [-0.24, 0.17, 0.2, 0.46], [0.16, -0.18, 0.56, 0.02]]) { p.moveTo(x, y); p.lineTo(a, b); } }],
    cap: [(p) => { p.moveTo(0, -0.66); p.lineTo(1.15, -0.2); p.lineTo(0, 0.26); p.lineTo(-1.15, -0.2); p.closePath(); p.moveTo(-0.62, 0.1); p.lineTo(0, 0.35); p.lineTo(0.62, 0.1); p.lineTo(0.62, 0.52); p.quadraticCurveTo(0, 0.88, -0.62, 0.52); p.closePath(); },
      (p) => { p.moveTo(0, -0.2); p.lineTo(0.94, -0.06); p.lineTo(0.94, 0.5); circle(p, 0.07, 0.94, 0.57); }],
  }).map(([name, [solid, marks]]) => [name, { solid: shape(solid), marks: shape(marks) }]));

  function drawIcon(c, hot, name, x, y, size, warm, t) {
    if (name === 'chip') { drawChip(c, hot, { x, y, R: size * 1.1 }, mix(0.3, 1, warm), t); return; }
    c.save(); c.translate(x, y); c.scale(size, size); c.lineCap = c.lineJoin = 'round';
    if (name === 'now') { // still sending
      for (let i = 0; i < 3; i++) {
        const u = calm.matches ? (i + 1) / 3.4 : (t * 0.32 + i / 3) % 1, a = (1 - u) * mix(0.25, 1, warm);
        c.beginPath(); c.arc(0, 0, 0.16 + u * 0.84, 0, TAU); c.lineWidth = hot ? 0.09 : 1.2 / size;
        c.strokeStyle = hot ? grey(a * 0.9) : `rgba(255,250,238,${a})`; c.stroke();
      }
      c.beginPath(); c.arc(0, 0, 0.16, 0, TAU); if (hot) { c.fillStyle = grey(mix(0.3, 1, warm)); c.fill(); }
    } else {
      const { solid, marks } = ICONS[name];
      if (hot) { c.fillStyle = grey(mix(0.13, 0.48, warm)); c.fill(solid); c.lineWidth = 0.1; c.strokeStyle = grey(mix(0.2, 0.98, warm)); c.stroke(marks); }
      else { c.lineWidth = 1.2 / size; c.strokeStyle = `rgba(255,250,238,${mix(0.35, 0.8, warm)})`; c.stroke(solid); c.stroke(marks); }
    }
    c.restore();
  }

  const wire = { stops: [...$('stops').children].map((li) => ({ li, time: li.querySelector('time'), icon: li.dataset.icon, warm: 0 })), legs: [], way: 0, on: false };

  // Measured again for every frame, because this is the one picture that scrolls with the page.
  function layWire() {
    const T = beats.timeline;
    wire.on = T.top < vh && T.bottom > 0;
    if (!wire.on) { wire.goal = wire.way = T.bottom > 0 ? 0 : wire.stops.length + 1; return; } // not reached yet, or jumped past
    const list = $('stops').getBoundingClientRect(), pts = [], inset = wide ? 10 : 7;
    wire.stops.forEach((s, i) => {
      const r = s.li.getBoundingClientRect(), d = s.time.getBoundingClientRect(), free = parseFloat(s.pad ??= getComputedStyle(s.li).paddingBottom);
      s.x = i % 2 ? r.right - inset : r.left + inset; s.y = d.top + d.height * 0.46; s.cross = r.bottom - free * 0.46; s.top = r.top;
      if (wide) { s.size = Math.min(vw * 0.085, (r.height - free) * 0.4); s.ix = i % 2 ? (list.left + r.left) / 2 : (r.right + list.right) / 2; s.iy = r.top + (r.height - free) / 2; }
      else { s.size = Math.min(d.height * 0.46, vw * 0.075); s.ix = r.right - 34 - s.size * 1.15; s.iy = s.y; }
    });
    const S = wire.stops, last = S[S.length - 1], legs = [];
    const bend = (x0, y0, x1, y1, over) => { // down, across at `over`, and down again
      const side = Math.sign(x1 - x0) || 1, r = Math.max(4, Math.min(wide ? 54 : 26, Math.abs(x1 - x0) / 2, (over - y0) * 0.9, (y1 - over) * 0.9)), out = [[x0, y0]];
      for (let a = 0; a <= 8; a++) { const q = (a / 8) * Math.PI / 2; out.push([x0 + side * r * (1 - Math.cos(q)), over - r + r * Math.sin(q)]); }
      for (let a = 0; a <= 8; a++) { const q = (a / 8) * Math.PI / 2; out.push([x1 - side * r * (1 - Math.sin(q)), over + r - r * Math.cos(q)]); }
      out.push([x1, y1]); return out;
    };
    const start = list.top - Math.min(46, vh * 0.05), r = wide ? 54 : 26; // it comes in from the right edge of the screen
    legs.push([[vw + 20, start], ...Array.from({ length: 9 }, (_, a) => { const q = (a / 8) * Math.PI / 2; return [S[0].x + r * (1 - Math.sin(q)), start + r - r * Math.cos(q)]; }), [S[0].x, S[0].y]]);
    for (let i = 1; i < S.length; i++) legs.push(bend(S[i - 1].x, S[i - 1].y, S[i].x, S[i].y, S[i - 1].cross));
    legs.push([[last.x, last.y], [last.x, list.bottom]]); // and ends open
    wire.legs = legs.map((p) => { const len = [0]; for (let i = 1; i < p.length; i++) len.push(len[i - 1] + Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1])); return { p, len, all: len[len.length - 1] }; });
    const front = vh * (wide ? 0.66 : 0.72);
    wire.goal = wire.legs.reduce((sum, { p }) => { const a = p[0][1], b = p[p.length - 1][1]; return sum + clamp((front - a) / Math.max(1, b - a)); }, 0);
  }

  const along = ({ p, len }, d) => { // the point `d` pixels into a leg
    let i = 1; while (i < len.length - 1 && len[i] < d) i++;
    const u = clamp((d - len[i - 1]) / (len[i] - len[i - 1] || 1)); return [mix(p[i - 1][0], p[i][0], u), mix(p[i - 1][1], p[i][1], u)];
  };

  function warmWire(dt) {
    wire.way = calm.matches ? wire.goal : wire.way + (wire.goal - wire.way) * (1 - Math.exp(-dt * 5.5));
    wire.stops.forEach((s, i) => {
      const lit = wire.way > i + 0.985;
      if (lit !== s.lit) { s.lit = lit; s.li.classList.toggle('lit', lit); }
      s.warm = calm.matches ? +lit : s.warm + (lit - s.warm) * (1 - Math.exp(-dt * 4));
    });
  }

  function drawWire(c, hot, t) {
    if (!wire.on) return;
    const cold = new Path2D(), lit = new Path2D(), width = wide ? 10 : 8;
    wire.legs.forEach((leg, i) => {
      leg.p.forEach(([x, y], n) => (n || i ? cold.lineTo(x, y) : cold.moveTo(x, y)));
      const part = clamp(wire.way - i); if (part <= 0) return;
      const to = leg.all * part;
      if (!i) lit.moveTo(...leg.p[0]);
      leg.p.forEach(([x, y], n) => { if (leg.len[n] <= to) lit.lineTo(x, y); });
      lit.lineTo(...along(leg, to));
    });
    const leg = Math.min(wire.legs.length - 1, Math.floor(wire.way)), tip = along(wire.legs[leg], wire.legs[leg].all * (wire.way - leg));
    const seen = (y) => y > -80 && y < vh + 80;
    c.save(); c.lineJoin = 'round'; c.lineCap = 'butt';
    if (hot) {
      c.lineWidth = width; c.strokeStyle = grey(0.16); c.stroke(cold);
      c.strokeStyle = grey(0.56); c.stroke(lit);
      // the charge that keeps running through the warm part
      c.fillStyle = grey(0.92);
      const every = wide ? 330 : 210, ran = calm.matches ? 0 : (t * 190) % every;
      let before = 0;
      wire.legs.forEach((l, i) => {
        const to = l.all * clamp(wire.way - i);
        for (let d = every - wrap(before - ran, every); d < to; d += every) { const [x, y] = along(l, d); if (seen(y)) { c.beginPath(); c.arc(x, y, width * 0.72, 0, TAU); c.fill(); } }
        before += l.all;
      });
      c.fillStyle = '#fff'; c.beginPath(); c.arc(...tip, width * 1.25, 0, TAU); c.fill();
      for (const s of wire.stops) if (seen(s.y)) { c.fillStyle = grey(mix(0.3, 0.97, s.warm)); c.beginPath(); c.arc(s.x, s.y, width * 1.35, 0, TAU); c.fill(); }
    } else {
      c.lineWidth = width + 1.2; c.strokeStyle = 'rgba(255,250,238,.5)'; c.stroke(cold);
      c.globalCompositeOperation = 'destination-out'; c.lineWidth = width - 1.2; c.strokeStyle = '#000'; c.stroke(cold);
      c.fillStyle = '#000'; for (const s of wire.stops) { c.beginPath(); c.arc(s.x, s.y, width * 1.35, 0, TAU); c.fill(); }
      c.globalCompositeOperation = 'source-over'; c.lineWidth = 1.4;
      for (const s of wire.stops) { c.strokeStyle = `rgba(255,250,238,${mix(0.6, 1, s.warm)})`; c.beginPath(); c.arc(s.x, s.y, width * 1.35, 0, TAU); c.stroke(); }
    }
    c.restore();
    for (const s of wire.stops) if (s.iy > -s.size * 2 && s.iy < vh + s.size * 2) drawIcon(c, hot, s.icon, s.ix, s.iy, s.size, s.warm, t);
  }

  // The warmth belongs to the wire, not to the glass, so it moves along when the page scrolls.
  const carried = { field: 0, glow: 0 };
  function carry(px) {
    const move = (name, a, b, w, per) => {
      const due = carried[name] + px / per, rows = Math.trunc(due), h = a.length / w; carried[name] = due - rows;
      if (!rows) return;
      if (Math.abs(rows) >= h) { a.fill(0); return; }
      if (rows > 0) { a.copyWithin(0, rows * w); a.fill(0, (h - rows) * w); } else { a.copyWithin(-rows * w, 0, (h + rows) * w); a.fill(0, 0, -rows * w); }
    };
    move('field', field, next, gw, vh / gh); move('glow', glow, glow2, bw, (vh / gh) * 4);
  }

  // ---------------------------------------------------------------- the visitor: scroll, pointer, controls

  const beats = Object.fromEntries(['top', 'quote', 'wonderbiz', 'platform', 'sync', 'sealed', 'migrate', 'predict', 'coverage', 'results', 'education', 'palm', 'reviews', 'timeline', 'contact'].map((id) => [id, { el: $(id), enter: 0, hold: 0, top: 0 }]));
  const copies = [...document.querySelectorAll('.beat')].flatMap((el) => [...el.querySelectorAll('h1, .copy')].map((copy) => ({ el, copy })));
  let scrollY0 = scrollY, covered = false;

  function readScroll() {
    for (const b of Object.values(beats)) {
      const r = b.el.getBoundingClientRect();
      b.top = r.top; b.bottom = r.bottom;
      b.enter = clamp(1 - r.top / frameH);
      b.hold = r.height > frameH + 2 ? clamp(-r.top / (r.height - frameH)) : b.enter;
    }
    covered = beats.results.top <= 0 && beats.education.top >= vh;
  }

  let lift;
  const pointer = { x: -999, y: -999, px: 0, py: 0, on: false, free: false, still: 0, touch: false };
  addEventListener('pointermove', (e) => {
    if (!pointer.on) { pointer.px = e.clientX; pointer.py = e.clientY; }
    pointer.x = e.clientX; pointer.y = e.clientY; pointer.on = true; pointer.touch = e.pointerType !== 'mouse';
    pointer.free = !e.target.closest?.('.copy, .bar, .paper, .timeline li, a, button, input');
    pointer.still = 0;
  }, { passive: true });
  addEventListener('pointerdown', (e) => {
    pointer.x = pointer.px = e.clientX; pointer.y = pointer.py = e.clientY; pointer.on = true; pointer.still = 0;
    pointer.touch = e.pointerType !== 'mouse'; clearTimeout(lift);
    pointer.free = !e.target.closest?.('.copy, .bar, .paper, .timeline li, a, button, input');
    if (e.target.closest?.('h2, h3, p, time, a, button, input, label, .bar, .paper')) return; // words are for reading
    if (pointer.touch) tap = { x: e.clientX, y: e.clientY, at: e.timeStamp }; else if (!e.button) strike(e.clientX, e.clientY);
  }, { passive: true });
  let tap = null; // a finger may be about to scroll, so its wave waits until it is lifted in the same place
  addEventListener('pointerup', (e) => { if (tap && e.timeStamp - tap.at < 600 && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) < 12) strike(tap.x, tap.y); tap = null; }, { passive: true });
  addEventListener('pointercancel', () => { tap = null; }, { passive: true });
  for (const type of ['pointerup', 'pointercancel']) addEventListener(type, (e) => { if (e.pointerType !== 'mouse') lift = setTimeout(() => { pointer.on = false; }, 1200); }, { passive: true });
  root.addEventListener('pointerleave', () => { pointer.on = false; });

  // Warm the glass at a point. Never hotter than `cap`, so white text on top stays readable.
  function press(x, y, radius, cap, force) {
    const sx = gw / vw, sy = gh / vh, cx = x * sx, cy = y * sy, r = radius * sx;
    for (let j = Math.max(1, Math.floor(cy - r)); j < Math.min(gh - 1, cy + r); j++) {
      for (let i = Math.max(1, Math.floor(cx - r)); i < Math.min(gw - 1, cx + r); i++) {
        const d = ((i - cx) ** 2 + (j - cy) ** 2) / (r * r);
        if (d < 1) { const n = j * gw + i, want = cap * (1 - d) ** 1.5; if (want > field[n]) field[n] += (want - field[n]) * force; }
      }
    }
  }

  // ---------------------------------------------------------------- the shockwave

  // A ring that runs outward from a click on the picture. It pushes what is drawn away from the middle and lets it swing
  // back (see bend), and whatever it passes flares up. Only the pictures and the name take part: other words and the
  // empty background stay as they are.
  const waves = []; // { x, y, at, r, power }
  let reach = 100; // width of the ring, in pixels

  function strike(x, y, power = 1) {
    if (calm.matches || !live) return;
    if (waves.length > 3) waves.shift();
    waves.push({ x, y, at: performance.now() / 1000, r: 0, power, full: power });
    kick = Math.max(kick, power);
  }

  function runWaves(t) {
    reach = clamp(Math.min(vw, vh) * 0.14, 62, 130);
    const speed = clamp(Math.hypot(vw, vh) * 0.62, 620, 1250);
    for (let i = waves.length - 1; i >= 0; i--) {
      const w = waves[i], age = Math.max(0, t - w.at);
      w.r = age * speed; w.power = w.full * Math.exp(-age * 1.05) * ramp(0, 0.07, age);
      if (age > 2.4 || w.r - reach * 2 > Math.hypot(Math.max(w.x, vw - w.x), Math.max(w.y, vh - w.y))) waves.splice(i, 1);
    }
  }

  // How high the waves stand at a point, -1 to 1. The shader in bend() works it out the same way.
  function swell(x, y, only) {
    let up = 0;
    for (const w of only ? [only] : waves) { const q = (Math.hypot(x - w.x, y - w.y) - w.r) / reach; if (Math.abs(q) < 2.4) up += Math.exp(-q * q) * Math.cos(q * 2) * w.power; }
    return up;
  }

  // The name, letter by letter: it lights up and lifts under the pointer, and a wave runs through it. The letters carry
  // their own glow along, so the heat and the bending that a wave brings leave the space around them alone.
  const title = document.querySelector('h1'), letters = [];
  function spell() {
    if (calm.matches) return;
    title.setAttribute('aria-label', title.textContent);
    for (const word of title.children) {
      word.setAttribute('aria-hidden', 'true');
      word.replaceChildren(...[...word.textContent].map((char, i) => { const el = document.createElement('b'); el.textContent = char; letters.push({ el, char: char.toUpperCase(), first: !i, x: 0, y: 0, dx: 0, dy: 0, lift: 0, glow: 0 }); return el; }));
    }
    kern();
  }
  function kern() { // letters in boxes of their own lose the typeface's spacing between pairs, so it is put back
    edge.save(); edge.font = `400 200px ${DISPLAY}`;
    const width = (s) => edge.measureText(s).width;
    letters.forEach((l, i) => { if (!l.first) { const b = letters[i - 1].char; l.el.style.marginLeft = `${((width(b + l.char) - width(b) - width(l.char)) / 200).toFixed(4)}em`; } });
    edge.restore();
  }
  function seat() { // where each letter stands while the page is at the top
    const top = beats.top.el.getBoundingClientRect().top;
    for (const l of letters) { const r = l.el.getBoundingClientRect(); l.x = r.left + r.width / 2 - l.dx; l.y = r.top + r.height / 2 - l.dy - top; }
  }
  function moveLetters(dt) {
    if (beats.top.bottom < 0) return;
    const ease = 1 - Math.exp(-dt * 10);
    for (const l of letters) {
      const y = l.y + beats.top.top, near = pointer.on ? hump(Math.hypot(l.x - pointer.x, (y - pointer.y) * 0.8), 0, vw * 0.085) : 0;
      let dx = 0, dy = 0, crest = 0;
      for (const w of waves) { const ax = l.x - w.x, ay = y - w.y, d = Math.hypot(ax, ay) || 1, up = swell(l.x, y, w) * clamp(d / (reach * 0.5)); dx += (ax / d) * up; dy += (ay / d) * up; crest += up; }
      l.lift += (near - l.lift) * ease;
      l.glow = Math.max(l.glow * Math.exp(-dt * 1.5), near * 0.75, clamp(crest * 1.6));
      l.dx = dx * reach * 0.38; l.dy = dy * reach * 0.38 - l.lift * title.offsetHeight * (wide ? 0.06 : 0.04);
      l.el.style.transform = Math.abs(l.dx) + Math.abs(l.dy) < 0.05 ? '' : `translate(${l.dx.toFixed(1)}px,${l.dy.toFixed(1)}px) rotate(${(crest * 5).toFixed(2)}deg)`;
    }
  }
  const nameplate = () => { const r = title.getBoundingClientRect(); return [r.left - 20, r.top - 20, r.right + 20, r.bottom + 12]; };

  function warmRings(target) {
    if (!waves.length) return;
    const sx = gw / vw, sy = gh / vh, [x0, y0, x1, y1] = nameplate();
    for (const w of waves) {
      const half = reach * 0.4, far = w.r + half * 2;
      for (let j = Math.max(1, Math.floor((w.y - far) * sy)); j < Math.min(gh - 1, (w.y + far) * sy); j++) for (let i = Math.max(1, Math.floor((w.x - far) * sx)); i < Math.min(gw - 1, (w.x + far) * sx); i++) {
        const n = j * gw + i; if (target[n << 2] < 22) continue; // nothing is drawn here
        const x = i / sx, y = j / sy, q = (Math.hypot(x - w.x, y - w.y) - w.r) / half;
        if (q > 2 || q < -2 || (x > x0 && x < x1 && y > y0 && y < y1)) continue;
        field[n] += Math.max(0, Math.min(1, target[n << 2] / 255 + 0.26 * Math.exp(-q * q) * w.power) - field[n]) * 0.45;
      }
    }
  }

  // While a wave runs, a WebGL canvas shows the heat and the lines bent by it. Without WebGL the rest still works.
  const lens = (() => {
    const gl = lensCanvas.getContext('webgl', { alpha: false, antialias: false });
    if (!gl) return null;
    const program = gl.createProgram(), add = (type, text) => { const s = gl.createShader(type); gl.shaderSource(s, text); gl.compileShader(s); gl.attachShader(program, s); };
    add(gl.VERTEX_SHADER, 'attribute vec2 a; varying vec2 v; void main() { v = vec2(a.x, 1. - a.y); gl_Position = vec4(a * 2. - 1., 0., 1.); }');
    add(gl.FRAGMENT_SHADER, `precision highp float;
      varying vec2 v; uniform vec2 size; uniform float reach; uniform vec4 waves[4]; uniform vec4 name; uniform sampler2D heat, lines;
      void main() {
        vec2 p = v * size, push = vec2(0.); float light = 0.;
        for (int i = 0; i < 4; i++) {
          vec2 a = p - waves[i].xy; float d = max(length(a), 1.), q = (d - waves[i].z) / reach;
          float up = exp(-q * q) * cos(q * 2.) * waves[i].w * clamp(d / (reach * .5), 0., 1.);
          push += a / d * up * reach * .42; light += up;
        }
        vec2 e = max(name.xy - p, p - name.zw); float free = clamp(max(e.x, e.y) / 28., 0., 1.);
        vec2 at = (p - push * free) / size; vec4 l = texture2D(lines, at);
        vec3 c = texture2D(heat, at).rgb; c *= 1. + .35 * light * free * smoothstep(.15, .5, max(c.r, max(c.g, c.b)));
        gl_FragColor = vec4(c * (1. - l.a) + l.rgb, 1.);
      }`);
    gl.bindAttribLocation(program, 0, 'a'); gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 2, 0, 0, 2]), gl.STATIC_DRAW); // one triangle larger than the screen
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    const textures = [heatCanvas, edgeCanvas].map((canvas, i) => {
      gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      for (const [key, value] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, key, value);
      return canvas;
    });
    const at = (name) => gl.getUniformLocation(program, name);
    gl.uniform1i(at('heat'), 0); gl.uniform1i(at('lines'), 1);
    return { gl, textures, size: at('size'), reach: at('reach'), waves: at('waves'), name: at('name') };
  })();
  function bend() {
    const on = lens && waves.length > 0 && !covered && !lens.gl.isContextLost();
    if (on) {
      const { gl } = lens, list = new Float32Array(16);
      waves.forEach((w, i) => list.set([w.x, w.y, w.r, w.power], i * 4));
      gl.viewport(0, 0, lensCanvas.width, lensCanvas.height);
      lens.textures.forEach((canvas, i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas); });
      gl.uniform2f(lens.size, vw, vh); gl.uniform1f(lens.reach, reach); gl.uniform4fv(lens.waves, list); gl.uniform4fv(lens.name, nameplate());
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    lensCanvas.style.visibility = on ? 'visible' : '';
  }

  function trail() {
    if (!pointer.on || pointer.touch) return;
    const dx = pointer.x - pointer.px, dy = pointer.y - pointer.py, d = Math.hypot(dx, dy), n = Math.min(24, Math.ceil(d / 14) || 1);
    pointer.still += 1;
    if (d > 0.5 || pointer.still < 90) for (let i = 1; i <= n; i++) press(pointer.px + (dx * i) / n, pointer.py + (dy * i) / n, 40, 0.5, 0.22);
    pointer.px = pointer.x; pointer.py = pointer.y;
  }

  let refresh = () => {}; // only needed with reduced motion, where nothing redraws by itself
  const slider = $('load'), shown = slider.closest('.load').querySelector('output');
  const setLoad = (v) => {
    const text = `${Math.round(v * 100)}%`;
    motor.load = v; slider.value = Math.round(v * 100); slider.setAttribute('aria-valuetext', text); shown.textContent = text;
  };
  slider.addEventListener('input', () => { motor.touched = true; setLoad(slider.value / 100); refresh(); });
  setLoad(motor.load);

  const verdict = $('verdict');
  let said = '';
  function report() {
    const left = timeLeft(), end = settles(motor.load), over = motor.temp >= LIMIT;
    const text = end <= LIMIT ? `${over ? 'Cooling' : 'Steady'}. It settles at ${Math.round(end)} °C.` : left > 0 ? 'Overloaded. Bring it down in time.' : 'Over the limit. Bring it down.';
    if (text !== said) { said = text; verdict.textContent = text; }
  }

  // The switch that changes the live schema by hand. Scrolling flips it until the visitor does.
  const schema = { drifted: 0, touched: false }, driftSwitch = $('drift'), gate = $('gate');
  const setDrift = (on) => {
    if (gate.textContent && schema.drifted === +on) return;
    schema.drifted = +on; driftSwitch.checked = on;
    gate.textContent = on ? 'Critical drift. The gate is shut.' : 'All three agree. Safe to apply.';
  };
  driftSwitch.addEventListener('change', () => { schema.touched = true; setDrift(driftSwitch.checked); refresh(); });
  setDrift(false);

  // The temperature scale on the right edge: a marker for how far through the work you are, in the colours on screen.
  const scale = $('scale'), stops = [...scale.querySelectorAll('a')].map((a) => ({ a, id: a.hash.slice(1) }));
  const SCENES = { platform: 'ice', sealed: 'moss', migrate: 'alarm', predict: 'iron', coverage: 'iron' };
  let here = -1;
  scale.hidden = false;
  function map() {
    const far = stops.reduce((sum, { id }, i) => sum + (i ? beats[id].enter : 0), 0), now = Math.round(far);
    scale.classList.toggle('on', beats.platform.enter > 0.6 && beats.results.enter < 0.3);
    scale.style.setProperty('--at', (far / (stops.length - 1)).toFixed(4));
    if (now === here) return;
    here = now;
    stops.forEach(({ a }, i) => (i === now ? a.setAttribute('aria-current', 'true') : a.removeAttribute('aria-current')));
    scale.style.setProperty('--ramp', PALETTES[SCENES[stops[now].id]].slice(1).map(([v, hex]) => `${hex} ${Math.round(v * 100)}%`).join(', '));
  }

  // ---------------------------------------------------------------- what is on stage right now

  const soft = { u: 0, form: 0, together: 0, drift: 0, cover: 0, deep: 0 };
  const walked = () => beats.quote.enter + beats.wonderbiz.enter;
  let struck = 0; // the name starts white-hot and cools
  const words = [...document.querySelectorAll('h1 > span')].map((el) => ({ el }));

  function paint(c, hot, t) {
    // `soft.u` is 0 at the name, 1 at the quote and 2 at the landscape
    const b = beats, u = soft.u, shrink = ramp(0, 0.8, u), H = at.hero, Q = at.pen;
    const during = (id, next) => ramp(0.4, 0.95, b[id].enter) * (1 - ramp(0.05, 0.45, b[next].enter));
    drawTrace(c, hot, ramp(0.3, 0.95, u) * (1 - ramp(0.05, 0.5, b.platform.enter)), ramp(1.1, 1.95, u), calm.matches ? 1 : ramp(0, 0.75, b.wonderbiz.hold), t);
    drawChip(c, hot, { x: mix(H.x, Q.x, shrink), y: mix(H.y, Q.y, shrink), R: mix(H.R, Q.R, shrink) }, 1 - ramp(1.05, 1.5, u), t);
    if (hot) drawName(c);
    drawDrift(c, hot, at.drift.k * during('migrate', 'predict'), soft.drift, t);
    drawChart(c, hot, at.chart.k * during('predict', 'coverage'));
    drawPost(c, hot, at.post.k * during('sealed', 'migrate'), calm.matches ? TRIP * 0.27 : t);
    drawCover(c, hot, at.cover.k * during('coverage', 'results'), mix(10, 92, ramp(0, 1, soft.cover)));
    drawScreens(c, hot, during('platform', 'sealed') * mix(at.device.k, at.trio.k, soft.together), soft.form, soft.together, t);

    // the student's hand goes up, and is then put on the scanner
    const raised = ramp(0.35, 1, b.education.enter), deep = soft.deep, palmOn = mix(at.student.k, at.palm.k, deep) * raised * (1 - ramp(0.05, 0.45, b.reviews.enter));
    if (palmOn > 0) {
      const A = at.student, B = at.palm, P = { x: mix(A.x, B.x, deep), y: mix(A.y, B.y, deep) + (1 - raised) * A.s * 2, s: mix(A.s, B.s, deep) }, cycle = (t * 0.24) % 1.25;
      const probe = pointer.on && Math.abs(pointer.x - P.x) < P.s * 2.2 ? { x: (pointer.x - P.x) / P.s, y: (pointer.y - P.y) / P.s } : null;
      drawHand(c, hot, P, palmOn, calm.matches ? { warm: 0.4, veined: 0.3 * deep, lines: 0.5 * deep, probe } : { scan: deep > 0.9 && cycle < 1 ? cycle : -1, warm: mix(0.56, 0.44, deep), veined: 0.09 * deep, tilt: Math.sin(t * 1.1) * 0.03 * (1 - deep), probe: deep > 0.5 ? probe : null });
    }
    drawReviews(c, hot, at.reviews.k * during('reviews', 'timeline'), calm.matches ? READ * 0.4 : t);
    drawWire(c, hot, t);
    const waveOn = at.wave.k * ramp(0.62, 1, b.contact.enter);
    if (waveOn > 0) {
      const beat = t % 4.6, swing = calm.matches ? 0 : Math.sin(beat * 7.2) * 0.24 * ramp(0, 0.4, beat) * (1 - ramp(2.4, 3.2, beat));
      drawHand(c, hot, at.wave, waveOn, { tilt: swing + 0.04, warm: 0.58, veined: 0.05 });
    }
  }

  // The name is real text in the page. Here it only gives off heat.
  function drawName(c) {
    if (beats.top.bottom < 0) return;
    const look = getComputedStyle(title), size = parseFloat(look.fontSize), fade = title.style.opacity || 1;
    c.font = `400 ${size}px ${DISPLAY}`; c.textAlign = 'left'; c.textBaseline = 'alphabetic';
    if ('letterSpacing' in c) c.letterSpacing = look.letterSpacing;
    const m = c.measureText('H'), rise = m.fontBoundingBoxAscent ?? size * 0.95, drop = m.fontBoundingBoxDescent ?? size * 0.25;
    for (const { el, glow = 0 } of letters.length ? letters : words) {
      const r = el.getBoundingClientRect();
      c.fillStyle = grey(mix(0.3, 0.92, Math.max(struck, glow)) * fade); c.fillText(el.textContent.toUpperCase(), r.left, r.top + (r.height - rise - drop) / 2 + rise);
    }
    if ('letterSpacing' in c) c.letterSpacing = '0px';
  }

  // ---------------------------------------------------------------- heat

  function readSource(t) {
    source.setTransform(1, 0, 0, 1, 0, 0);
    source.fillStyle = '#000'; source.fillRect(0, 0, gw, gh);
    source.setTransform(gw / vw, 0, 0, gh / vh, 0, 0);
    relief.length = 0;
    paint(source, true, t);
    const { data } = source.getImageData(0, 0, gw, gh);
    stampRelief(data);
    return data;
  }

  let owed = 0, peak = 1;
  function advance(dt, target) {
    owed = Math.min(5, owed + dt * 60);
    const due = owed >= 1;
    for (; owed >= 1; owed--) { trail(); warmRings(target); simulate(target); }
    return due;
  }

  function simulate(target) { spreadHeat(target); spreadGlow(); }

  function spreadHeat(target) {
    const w = gw, h = gh, spread = 0.2;
    peak = 0;
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1, i = y * w + 1; x < w - 1; x++, i++) {
        const c = field[i];
        let n = c + spread * (field[i - 1] + field[i + 1] + field[i - w] + field[i + w] - 4 * c);
        const want = target[i << 2] / 255;
        if (want > n) n += (want - n) * 0.3; // sources warm the glass quickly
        else n -= (n - want) * (0.022 + n * 0.035); // everything else cools, hot parts faster
        next[i] = n;
        if (n > peak) peak = n;
      }
    }
    // the rim copies its neighbours, so shapes can run off the screen
    for (let x = 0; x < w; x++) { next[x] = next[x + w]; next[(h - 1) * w + x] = next[(h - 2) * w + x]; }
    for (let y = 0; y < h; y++) { next[y * w] = next[y * w + 1]; next[y * w + w - 1] = next[y * w + w - 2]; }
    [field, next] = [next, field];
  }

  // A second, much coarser field gives the wide soft glow.
  function spreadGlow() {
    for (let y = 1; y < bh - 1; y++) for (let x = 1; x < bw - 1; x++) {
      const i = y * bw + x, fx = Math.min(gw - 2, (x - 1) * 4 + 2), fy = Math.min(gh - 2, (y - 1) * 4 + 2);
      const f = field[fy * gw + fx];
      glow2[i] = glow[i] + 0.22 * (glow[i - 1] + glow[i + 1] + glow[i - bw] + glow[i + bw] - 4 * glow[i]) + (f - glow[i]) * 0.045;
    }
    for (let x = 0; x < bw; x++) { glow2[x] = glow2[x + bw]; glow2[(bh - 1) * bw + x] = glow2[(bh - 2) * bw + x]; }
    for (let y = 0; y < bh; y++) { glow2[y * bw] = glow2[y * bw + 1]; glow2[y * bw + bw - 1] = glow2[y * bw + bw - 2]; }
    [glow, glow2] = [glow2, glow];
  }

  const joined = wire.stops.findIndex(({ li }) => li.id === 'joined'); // education is seen in infrared, the work after it in iron
  function develop(t) {
    // each scene is seen through its own palette; the change travels up the screen with the section edge
    const cuts = [[-1e9, luts.iron], [beats.platform.top, luts.ice], [beats.sealed.top, luts.moss], [beats.migrate.top, luts.alarm], [beats.predict.top, luts.iron], [beats.education.top, luts.infra], [beats.reviews.top, luts.ice], [beats.timeline.top, luts.infra], [wire.on ? wire.stops[joined].top - 8 : beats.contact.top, luts.iron]];
    let grain = calm.matches ? 0 : (Math.random() * 4096) | 0;
    for (let y = 0, i = 0; y < gh; y++) {
      const py = ((y + 0.5) / gh) * vh;
      let lut = luts.iron;
      for (const [top, l] of cuts) if (py >= top) lut = l;
      const gy = y / 4 + 0.5, y0 = Math.min(bh - 2, gy | 0), fy = gy - y0, rowA = y0 * bw, rowB = rowA + bw;
      for (let x = 0; x < bw; x++) line[x] = glow[rowA + x] * (1 - fy) + glow[rowB + x] * fy;
      for (let x = 0; x < gw; x++, i++) {
        const x0 = column[x], a = line[x0];
        const v = (field[i] + (a + (line[x0 + 1] - a) * share[x]) * 0.42) * 1000 + 14 + noise[(grain = (grain + 1) & 4095)];
        pixels[i] = lut[v < 0 ? 0 : v > 1023 ? 1023 : v | 0];
      }
    }
    heatCtx.putImageData(image, 0, 0);
  }

  let printed = false;
  function print() {
    const p = beats.results;
    if (p.top >= vh || p.bottom <= 0) return;
    if (peak < 0.03) { if (printed) { printCtx.clearRect(0, 0, gw, gh); printed = false; } return; }
    printed = true;
    // the canvas sticks to the screen inside its section, so it can start below the top of the screen or end above its bottom
    const from = Math.round((clamp(p.top, 0, vh) + Math.min(0, p.bottom - vh)) * (gh / vh));
    for (let y = 0, i = 0; y < gh; y++) {
      const row = y + from;
      for (let x = 0; x < gw; x++, i++) pixels[i] = row < 0 || row >= gh ? 0 : paper[Math.min(1023, (field[row * gw + x] * 1023) | 0)];
    }
    printCtx.putImageData(image, 0, 0);
  }

  function drawEdges(t) {
    edge.setTransform(dpr, 0, 0, dpr, 0, 0);
    edge.clearRect(0, 0, vw, vh);
    paint(edge, false, t);
    // crosshair under the mouse
    if (pointer.on && pointer.free && !pointer.touch && !calm.matches) {
      const x = pointer.x, y = pointer.y;
      edge.strokeStyle = 'rgba(255,250,238,.9)'; edge.lineWidth = 1.2; edge.beginPath();
      for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { edge.moveTo(x + a * 7, y + b * 7); edge.lineTo(x + a * 16, y + b * 16); }
      edge.stroke();
    }
  }

  // ---------------------------------------------------------------- the loop

  function fadeCopy() {
    for (const { el, copy } of copies) {
      const r = el.getBoundingClientRect();
      if (r.bottom < 0 || r.top > vh) continue;
      copy.style.opacity = calm.matches ? 1 : 1 - ramp(0.12, 0.5, 1 - r.bottom / frameH);
    }
  }

  function draw(dt, t, scrolled = 0) {
    if (!live) return;
    readScroll();
    let fresh = true; // a fast screen may ask for more frames than the heat needs
    const b = beats, cut = calm.matches ? Math.round : (v) => v; // reduced motion cuts from still to still
    const target = cut(walked());
    const catchUp = calm.matches ? 1 : 1 - Math.exp(-dt * 9);
    soft.u += (target - soft.u) * catchUp;
    soft.form += ((calm.matches ? 0 : ramp(0.08, 0.42, b.platform.hold) + ramp(0.55, 0.9, b.platform.hold)) - soft.form) * catchUp;
    soft.deep += (cut(ramp(0.45, 1, b.palm.enter)) - soft.deep) * catchUp;
    soft.together += (cut(ramp(0.2, 0.95, b.sync.enter)) - soft.together) * catchUp;
    if (!motor.touched) setLoadQuietly(b.predict.enter > 0.6 && b.coverage.enter < 0.9 ? 1.16 : 0.6);
    if (!schema.touched) setDrift(b.migrate.hold > 0.38);
    soft.drift += (schema.drifted - soft.drift) * (calm.matches ? 1 : 1 - Math.exp(-dt * 5));
    // plays once each time the section arrives, rather than following the scroll, so it always reaches the result
    soft.cover = calm.matches || (soft.cover && b.coverage.enter > 0.25) || b.coverage.enter > 0.7 ? Math.min(1, calm.matches ? 1 : soft.cover + dt / 2.8) : 0;
    if (calm.matches) pose();
    root.classList.toggle('at-top', b.top.bottom > frameH * 0.5);
    root.classList.toggle('on-paper', b.results.top < 32 && b.education.top > 32);
    root.classList.toggle('on-line', b.timeline.top < 0 && b.contact.top > 32);
    fadeCopy(); map(); layWire(); warmWire(dt);
    if (wire.on && scrolled && !calm.matches && b.timeline.top < vh * 0.5 && b.timeline.bottom > vh * 0.5) carry(scrolled);
    if (b.predict.top < vh && b.predict.bottom > 0) report();
    if (!calm.matches) { runWaves(t); moveLetters(dt); }
    if (covered) { // only the visitor's own warmth is left to draw
      bend();
      if (!calm.matches && (pointer.on || peak > 0.03)) { advance(dt, nothing); print(); }
      return;
    }
    if (calm.matches) {
      const target = readSource(1);
      for (let i = 0; i < field.length; i++) field[i] = target[i << 2] / 255;
      for (let i = 0; i < 26; i++) spreadHeat(target);
      glow.fill(0);
      for (let i = 0; i < 60; i++) spreadGlow();
    } else {
      runMotor(dt, scrolled);
      if (b.migrate.enter > 0 && b.predict.enter < 1) runParcels(dt, soft.drift > 0.5);
      struck *= Math.exp(-dt * 0.9);
      if (soft.together > 0.9 && t - pulseAt > 3) { pulseAt = t; pulses++; }
      if (pulses && t - pulseAt > 1.1) { pulses = 0; beatsData.shift(); beatsData.push(0.4 + Math.random() * 0.5); }
      fresh = advance(dt, readSource(t));
    }
    if (fresh || stale) { print(); develop(t); stale = false; }
    drawEdges(calm.matches ? 1 : t);
    bend();
  }
  let quiet = 0.6;
  function setLoadQuietly(v) { if (v !== quiet) { quiet = v; setLoad(v); } }

  let last = 0, work = 0, gap = 16, frames = 0;
  function loop(now) {
    requestAnimationFrame(loop);
    // Too slow for this device: use a coarser grid. A steady 30 frames a second is a phone saving power, so leave that alone.
    if (++frames > 45 && (work > 11 || gap > 36) && coarse < 1.6) { coarse *= 1.28; sharp = Math.max(1.25, sharp - 0.4); frames = 0; resize(); }
    const dt = Math.min(0.05, (now - last) / 1000 || 0); last = now;
    const moved = scrollY - scrollY0; scrollY0 = scrollY;
    const began = performance.now();
    draw(dt, now / 1000, moved);
    work = mix(work, performance.now() - began, 0.05); gap = mix(gap, dt * 1000, 0.05);
  }

  function start() {
    resize(); readScroll();
    if (calm.matches) {
      draw(0, 1);
      let queued = 0; // 1: only the lines, 2: everything
      const redraw = (much) => {
        if (!queued) requestAnimationFrame(() => { const all = queued > 1; queued = 0; if (all) draw(0, 1); else if (live && !covered) drawEdges(1); });
        queued = Math.max(queued, much);
      };
      refresh = () => redraw(2);
      addEventListener('scroll', refresh, { passive: true });
      addEventListener('pointermove', () => redraw(1), { passive: true });
      new ResizeObserver(() => { resize(); draw(0, 1); }).observe(stage);
      return;
    }
    // open on a chip that is already warm, with the name still glowing
    struck = 1;
    soft.u = walked();
    if (live) { const warm = readSource(0); for (let i = 0; i < 24; i++) simulate(warm); }
    let seen = `${stage.clientWidth}x${stage.clientHeight}`;
    new ResizeObserver(() => { const s = `${stage.clientWidth}x${stage.clientHeight}`; if (s !== seen) { seen = s; resize(); draw(0, last / 1000); } }).observe(stage);
    requestAnimationFrame(loop);
    // the chip sends the first wave itself, so a visitor sees what a click will do
    setTimeout(() => { if (beats.top.top > -vh * 0.2) strike(at.hero.x, at.hero.y, 0.85); }, 900);
  }
  calm.addEventListener('change', () => location.reload());

  spell();
  const ready = document.fonts?.ready ?? Promise.resolve();
  Promise.race([ready, new Promise((r) => setTimeout(r, 1200))]).then(start);
  ready.then(() => { kern(); if (vw && live) { place(); seat(); refresh(); } }); // the words move once their typeface arrives

  // ---------------------------------------------------------------- words that arrive warm, results that count up

  function arrivals() {
    if (calm.matches || !('IntersectionObserver' in window)) return;
    const count = (b) => {
      const to = +b.textContent, from = +(b.dataset.from || 0), began = performance.now();
      const step = (now) => { const u = clamp((now - began) / 1300); b.textContent = Math.round(mix(from, to, 1 - (1 - u) ** 3)); if (u < 1) requestAnimationFrame(step); };
      requestAnimationFrame(step);
    };
    const seen = new IntersectionObserver((entries) => {
      let order = 0;
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting) continue;
        seen.unobserve(target);
        target.style.setProperty('--order', order++);
        target.classList.add('in');
        target.querySelectorAll('.gains b').forEach(count);
      }
    }, { rootMargin: '0px 0px -12% 0px' });
    for (const copy of document.querySelectorAll('.beat:not(.hero) .copy, .timeline header')) {
      let order = 0;
      for (const line of copy.querySelectorAll('h2, .say > span')) line.replaceChildren(...line.textContent.trim().split(/[ \n]+/).flatMap((word, i) => {
        const w = document.createElement('span'); w.className = 'w'; w.textContent = word; w.style.setProperty('--i', order++);
        return i ? [' ', w] : [w];
      }));
      copy.classList.add('warms'); seen.observe(copy);
    }
    for (const el of document.querySelectorAll('.paper .head h2, .row > div, .gains > div, .key, .skills > div')) { el.classList.add('rise'); seen.observe(el); }
  }
  arrivals();

  // buttons warm up where the pointer touches them
  for (const b of document.querySelectorAll('.button')) b.addEventListener('pointermove', (e) => {
    const r = b.getBoundingClientRect();
    b.style.setProperty('--mx', `${e.clientX - r.left}px`); b.style.setProperty('--my', `${e.clientY - r.top}px`);
  }, { passive: true });

  // ---------------------------------------------------------------- copy the address

  const copyButton = $('copy');
  if (navigator.clipboard) {
    copyButton.hidden = false;
    copyButton.addEventListener('click', async () => {
      const label = copyButton.textContent;
      try { await navigator.clipboard.writeText(copyButton.dataset.email); copyButton.textContent = 'Copied'; }
      catch { copyButton.textContent = 'Press Ctrl+C'; getSelection().selectAllChildren($('email')); }
      setTimeout(() => { copyButton.textContent = label; }, 2200);
    });
  }
})();
