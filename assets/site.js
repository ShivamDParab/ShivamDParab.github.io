/*
  The stage behind the page: a small simulated thermal camera.

  Every picture is drawn twice. Once in grey on a coarse grid, where brightness means temperature; that grid then
  spreads, glows and cools like real heat (see simulate). And once as thin crisp lines on top, the way a thermal
  camera overlays edges from its normal lens. Changing picture needs no animation of its own: the old one cools
  while the new one warms up.

  The page works without this file. All text is in index.html; this only adds the pictures and the motor demo.
*/
(() => {
  'use strict';

  const root = document.documentElement;
  const $ = (id) => document.getElementById(id);
  const stage = $('stage'), heatCanvas = $('heat'), edgeCanvas = $('edges');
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
    ice: [[0, '#03101c'], [0.16, '#07294a'], [0.34, '#0a4c7d'], [0.5, '#12749f'], [0.65, '#3fa9b8'], [0.78, '#a9dcc9'], [0.89, '#ffdf94'], [1, '#fffaf0']],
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
      root.classList.remove('on-paper'); root.classList.add('at-top');
      for (const { copy } of copies) copy.style.opacity = '';
    }
    dpr = Math.min(devicePixelRatio || 1, sharp);
    edgeCanvas.width = Math.round(vw * dpr); edgeCanvas.height = Math.round(vh * dpr);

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
    if (live) place();
  }

  // Where each picture stands: next to the words on a wide screen, above them otherwise. All of it is measured from
  // the words, so a picture never ends up behind them. `k` is 0 where they leave no room for one.
  const at = {};
  function place() {
    const h = frameH, low = wide && h < 480, bar = h < 480 ? 48 : 60;
    const copy = (id) => $(id).querySelector('.copy');
    const above = (id) => copy(id).offsetTop - bar;
    const beside = (id) => copy(id).offsetLeft + copy(id).offsetWidth + 24;
    const name = $('top').querySelector('h1').offsetTop, left = copy('store').offsetLeft;
    const big = at.big = Math.round(clamp(h * 0.05, 23, 46)); // type inside the pictures
    at.small = wide && h > 560 ? 15 : 13;

    if (wide) {
      const R = Math.min(h * 0.5, vw * 0.34);
      at.hero = { x: Math.max(vw * 0.71, beside('top') - 16 + R * 1.03), y: Math.min(h * 0.335, name - R * 0.78), R };
      // the motor has readings on both sides
      const from = beside('work') + big * 3, to = vw - 16 - big * 2, m = Math.min(h * 0.34, (to - from) / 1.72);
      at.motor = { x: (from + to) / 2, y: Math.max(h * 0.53, bar + m * 1.31), R: m, k: 1 };
      const screens = (id) => { const room = vw - 16 - beside(id); return { x: beside(id) + room / 2, y: h * 0.47, s: Math.min(h * 0.52, room / 1.72), k: 1 }; };
      at.device = screens('platform'); at.trio = screens('sync');
      at.palm = { x: vw * 0.73, y: h * 0.63, s: Math.min(h * 0.212, vw * 0.14), k: 1 };
      const edge = beside('contact') - 24, w = Math.min(h * 0.212, (vw - edge) / 4.2);
      at.wave = { x: edge + (vw - edge) * 0.52, y: h * 0.65, s: w, k: 1 };
    } else {
      const R = Math.min(vw * 0.6, name * 0.72, h * 0.3);
      at.hero = { x: vw * 0.56, y: name - 4 - R * 0.77, R };
      // `tall`: height of the picture in its own units, `up`: how much of that is above its middle
      const fit = (id, x, tall, up, most, spare = 10) => {
        const room = above(id) - spare, size = Math.max(8, Math.min(most, room / tall));
        return { x: vw * x, y: bar + Math.max(0, room - size * tall) / 2 + size * up, R: size, s: size, k: room > 84 ? 1 : 0 };
      };
      at.motor = fit('work', 0.5, 2.46, 1.31, vw * 0.34);
      at.device = fit('platform', 0.5, 1.34, 0.6, vw * 0.52);
      at.trio = fit('sync', 0.5, 1.18, 0.37, vw * 0.52, 42);
      at.palm = fit('palm', 0.55, 4.2, 2.56, vw * 0.25);
      at.wave = fit('contact', 0.55, 4.2, 2.56, vw * 0.25);
    }

    // the strip and the chart run the full width above the words; on a low screen they stand beside them too
    const aside = wide && !low ? 122 : 0; // room for the names of the rows
    const sx = low ? beside('store') : left, sw = vw - (low ? 16 : left) - sx, room = (low ? h - bar : above('store')) - 62;
    const row = Math.max(4, Math.min(h * (low ? 0.15 : 0.09), room / 4));
    at.strip = { x: sx + aside, w: sw - aside, y: bar + 10 + row * 2 + Math.max(0, room - row * 4) * (low ? 0.5 : 0.4), row, aside, k: row > 15 ? 1 : 0 };
    const cx = low ? beside('predict') : left;
    at.chart = { x: cx, w: vw - (low ? 16 : left) - cx, y0: low ? h - 46 : Math.min(h * 0.53, above('predict') + bar - 52), y1: bar + (wide ? 34 : 14) };
    at.chart.k = at.chart.y0 - at.chart.y1 > 44 ? 1 : 0;
  }

  // ---------------------------------------------------------------- the motor: a toy model, driven by load and scroll

  const LIMIT = 100, AMBIENT = 30, LAG = 16; // deg C, deg C, seconds
  const motor = { load: 0.6, temp: 0, vib: 0, amps: 0, turn: 0, kick: 0, touched: false };
  const settles = (load) => AMBIENT + 62 * load * load; // where the temperature would level off
  motor.temp = settles(motor.load);
  const N = 36; // stator slots, which later become 36 slices of time
  const history = [];
  let slice = 0;
  const read = (t) => {
    const wobble = Math.sin(t * 7.3) * 0.5 + Math.sin(t * 3.1 + 1) * 0.5;
    motor.vib = 0.9 + 2.3 * motor.load ** 2 + wobble * 0.22 + motor.kick * 2.4;
    motor.amps = 4 + 10 * motor.load + wobble * 0.3 + motor.kick * 3;
    return { vib: motor.vib, temp: motor.temp, amps: motor.amps, load: motor.load };
  };
  const waver = Array.from({ length: N + 1 }, (_, i) => (Math.sin(i * 1.7) + Math.sin(i * 0.61)) * 0.5 * clamp((N - 1 - i) / 4));
  for (const w of waver) history.push({ vib: 1.73 + w * 0.5, temp: motor.temp + w * 3, amps: 10 + w * 0.8, load: 0.6 + w * 0.05 });

  // With reduced motion there is no clock. The picture is a still, taken eight seconds after the load changed.
  function pose() {
    const was = settles(0.6), end = settles(motor.load), since = (s) => (s > 0 ? (end - was) * (1 - Math.exp(-s / LAG)) : 0);
    history.forEach((h, i) => { h.temp = was + waver[i] * 3 + since(Math.min(8, 9 + i - N)); });
    motor.temp = was + since(8); read(1);
  }

  function runMotor(dt, t, scrolled) {
    motor.kick = Math.max(motor.kick * Math.exp(-dt * 2.2), clamp(Math.abs(scrolled) / 160));
    motor.turn += dt * (0.9 + motor.load * 0.6) + clamp(scrolled, -200, 200) * 0.0022;
    motor.temp += (settles(motor.load) + motor.kick * 6 - motor.temp) * (1 - Math.exp(-dt / LAG));
    const now = read(t);
    slice += dt;
    history[N] = now;
    if (slice >= 1) { slice %= 1; history.shift(); history.push(now); }
  }

  // Seconds until the limit at this load, or Infinity if it levels off below it.
  function timeLeft() {
    const end = settles(motor.load);
    if (motor.temp >= LIMIT) return 0;
    return end <= LIMIT ? Infinity : -LAG * Math.log((end - LIMIT) / (end - motor.temp));
  }

  // ---------------------------------------------------------------- picture 1: the motor, seen from its end

  const shape = (draw) => { const p = new Path2D(); draw(p); return p; };
  const circle = (p, r, x = 0, y = 0) => { p.moveTo(x + r, y); p.arc(x, y, r, 0, TAU); };
  const quad = (p, ang, r0, r1, w0, w1) => {
    const c = Math.cos(ang), s = Math.sin(ang);
    const pt = (r, w) => [r * c - w * s, r * s + w * c];
    p.moveTo(...pt(r0, -w0)); p.lineTo(...pt(r1, -w1)); p.lineTo(...pt(r1, w1)); p.lineTo(...pt(r0, w0)); p.closePath();
  };
  const parts = {
    fins: shape((p) => { for (let i = 0; i < 52; i++) { const a = (i / 52) * TAU; if (Math.abs(((a - Math.PI / 2 + Math.PI) % TAU) - Math.PI) > 0.62) quad(p, a, 0.9, 1.03, 0.022, 0.015); } }),
    base: shape((p) => { p.moveTo(-0.5, 0.74); p.lineTo(-0.66, 1.02); p.lineTo(-0.98, 1.04); p.lineTo(-0.98, 1.13); p.lineTo(0.98, 1.13); p.lineTo(0.98, 1.04); p.lineTo(0.66, 1.02); p.lineTo(0.5, 0.74); p.closePath(); }),
    box: shape((p) => { p.moveTo(-0.27, -0.96); p.lineTo(-0.27, -1.3); p.lineTo(0.27, -1.3); p.lineTo(0.27, -0.96); p.closePath(); }),
    housing: shape((p) => circle(p, 0.92)),
    yoke: shape((p) => circle(p, 0.85)),
    slots: shape((p) => { for (let i = 0; i < N; i++) quad(p, -Math.PI / 2 + ((i + 0.5) / N) * TAU, 0.535, 0.74, 0.031, 0.043); }),
    // end windings: each coil leaves one slot and returns seven slots later
    coils: shape((p) => {
      for (let i = 0; i < N; i++) {
        const a = -Math.PI / 2 + ((i + 0.5) / N) * TAU, b = a + (7 / N) * TAU, m = (a + b) / 2;
        p.moveTo(0.735 * Math.cos(a), 0.735 * Math.sin(a));
        p.quadraticCurveTo(0.93 * Math.cos(m), 0.93 * Math.sin(m), 0.735 * Math.cos(b), 0.735 * Math.sin(b));
      }
    }),
    gap: shape((p) => circle(p, 0.515)),
    rotor: shape((p) => circle(p, 0.495)),
    bars: shape((p) => { for (let i = 0; i < 28; i++) { const a = (i / 28) * TAU; circle(p, 0.021, 0.45 * Math.cos(a), 0.45 * Math.sin(a)); } }),
    vents: shape((p) => {
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * TAU, d = 0.33;
        p.moveTo(0.37 * Math.cos(a - d), 0.37 * Math.sin(a - d));
        p.arc(0, 0, 0.37, a - d, a + d); p.arc(0, 0, 0.27, a + d, a - d, true); p.closePath();
      }
    }),
    race: shape((p) => { circle(p, 0.225); circle(p, 0.125); }),
    shaft: shape((p) => circle(p, 0.115)),
    key: shape((p) => p.rect(-0.024, -0.113, 0.048, 0.036)),
  };
  const balls = (turn) => shape((p) => { for (let i = 0; i < 9; i++) { const a = (i / 9) * TAU + turn * 0.42; circle(p, 0.034, 0.175 * Math.cos(a), 0.175 * Math.sin(a)); } });

  function drawMotor(c, hot, P, k, t) {
    if (k < 0.01) return;
    const warm = clamp((motor.temp - AMBIENT) / 80), shake = motor.vib > 2.6 ? (motor.vib - 2.6) * 0.0022 : 0;
    c.save();
    c.translate(P.x + Math.sin(t * 61) * shake * P.R, P.y + Math.cos(t * 53) * shake * P.R);
    c.scale(P.R, P.R);
    if (hot) {
      const fill = (p, v) => { c.fillStyle = grey(v * k); c.fill(p); };
      fill(parts.base, 0.2); fill(parts.box, 0.24); fill(parts.fins, 0.2 + warm * 0.12);
      fill(parts.housing, 0.29 + warm * 0.1); fill(parts.yoke, 0.4 + warm * 0.16);
      fill(parts.gap, 0.24 + warm * 0.1); fill(parts.rotor, 0.37 + warm * 0.17);
      c.save(); c.rotate(motor.turn);
      fill(parts.bars, 0.66 + warm * 0.24); fill(parts.vents, 0.22 + warm * 0.12);
      c.restore();
      fill(parts.race, 0.42 + warm * 0.1); fill(balls(motor.turn), 0.62 + clamp(motor.vib / 6) * 0.38);
      fill(parts.shaft, 0.3 + warm * 0.1);
    } else {
      const line = (p, a, w = 1) => { c.lineWidth = w / P.R; c.strokeStyle = `rgba(255,246,228,${a * k})`; c.stroke(p); };
      line(parts.base, 0.4); line(parts.box, 0.4); line(parts.fins, 0.3);
      line(parts.housing, 0.45); line(parts.yoke, 0.35); line(parts.coils, 0.26); line(parts.slots, 0.55);
      line(parts.gap, 0.5); line(parts.rotor, 0.5);
      c.save(); c.rotate(motor.turn);
      line(parts.bars, 0.6); line(parts.vents, 0.5); line(parts.key, 0.8);
      c.restore();
      line(parts.race, 0.5); line(balls(motor.turn), 0.7); line(parts.shaft, 0.8, 1.4);
    }
    c.restore();
  }

  // ---------------------------------------------------------------- pictures 2 and 3: the windings unroll into time

  // One stator slot holds four conductors. Unrolled, each slot is a slice of time and its conductors are the four
  // readings. `roll` goes 0 (ring) to 1 (strip), `trend` goes 0 (strip) to 1 (the temperature line on the chart).
  const ROWS = ['vib', 'temp', 'amps', 'load'];
  const NAMES = ['Vibration', 'Temperature', 'Current', 'Load'];
  const norm = { vib: (v) => clamp((v - 0.4) / 5), temp: (v) => clamp((v - 25) / 85), amps: (v) => clamp((v - 3) / 15), load: (v) => clamp(v / 1.3) };
  const chartY = (deg) => mix(at.chart.y0, at.chart.y1, clamp((deg - 20) / 105, -0.05, 1.1));
  const NOW = 0.62; // where "now" stands on the chart, as a share of its width

  function drawWindings(c, hot, P, k, roll, trend, t) {
    if (k < 0.01) return;
    const r = 0.637 * P.R, S = at.strip, bend = 1 - roll;
    const ringStep = (TAU * r) / N, gapEvery = 6, chunkGap = Math.min(14, S.w * 0.012);
    const colW = (S.w - chunkGap * (N / gapEvery - 1)) / N;
    const topX = mix(P.x, S.x + S.w / 2, roll), topY = mix(P.y - r, S.y, roll);
    const rowH = mix(0.049 * P.R, S.row, roll);
    const cellW = mix(0.05 * P.R, colW * 0.78, roll), cellH = mix(0.04 * P.R, S.row * 0.84, roll);
    const curve = bend / r;
    const warm = clamp((motor.temp - AMBIENT) / 80);
    const slide = calm.matches ? 0 : slice;

    if (!hot) { c.lineWidth = 1; }
    for (let i = 0; i < N; i++) {
      const along = mix((i - (N - 1) / 2) * ringStep, (i - (N - 1) / 2) * colW + (Math.floor(i / gapEvery) - (N / gapEvery - 1) / 2) * chunkGap, roll);
      const a = along * curve;
      const bx = curve > 1e-5 ? Math.sin(a) / curve : along, by = curve > 1e-5 ? (1 - Math.cos(a)) / curve : 0;
      const h = history[i], hn = history[i + 1];
      const theta = ((i + 0.5) / N) * TAU;
      const pulse = 0.5 + 0.5 * Math.cos(theta * 2 - t * 2.6); // the field that turns the rotor
      const age = i / (N - 1);
      for (let j = 0; j < 4; j++) {
        const o = (1.5 - j) * rowH;
        let x = topX + bx + Math.sin(a) * o, y = topY + by - Math.cos(a) * o, w = cellW, ht = cellH, ang = a, vis = k;
        const v = norm[ROWS[j]](mix(h[ROWS[j]], hn[ROWS[j]], slide));
        let temp = mix(0.6 + warm * 0.22 + pulse * (0.16 + warm * 0.1), (0.12 + v * 0.98) * mix(0.3, 1, age * age), roll);
        if (trend > 0) {
          const tx = at.chart.x + at.chart.w * NOW * ((i + 1 - slide) / N), ty = chartY(mix(h.temp, hn.temp, slide));
          x = mix(x, tx, trend); y = mix(y, ty, trend);
          w = mix(w, 5, trend); ht = mix(ht, 5, trend);
          if (j === 1) temp = mix(temp, 0.75 + 0.25 * age, trend); else { vis *= 1 - ramp(0.25, 0.8, trend); }
        }
        if (vis < 0.01) continue;
        const cs = Math.cos(ang), sn = Math.sin(ang);
        c.save(); c.transform(cs, sn, -sn, cs, x, y);
        if (hot) { c.fillStyle = grey(temp * vis); c.fillRect(-w / 2, -ht / 2, w, ht); }
        else { c.strokeStyle = `rgba(255,246,228,${vis * mix(0.5, 0.2 + 0.35 * age, roll)})`; c.strokeRect(-w / 2, -ht / 2, w, ht); }
        c.restore();
      }
    }

    if (!hot && roll > 0.85 && trend < 0.6) {
      const a = k * ramp(0.85, 1, roll) * (1 - ramp(0, 0.4, trend));
      const size = at.small;
      c.font = `500 ${size}px ${TEXT}`; c.fillStyle = `rgba(255,250,238,${a * 0.92})`; c.textBaseline = 'alphabetic';
      const y1 = S.y + S.row * 2 + size + 8;
      c.textAlign = 'left'; c.fillText('Older', S.x, y1);
      c.textAlign = 'right'; c.fillText('Now', S.x + S.w, y1);
      c.textAlign = 'left';
      NAMES.forEach((name, j) => {
        const y = S.y - (1.5 - j) * S.row + 5;
        if (!S.aside) { c.fillStyle = `rgba(7,6,26,${a * 0.7})`; c.fillRect(S.x + 3, y - 14, c.measureText(name).width + 12, 20); c.fillStyle = `rgba(255,250,238,${a})`; }
        c.fillText(name, S.x + (S.aside ? -S.aside : 9), y);
      });
    }
  }

  function drawChart(c, hot, k) {
    if (k < 0.01) return;
    const C = at.chart, nowX = C.x + C.w * NOW, end = settles(motor.load), span = 30, ahead = C.w * (1 - NOW);
    const later = (s) => end + (motor.temp - end) * Math.exp(-s / LAG);
    const slide = calm.matches ? 0 : slice;
    const past = new Path2D(), soon = new Path2D();
    for (let i = 0; i < N; i++) {
      const x = C.x + C.w * NOW * ((i + 1 - slide) / N), y = chartY(mix(history[i].temp, history[i + 1].temp, slide));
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

  // What the four sensors on the motor report, written beside the part they sit on.
  function drawReadings(c, P, k) {
    if (k < 0.01) return;
    const { big, small } = at, out = wide ? 0.86 : 0.9;
    const list = [
      ['Winding', `${motor.temp.toFixed(0)} °C`, [0.46, -0.46], [out, -0.93], 'left'],
      ['Current', `${motor.amps.toFixed(1)} A`, [-0.18, -1.16], [-out, -0.93], 'right'],
      ['Vibration', `${motor.vib.toFixed(1)} mm/s`, [-0.13, 0.12], [-out, 0.86], 'right'],
      ['Load', `${Math.round(motor.load * 100)}%`, [0.08, 0.06], [out, 0.86], 'left'],
    ];
    c.save(); c.textBaseline = 'alphabetic';
    for (const [name, value, from, to, align] of list) {
      const side = align === 'left' ? 1 : -1;
      let x = P.x + to[0] * P.R; const y = P.y + to[1] * P.R;
      c.font = `400 ${big}px ${DISPLAY}`;
      const room = Math.max(c.measureText(value).width, small * 4.4) + 16;
      x = side > 0 ? Math.min(x, vw - room) : Math.max(x, room);
      c.strokeStyle = `rgba(255,250,238,${0.75 * k})`; c.lineWidth = 1;
      c.beginPath(); c.arc(P.x + from[0] * P.R, P.y + from[1] * P.R, 4, 0, TAU);
      c.moveTo(P.x + from[0] * P.R + side * 4, P.y + from[1] * P.R); c.lineTo(x - side * 22, y - big * 0.3); c.lineTo(x - side * 8, y - big * 0.3); c.stroke();
      c.textAlign = align; c.fillStyle = `rgba(255,250,238,${k})`;
      c.font = `400 ${big}px ${DISPLAY}`; c.fillText(value, x, y);
      c.font = `500 ${small}px ${TEXT}`; c.fillText(name, x, y + small + 6);
    }
    c.restore();
  }

  // ---------------------------------------------------------------- picture 4: one app, three screens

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

  // ---------------------------------------------------------------- pictures 5 and 6: a hand, scanned, then waving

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
      c.lineWidth = 0.07; c.strokeStyle = grey((warm + veined) * k); c.stroke(veins);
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

  // ---------------------------------------------------------------- the visitor: scroll, pointer, controls

  const beats = Object.fromEntries(['top', 'work', 'store', 'predict', 'platform', 'sync', 'palm', 'experience', 'contact'].map((id) => [id, { el: $(id), enter: 0, hold: 0, top: 0 }]));
  const copies = [...document.querySelectorAll('.beat')].flatMap((el) => [...el.querySelectorAll('h1, .copy')].map((copy) => ({ el, copy })));
  let scrollY0 = scrollY, covered = false;

  function readScroll() {
    for (const b of Object.values(beats)) {
      const r = b.el.getBoundingClientRect();
      b.top = r.top; b.bottom = r.bottom;
      b.enter = clamp(1 - r.top / frameH);
      b.hold = r.height > frameH + 2 ? clamp(-r.top / (r.height - frameH)) : b.enter;
    }
    covered = beats.experience.top <= 0 && beats.contact.top >= vh;
  }

  let lift;
  const pointer = { x: -999, y: -999, px: 0, py: 0, on: false, free: false, still: 0, touch: false };
  addEventListener('pointermove', (e) => {
    if (!pointer.on) { pointer.px = e.clientX; pointer.py = e.clientY; }
    pointer.x = e.clientX; pointer.y = e.clientY; pointer.on = true; pointer.touch = e.pointerType !== 'mouse';
    pointer.free = !e.target.closest?.('.copy, .bar, .paper, a, button, input');
    pointer.still = 0;
  }, { passive: true });
  addEventListener('pointerdown', (e) => {
    pointer.x = pointer.px = e.clientX; pointer.y = pointer.py = e.clientY; pointer.on = true; pointer.still = 0;
    pointer.touch = e.pointerType !== 'mouse'; clearTimeout(lift);
    pointer.free = !e.target.closest?.('.copy, .bar, .paper, a, button, input');
    if (!calm.matches && live) press(e.clientX, e.clientY, wide ? 60 : 44, 0.62, 0.9);
  }, { passive: true });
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

  function trail() {
    if (!pointer.on || pointer.touch) return;
    const dx = pointer.x - pointer.px, dy = pointer.y - pointer.py, d = Math.hypot(dx, dy), n = Math.min(24, Math.ceil(d / 14) || 1);
    pointer.still += 1;
    if (d > 0.5 || pointer.still < 90) for (let i = 1; i <= n; i++) press(pointer.px + (dx * i) / n, pointer.py + (dy * i) / n, 40, 0.5, 0.22);
    pointer.px = pointer.x; pointer.py = pointer.y;
  }

  let refresh = () => {}; // only needed with reduced motion, where nothing redraws by itself
  const sliders = [...document.querySelectorAll('input[data-load]')];
  const setLoad = (v) => {
    motor.load = v;
    for (const s of sliders) {
      s.value = Math.round(v * 100);
      const text = `${Math.round(v * 100)}%`;
      s.setAttribute('aria-valuetext', text);
      s.closest('.load').querySelector('output').textContent = text;
    }
  };
  for (const s of sliders) {
    s.addEventListener('input', () => { motor.touched = true; setLoad(s.value / 100); refresh(); });
  }
  setLoad(motor.load);

  const verdict = $('verdict');
  let said = '';
  function report() {
    const left = timeLeft(), end = settles(motor.load), over = motor.temp >= LIMIT;
    const text = end <= LIMIT ? `${over ? 'Cooling' : 'Steady'}. It settles at ${Math.round(end)} °C.` : left > 0 ? 'Overloaded. Bring it down in time.' : 'Over the limit. Bring it down.';
    if (text !== said) { said = text; verdict.textContent = text; }
  }

  // ---------------------------------------------------------------- what is on stage right now

  const soft = { u: 0, form: 0, together: 0 };
  let struck = 0; // the name starts white-hot and cools
  const words = [...document.querySelectorAll('h1 span')];

  function paint(c, hot, t) {
    const b = beats, u = soft.u;
    const room = u < 1 ? mix(1, at.motor.k, ramp(0, 1, u)) : u < 2 ? mix(at.motor.k, at.strip.k, ramp(1, 2, u)) : mix(at.strip.k, at.chart.k, ramp(2, 3, u));
    const motorOn = room * (1 - ramp(0.1, 0.5, b.platform.enter));
    if (motorOn > 0) {
      const toStep = ramp(0, 1, u), roll = ramp(1.05, 1.95, u), trend = ramp(2.05, 2.95, u);
      const P = { x: mix(at.hero.x, at.motor.x, toStep), y: mix(at.hero.y, at.motor.y, toStep), R: mix(at.hero.R, at.motor.R, toStep) };
      drawMotor(c, hot, P, motorOn * (1 - ramp(0, 0.45, roll)), t);
      drawChart(c, hot, motorOn * ramp(0.55, 1, trend));
      drawWindings(c, hot, P, motorOn, roll, trend, t);
      if (!hot) drawReadings(c, P, motorOn * ramp(0.75, 1, u) * (1 - ramp(1, 1.25, u)));
    }
    if (hot) drawName(c);
    const screensOn = ramp(0.4, 0.95, b.platform.enter) * (1 - ramp(0.05, 0.45, b.palm.enter));
    drawScreens(c, hot, screensOn * mix(at.device.k, at.trio.k, soft.together), soft.form, soft.together, t);

    const palmOn = at.palm.k * ramp(0.35, 0.95, b.palm.enter) * (1 - ramp(0.1, 0.6, b.experience.enter));
    if (palmOn > 0) {
      const P = at.palm, cycle = (t * 0.24) % 1.25;
      const probe = pointer.on && Math.abs(pointer.x - P.x) < P.s * 2.2 ? { x: (pointer.x - P.x) / P.s, y: (pointer.y - P.y) / P.s } : null;
      drawHand(c, hot, P, palmOn, calm.matches ? { warm: 0.4, veined: 0.3, lines: 0.5, probe } : { scan: cycle < 1 ? cycle : -1, warm: 0.44, probe });
    }
    const waveOn = at.wave.k * ramp(0.35, 0.95, b.contact.enter);
    if (waveOn > 0) {
      const beat = t % 4.6, swing = calm.matches ? 0 : Math.sin(beat * 7.2) * 0.24 * ramp(0, 0.4, beat) * (1 - ramp(2.4, 3.2, beat));
      drawHand(c, hot, at.wave, waveOn, { tilt: swing + 0.04, warm: 0.58, veined: 0.05 });
    }
  }

  // The name is real text in the page. Here it only gives off heat.
  function drawName(c) {
    if (beats.top.bottom < 0) return;
    const strength = mix(0.3, 0.92, struck) * (words[0].parentNode.style.opacity || 1);
    for (const w of words) {
      const r = w.getBoundingClientRect(), size = parseFloat(getComputedStyle(w).fontSize);
      c.font = `400 ${size}px ${DISPLAY}`; c.textAlign = 'left'; c.textBaseline = 'alphabetic';
      const m = c.measureText('H'), rise = m.fontBoundingBoxAscent ?? size * 0.95, drop = m.fontBoundingBoxDescent ?? size * 0.25;
      const up = (r.height - rise - drop) / 2 + rise;
      if ('letterSpacing' in c) c.letterSpacing = getComputedStyle(w).letterSpacing;
      c.fillStyle = grey(strength); c.fillText(w.textContent.toUpperCase(), r.left, r.top + up);
      if ('letterSpacing' in c) c.letterSpacing = '0px';
    }
  }

  // ---------------------------------------------------------------- heat

  function readSource(t) {
    source.setTransform(1, 0, 0, 1, 0, 0);
    source.fillStyle = '#000'; source.fillRect(0, 0, gw, gh);
    source.setTransform(gw / vw, 0, 0, gh / vh, 0, 0);
    paint(source, true, t);
    return source.getImageData(0, 0, gw, gh).data;
  }

  let owed = 0, peak = 1;
  function advance(dt, target) {
    owed = Math.min(5, owed + dt * 60);
    const due = owed >= 1;
    for (; owed >= 1; owed--) { trail(); simulate(target); }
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

  function develop(t) {
    // each scene is seen through its own palette; the change travels up the screen with the section edge
    const cuts = [[-1e9, luts.iron], [beats.platform.top, luts.ice], [beats.palm.top, luts.infra], [beats.contact.top, luts.iron]];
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
    const p = beats.experience;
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
    // spot reading under the mouse
    if (pointer.on && pointer.free && !pointer.touch && !calm.matches) {
      const i = clamp(Math.round((pointer.y / vh) * gh), 0, gh - 1) * gw + clamp(Math.round((pointer.x / vw) * gw), 0, gw - 1);
      const x = pointer.x, y = pointer.y;
      edge.strokeStyle = 'rgba(255,250,238,.9)'; edge.lineWidth = 1.2; edge.beginPath();
      for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { edge.moveTo(x + a * 7, y + b * 7); edge.lineTo(x + a * 16, y + b * 16); }
      edge.stroke();
      edge.font = `500 15px ${TEXT}`; edge.fillStyle = 'rgba(255,250,238,.95)'; edge.textAlign = x > vw - 90 ? 'right' : 'left'; edge.textBaseline = 'alphabetic';
      edge.fillText(`${(22 + field[i] * 86).toFixed(1)} °C`, x + (x > vw - 90 ? -20 : 20), y - 12);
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
    const target = cut(b.work.enter + b.store.enter + b.predict.enter);
    const catchUp = calm.matches ? 1 : 1 - Math.exp(-dt * 9);
    soft.u += (target - soft.u) * catchUp;
    soft.form += ((calm.matches ? 0 : ramp(0.08, 0.42, b.platform.hold) + ramp(0.55, 0.9, b.platform.hold)) - soft.form) * catchUp;
    soft.together += (cut(ramp(0.2, 0.95, b.sync.enter)) - soft.together) * catchUp;
    if (!motor.touched) setLoadQuietly(b.predict.enter > 0.6 && b.platform.enter < 0.9 ? 1.16 : 0.6);
    if (calm.matches) pose();
    root.classList.toggle('at-top', b.top.bottom > frameH * 0.5);
    root.classList.toggle('on-paper', b.experience.top < 32 && b.contact.top > 32);
    fadeCopy();
    if (b.predict.top < vh && b.predict.bottom > 0) report();
    if (covered) { // only the visitor's own warmth is left to draw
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
      runMotor(dt, t, scrolled);
      struck *= Math.exp(-dt * 0.9);
      if (soft.together > 0.9 && t - pulseAt > 3) { pulseAt = t; pulses++; }
      if (pulses && t - pulseAt > 1.1) { pulses = 0; beatsData.shift(); beatsData.push(0.4 + Math.random() * 0.5); }
      fresh = advance(dt, readSource(t));
    }
    if (fresh || stale) { print(); develop(t); stale = false; }
    drawEdges(calm.matches ? 1 : t);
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
    // open on a motor that is already warm, with the name still glowing
    struck = 1;
    soft.u = beats.work.enter + beats.store.enter + beats.predict.enter;
    if (live) { const warm = readSource(0); for (let i = 0; i < 24; i++) simulate(warm); }
    let seen = `${stage.clientWidth}x${stage.clientHeight}`;
    new ResizeObserver(() => { const s = `${stage.clientWidth}x${stage.clientHeight}`; if (s !== seen) { seen = s; resize(); draw(0, last / 1000); } }).observe(stage);
    requestAnimationFrame(loop);
  }
  calm.addEventListener('change', () => location.reload());

  const ready = document.fonts?.ready ?? Promise.resolve();
  Promise.race([ready, new Promise((r) => setTimeout(r, 1200))]).then(start);
  ready.then(() => { if (vw && live) { place(); refresh(); } }); // the words move once their typeface arrives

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
