/* Sky Islands game page. Python owns the save file and the rules; this file
   draws the world and sends build/remove/unlock requests back over pycmd. */
(function () {
"use strict";

const HW = 32, HH = 16, DIRT = 14;           // tile half-width / half-height
const REDUCED = !!(window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches);
const $ = (id) => document.getElementById(id);

// ------------------------------------------------------------------ utils
function mulberry(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hash(a, b, c) { return mulberry((a * 73856093) ^ (b * 19349663) ^ ((c || 0) * 83492791))(); }
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function lerp(a, b, t) { return a + (b - a) * t; }
function hexRgb(h) { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
function mix(a, b, t) {
  const A = hexRgb(a), B = hexRgb(b);
  return "rgb(" + A.map((v, i) => Math.round(lerp(v, B[i], t))).join(",") + ")";
}
function poly(ctx, pts, fill, stroke, lw) {
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k][0], pts[k][1]);
  ctx.closePath();
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw || 1; ctx.stroke(); }
}
function ellipse(ctx, x, y, rx, ry, fill) {
  ctx.beginPath(); ctx.ellipse(x, y, Math.max(0.1, rx), Math.max(0.1, ry), 0, 0, Math.PI * 2);
  ctx.fillStyle = fill; ctx.fill();
}
function fmt(n) { return Math.max(0, Math.floor(n || 0)).toLocaleString(); }
function ago(ts) {
  if (!ts) return "a while ago";
  const s = Math.max(0, Date.now() / 1000 - ts);
  if (s < 90) return "just now";
  const m = Math.round(s / 60); if (m < 60) return m + " minute" + (m === 1 ? "" : "s") + " ago";
  const h = Math.round(m / 60); if (h < 36) return h + " hour" + (h === 1 ? "" : "s") + " ago";
  const d = Math.round(h / 24); return d + " day" + (d === 1 ? "" : "s") + " ago";
}

// ----------------------------------------------------------------- bridge
function call(cmd, payload) {
  return new Promise((resolve) => {
    const msg = "sky:" + cmd + (payload === undefined ? "" : ":" + JSON.stringify(payload));
    if (typeof window.pycmd !== "function") { resolve(null); return; }
    window.pycmd(msg, (r) => {
      if (r == null) { resolve(null); return; }
      try { resolve(typeof r === "string" ? JSON.parse(r) : r); } catch (e) { resolve(null); }
    });
  });
}

// ------------------------------------------------------------------ state
const S = {
  rules: null, mine: null, friend: null, settings: {}, sync: {},
  view: "mine", tool: null, hoverTile: null, hoverBuilding: null,
  cam: { x: 0, y: 0, zoom: 1 }, camTo: null,
  W: 0, H: 0, dpr: 1, t: 0, last: 0,
  geo: {}, mouse: null, confirmFor: null,
};

// --------------------------------------------------------------- geometry
// Tile (i,j): i runs toward the lower right, j toward the lower left.
function buildGeometry(isl) {
  const shape = isl.shape, n = Math.max(shape.length, ...shape.map((r) => r.length));
  const has = (i, j) => i >= 0 && i < shape.length && j >= 0 && j < shape[i].length && shape[i][j] === "#";
  const tiles = [];
  for (let i = 0; i < shape.length; i++)
    for (let j = 0; j < shape[i].length; j++)
      if (has(i, j)) tiles.push({ i, j, x: (i - j) * HW, y: (i + j - (n - 1)) * HH });
  tiles.sort((a, b) => (a.i + a.j) - (b.i + b.j));

  const segs = [];
  let minX = Infinity, maxX = -Infinity;
  tiles.forEach((t) => {
    t.right = !has(t.i + 1, t.j);
    t.left = !has(t.i, t.j + 1);
    if (t.right) segs.push([t.x, t.y + HH + DIRT, t.x + HW, t.y + DIRT]);
    if (t.left) segs.push([t.x - HW, t.y + DIRT, t.x, t.y + HH + DIRT]);
    minX = Math.min(minX, t.x - HW); maxX = Math.max(maxX, t.x + HW);
  });

  // Lower outline of the dirt layer, sampled left to right.
  const step = 6, sil = [];
  for (let x = minX; x <= maxX + 0.01; x += step) {
    let y = -Infinity;
    segs.forEach(([x1, y1, x2, y2]) => {
      if (x >= x1 - 0.01 && x <= x2 + 0.01) y = Math.max(y, y1 + (y2 - y1) * ((x - x1) / (x2 - x1 || 1)));
    });
    if (y > -Infinity) sil.push([x, y]);
  }

  // Rocky underside hanging below the outline.
  const r = mulberry(isl.id * 7919 + 17);
  const span = maxX - minX, cx = (minX + maxX) / 2 + (r() - 0.5) * span * 0.12;
  const depth = 30 + n * 21;
  const bottom = sil.map(([x, y]) => {
    const u = clamp((x - cx) / (span / 2), -1, 1);
    const fall = Math.pow(Math.max(0, 1 - u * u), 0.6) * (1 - 0.35 * Math.abs(u));
    const jag = 0.82 + r() * 0.3 + (r() < 0.12 ? 0.25 : 0);
    return [x, y + depth * fall * jag];
  });
  bottom[0][1] = sil[0][1]; bottom[bottom.length - 1][1] = sil[sil.length - 1][1];
  const under = sil.map(([x, y]) => [x, y - 2]).concat(bottom.slice().reverse());

  const vines = [];
  for (let k = 0; k < 4 + n; k++) {
    const p = sil[Math.floor(r() * sil.length)];
    vines.push({ x: p[0], y: p[1] - 1, len: 12 + r() * 30, ph: r() * 6 });
  }
  const gems = [];
  for (let k = 0; k < 2 + Math.floor(n / 2); k++) {
    const idx = 2 + Math.floor(r() * (sil.length - 4));
    const s = sil[idx], b = bottom[idx];
    gems.push({ x: s[0], y: lerp(s[1], b[1], 0.3 + r() * 0.4), s: 2 + r() * 2.5 });
  }
  const tops = tiles.map((t) => {
    const k = hash(t.i, t.j, isl.id);
    return ["#93cf7b", "#8bc872", "#9bd583", "#86c36d"][Math.floor(k * 4)];
  });
  const tileMap = {};
  tiles.forEach((t) => { tileMap[t.i + "," + t.j] = t; });
  return { n, tiles, tops, sil, bottom, under, vines, gems, minX, maxX, depth, tileMap,
    hw: n * HW, hh: n * HH, maxY: Math.max(...bottom.map((p) => p[1])) };
}

function bob(id) { return REDUCED ? 0 : Math.sin(S.t * 0.55 + id * 1.7) * 4; }

function drawIslandBase(ctx, isl, g, ghost) {
  const ox = isl.x, oy = isl.y + bob(isl.id);
  if (!ghost) {
    ctx.save(); ctx.translate(ox, oy); drawIslandLocal(ctx, isl, g, false); ctx.restore();
    return;
  }
  // Draw the locked island once into its own canvas, then fade it as a whole,
  // so overlapping shapes don't show through each other.
  const sc = S.cam.zoom * S.dpr, key = Math.round(sc * 10);
  if (!g.ghost || g.ghost.key !== key) {
    const x0 = g.minX - 12, x1 = g.maxX + 12, y0 = -g.hh - 12, y1 = g.maxY + 50;
    const c = document.createElement("canvas");
    c.width = Math.ceil((x1 - x0) * sc); c.height = Math.ceil((y1 - y0) * sc);
    const cx = c.getContext("2d");
    cx.setTransform(sc, 0, 0, sc, -x0 * sc, -y0 * sc);
    drawIslandLocal(cx, isl, g, true);
    g.ghost = { key, c, x0, y0, w: x1 - x0, h: y1 - y0 };
  }
  const gh = g.ghost;
  ctx.save();
  ctx.globalAlpha = 0.42;
  ctx.filter = "saturate(0.35) brightness(1.08)";
  ctx.drawImage(gh.c, ox + gh.x0, oy + gh.y0, gh.w, gh.h);
  ctx.restore();
}

function drawIslandLocal(ctx, isl, g, ghost) {
  ctx.save();

  // underside
  const topY = Math.min(...g.sil.map((p) => p[1]));
  const grad = ctx.createLinearGradient(0, topY, 0, g.maxY);
  grad.addColorStop(0, "#a8917c");
  grad.addColorStop(0.3, "#93808a");
  grad.addColorStop(1, "#5e5a80");
  poly(ctx, g.under, grad);
  ctx.save();
  ctx.beginPath(); g.under.forEach((p, k) => (k ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); ctx.closePath();
  ctx.clip();
  const side = ctx.createLinearGradient(g.minX, 0, g.maxX, 0);
  side.addColorStop(0, "rgba(255,255,255,0.10)");
  side.addColorStop(0.55, "rgba(255,255,255,0)");
  side.addColorStop(1, "rgba(40,30,80,0.28)");
  ctx.fillStyle = side; ctx.fillRect(g.minX, topY, g.maxX - g.minX, g.maxY - topY + 4);
  for (let s = 1; s <= 3; s++) {
    ctx.beginPath();
    g.sil.forEach(([x, y], k) => {
      const yy = y + s * 13 + Math.sin(x * 0.05 + s) * 3;
      k ? ctx.lineTo(x, yy) : ctx.moveTo(x, yy);
    });
    ctx.strokeStyle = s % 2 ? "rgba(255,240,230,0.14)" : "rgba(50,35,80,0.16)";
    ctx.lineWidth = 2; ctx.stroke();
  }
  g.gems.forEach((gm) => {
    const pulse = 0.6 + 0.4 * Math.sin(S.t * 1.6 + gm.x);
    ctx.fillStyle = "rgba(200,180,255," + (0.25 * pulse) + ")";
    ctx.beginPath(); ctx.arc(gm.x, gm.y, gm.s * 3, 0, 7); ctx.fill();
    poly(ctx, [[gm.x, gm.y - gm.s * 1.8], [gm.x + gm.s, gm.y], [gm.x, gm.y + gm.s * 1.2], [gm.x - gm.s, gm.y]], "#cdbcff");
    light(ctx, gm.x, gm.y, gm.s * 7, "190,170,255", 0.8);
  });
  ctx.restore();

  // vines
  ctx.lineCap = "round";
  g.vines.forEach((v) => {
    ctx.beginPath(); ctx.moveTo(v.x, v.y);
    const sway = REDUCED ? 0 : Math.sin(S.t * 0.8 + v.ph) * 2.5;
    ctx.quadraticCurveTo(v.x + sway, v.y + v.len * 0.6, v.x + sway * 1.6, v.y + v.len);
    ctx.strokeStyle = "#5f9a5a"; ctx.lineWidth = 1.6; ctx.stroke();
    ellipse(ctx, v.x + sway * 1.6, v.y + v.len, 1.8, 2.4, "#79b56c");
  });

  // tiles: side faces then tops, back to front
  g.tiles.forEach((t, k) => {
    const { x, y } = t;
    if (t.left) {
      poly(ctx, [[x - HW, y], [x, y + HH], [x, y + HH + DIRT], [x - HW, y + DIRT]], "#a97f57");
      poly(ctx, [[x - HW, y], [x, y + HH], [x, y + HH + 4], [x - HW, y + 4]], "#6ea95b");
    }
    if (t.right) {
      poly(ctx, [[x, y + HH], [x + HW, y], [x + HW, y + DIRT], [x, y + HH + DIRT]], "#8c6646");
      poly(ctx, [[x, y + HH], [x + HW, y], [x + HW, y + 4], [x, y + HH + 4]], "#5e954f");
    }
    poly(ctx, [[x, y - HH], [x + HW, y], [x, y + HH], [x - HW, y]], g.tops[k], "rgba(255,255,255,0.10)", 1);
    // a few blades of grass for texture
    const r = mulberry(t.i * 31 + t.j * 7 + isl.id * 101);
    ctx.strokeStyle = "rgba(60,120,60,0.35)"; ctx.lineWidth = 1;
    for (let q = 0; q < 3; q++) {
      const gx = x + (r() - 0.5) * 34, gy = y + (r() - 0.5) * 14;
      ctx.beginPath(); ctx.moveTo(gx, gy); ctx.lineTo(gx - 1, gy - 3); ctx.moveTo(gx + 1.5, gy); ctx.lineTo(gx + 2, gy - 2.5); ctx.stroke();
    }
  });

  if (ghost) {
    ctx.setLineDash([5, 6]);
    ctx.strokeStyle = "rgba(255,255,255,0.9)"; ctx.lineWidth = 1.5;
    g.tiles.forEach((t) => {
      const { x, y } = t;
      ctx.beginPath();
      if (!g.tileMap[(t.i - 1) + "," + t.j]) { ctx.moveTo(x - HW, y); ctx.lineTo(x, y - HH); }
      if (!g.tileMap[t.i + "," + (t.j - 1)]) { ctx.moveTo(x, y - HH); ctx.lineTo(x + HW, y); }
      if (t.right) { ctx.moveTo(x + HW, y); ctx.lineTo(x, y + HH); }
      if (t.left) { ctx.moveTo(x, y + HH); ctx.lineTo(x - HW, y); }
      ctx.stroke();
    });
    ctx.setLineDash([]);
  }
  ctx.restore();
}

function tileHighlight(ctx, isl, t, color) {
  const oy = isl.y + bob(isl.id);
  const x = isl.x + t.x, y = oy + t.y;
  poly(ctx, [[x, y - HH], [x + HW, y], [x, y + HH], [x - HW, y]], color, "rgba(255,255,255,0.95)", 1.5);
}

// Point on an island's top diamond edge, facing a target point.
function edgePoint(isl, g, tx, ty) {
  const cy = isl.y + bob(isl.id);
  const dx = tx - isl.x, dy = ty - cy;
  const k = 1 / (Math.abs(dx) / g.hw + Math.abs(dy) / g.hh || 1);
  return [isl.x + dx * k * 0.86, cy + dy * k * 0.86];
}

function drawBridge(ctx, A, gA, B, gB, ghost) {
  const a = edgePoint(A, gA, B.x, B.y), b = edgePoint(B, gB, A.x, A.y);
  const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
  const sag = len * 0.1;
  const px = -dy / len, py = (dx / len) * 0.5;      // flattened perpendicular
  const at = (s) => {
    const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2 + sag;
    const u = 1 - s;
    return [u * u * a[0] + 2 * u * s * mx + s * s * b[0], u * u * a[1] + 2 * u * s * my + s * s * b[1]];
  };
  ctx.save();
  if (ghost) { ctx.globalAlpha = 0.45; ctx.setLineDash([4, 6]); }
  ctx.lineCap = "round";
  const N = Math.max(6, Math.floor(len / 9));
  if (!ghost) {
    for (let k = 0; k <= N; k++) {
      const p = at(k / N);
      ctx.beginPath(); ctx.moveTo(p[0] - px * 6, p[1] - py * 6); ctx.lineTo(p[0] + px * 6, p[1] + py * 6);
      ctx.strokeStyle = k % 3 ? "#c29466" : "#b0825a"; ctx.lineWidth = 4; ctx.stroke();
    }
  }
  [-1, 1].forEach((side) => {
    ctx.beginPath();
    for (let k = 0; k <= 24; k++) {
      const p = at(k / 24), lift = 9 - Math.sin((k / 24) * Math.PI) * 2;
      const x = p[0] + px * 7 * side, y = p[1] + py * 7 * side - lift;
      k ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    }
    ctx.strokeStyle = ghost ? "rgba(255,255,255,0.9)" : "#7a5a44"; ctx.lineWidth = 1.3; ctx.stroke();
    if (!ghost) {
      for (let k = 0; k <= N; k += 3) {
        const p = at(k / N);
        ctx.beginPath(); ctx.moveTo(p[0] + px * 7 * side, p[1] + py * 7 * side);
        ctx.lineTo(p[0] + px * 7 * side, p[1] + py * 7 * side - 8);
        ctx.strokeStyle = "rgba(122,90,68,0.7)"; ctx.lineWidth = 1; ctx.stroke();
      }
      [a, b].forEach((e) => {
        ctx.beginPath(); ctx.moveTo(e[0] + px * 7 * side, e[1] + py * 7 * side + 2);
        ctx.lineTo(e[0] + px * 7 * side, e[1] + py * 7 * side - 11);
        ctx.strokeStyle = "#6b4a3a"; ctx.lineWidth = 2.6; ctx.stroke();
      });
    }
  });
  ctx.restore();
}

// -------------------------------------------------------------------- sky
const SKY = { clouds: [], sprites: [], far: [], motes: [], birds: null, nextBirds: 6 };

function makeCloudSprite(seed, w, h, tint) {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const x = c.getContext("2d"), r = mulberry(seed);
  const puffs = 7 + Math.floor(r() * 5);
  for (let k = 0; k < puffs; k++) {
    const px = w * (0.18 + r() * 0.64), py = h * (0.45 + r() * 0.25);
    const rad = h * (0.22 + r() * 0.2) * (1 - Math.abs(px / w - 0.5));
    const g = x.createRadialGradient(px, py - rad * 0.3, rad * 0.1, px, py, rad * 1.6);
    g.addColorStop(0, "rgba(255,255,255,0.95)");
    g.addColorStop(0.55, "rgba(255,255,255,0.75)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    x.fillStyle = g; x.beginPath(); x.arc(px, py, rad * 1.6, 0, 7); x.fill();
  }
  x.globalCompositeOperation = "source-atop";
  const shade = x.createLinearGradient(0, h * 0.35, 0, h);
  shade.addColorStop(0, "rgba(255,255,255,0)");
  shade.addColorStop(1, tint);
  x.fillStyle = shade; x.fillRect(0, 0, w, h);
  return c;
}

function initSky() {
  for (let k = 0; k < 6; k++) SKY.sprites.push(makeCloudSprite(100 + k * 13, 360, 170, "rgba(170,190,230,0.55)"));
  const r = mulberry(4242);
  // layers: p = parallax, y = layer-space y, s = scale, a = alpha
  for (let k = 0; k < 9; k++) SKY.clouds.push({ layer: "back", p: 0.25, x: r() * 2600, y: -260 + r() * 380, s: 0.45 + r() * 0.4, a: 0.75, v: 4 + r() * 5, sp: k % 6 });
  for (let k = 0; k < 18; k++) SKY.clouds.push({ layer: "sea", p: 0.8, x: k * 150 + r() * 60, y: 560 + r() * 60 + (k % 2) * 30, s: 0.9 + r() * 0.5, a: 0.95, v: 2, sp: (k * 5) % 6 });
  for (let k = 0; k < 4; k++) SKY.clouds.push({ layer: "front", p: 1.35, x: r() * 3000, y: -300 + r() * 900, s: 1.3 + r() * 0.8, a: 0.32, v: 9 + r() * 6, sp: (k + 2) % 6 });
  for (let k = 0; k < 7; k++) SKY.far.push({ x: r() * 2200, y: -180 + r() * 300, s: 0.25 + r() * 0.35, ph: r() * 6 });
  for (let k = 0; k < 34; k++) SKY.motes.push({ x: r(), y: r(), s: 0.6 + r() * 1.4, v: 0.004 + r() * 0.01, ph: r() * 6 });
  SKY.stars = [];
  for (let k = 0; k < 110; k++) SKY.stars.push({ x: r(), y: Math.pow(r(), 1.4) * 0.78, s: 0.5 + r() * 1.1, a: 0.45 + r() * 0.55, ph: r() * 6 });
}

function layerPos(c, band) {
  const zf = 1 + (S.cam.zoom - 1) * c.p;
  let lx = c.x - S.cam.x * c.p;
  lx = ((lx % band) + band) % band - band / 2;
  return [S.W / 2 + lx * zf, S.H / 2 + (c.y - S.cam.y * c.p) * zf, zf];
}

function drawClouds(ctx, layer, dt) {
  const band = layer === "sea" ? 2700 : 2800;
  SKY.clouds.forEach((c) => {
    if (c.layer !== layer) return;
    if (!REDUCED) c.x += c.v * dt;
    const [sx, sy, zf] = layerPos(c, band);
    const img = cloudSprite(c.sp), w = img.width * c.s * zf, h = img.height * c.s * zf;
    if (sx + w / 2 < -50 || sx - w / 2 > S.W + 50 || sy + h / 2 < -50 || sy - h / 2 > S.H + 50) return;
    ctx.globalAlpha = c.a;
    ctx.drawImage(img, sx - w / 2, sy - h / 2, w, h);
  });
  ctx.globalAlpha = 1;
}

function drawSky(ctx, dt) {
  const W = S.W, H = S.H;
  const T = S.tod;
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, T.sky[0]);
  g.addColorStop(0.5, T.sky[1]);
  g.addColorStop(0.82, T.sky[2]);
  g.addColorStop(1, T.sky[3]);
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  drawCelestial(ctx);

  // distant islands: tiny, hazy, slow
  SKY.far.forEach((f) => {
    const [sx, sy0] = layerPos({ x: f.x, y: f.y, p: 0.12 }, 2200);
    const sy = sy0 + (REDUCED ? 0 : Math.sin(S.t * 0.3 + f.ph) * 3);
    const w = 70 * f.s;
    ctx.fillStyle = rgbaStr(T.far);
    ctx.beginPath();
    ctx.moveTo(sx - w, sy);
    ctx.bezierCurveTo(sx - w * 0.7, sy + w * 0.5, sx - w * 0.15, sy + w * 0.8, sx + w * 0.05, sy + w * 1.05);
    ctx.bezierCurveTo(sx + w * 0.25, sy + w * 0.7, sx + w * 0.75, sy + w * 0.45, sx + w, sy);
    ctx.closePath(); ctx.fill();
    ellipse(ctx, sx, sy, w, w * 0.32, rgbaStr([lerp(176, T.far[0], 0.5), lerp(206, T.far[1], 0.5), lerp(196, T.far[2], 0.5), T.far[3] + 0.06]));
  });

  drawClouds(ctx, "back", dt);

  // birds
  SKY.nextBirds -= dt;
  if (!SKY.birds && SKY.nextBirds <= 0 && !REDUCED && T.lights < 0.5) {
    SKY.birds = { x: W + 40, y: H * (0.15 + Math.random() * 0.3), n: 3 + Math.floor(Math.random() * 3), v: 26 + Math.random() * 12 };
  }
  if (SKY.birds) {
    const b = SKY.birds;
    b.x -= b.v * dt;
    ctx.strokeStyle = "rgba(70,82,118,0.55)"; ctx.lineWidth = 1.4; ctx.lineCap = "round";
    for (let k = 0; k < b.n; k++) {
      const bx = b.x + k * 18 + (k % 2) * 6, by = b.y + Math.abs(k - 1) * 7 + Math.sin(S.t * 1.3 + k) * 2;
      const flap = Math.sin(S.t * 7 + k * 1.3) * 3.5;
      ctx.beginPath();
      ctx.moveTo(bx - 6, by - flap); ctx.quadraticCurveTo(bx - 3, by - 2, bx, by);
      ctx.quadraticCurveTo(bx + 3, by - 2, bx + 6, by - flap); ctx.stroke();
    }
    if (b.x < -160) { SKY.birds = null; SKY.nextBirds = 20 + Math.random() * 25; }
  }
}

function drawMotes(ctx, dt) {
  const fire = S.tod ? S.tod.fire : 0;
  SKY.motes.forEach((m) => {
    if (!REDUCED) { m.y -= m.v * dt * (1 - fire * 0.7); if (m.y < -0.05) { m.y = 1.05; m.x = Math.random(); } }
    const a = 0.25 + 0.35 * Math.sin(S.t * 1.5 + m.ph);
    let x = m.x * S.W, y = m.y * S.H;
    if (fire > 0.05) {
      // fireflies drift and blink instead of rising like sparkles
      x += Math.sin(S.t * 0.7 + m.ph * 3) * 14 * fire; y += Math.cos(S.t * 0.5 + m.ph * 2) * 9 * fire;
      const blink = Math.max(0, Math.sin(S.t * 1.1 + m.ph * 5)) * fire;
      if (blink > 0.02) {
        const g = ctx.createRadialGradient(x, y, 0, x, y, 9);
        g.addColorStop(0, "rgba(255,238,150," + (0.55 * blink).toFixed(3) + ")"); g.addColorStop(1, "rgba(255,238,150,0)");
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, 9, 0, 7); ctx.fill();
        ctx.fillStyle = "rgba(255,248,200," + blink.toFixed(3) + ")"; ctx.beginPath(); ctx.arc(x, y, 1.3, 0, 7); ctx.fill();
      }
    }
    if (fire < 0.95) {
      ctx.fillStyle = "rgba(255,255,255," + Math.max(0, a * (1 - fire)).toFixed(3) + ")";
      ctx.beginPath(); ctx.arc(m.x * S.W, m.y * S.H, m.s, 0, 7); ctx.fill();
    }
  });
}

// ------------------------------------------------------------- time of day
// Seven moments blend into each other as the clock moves. Colors are rgb
// arrays so they can be mixed; alpha-bearing values carry a fourth number.
const rgb = (h) => hexRgb(h);
const PALETTES = {
  night:   { sky: ["#0f1838", "#1d2a57", "#33406f", "#4a4f7d"], tint: [24, 32, 84, 0.5], cloud: ["#27305e", 0.72],
             far: [70, 80, 132, 0.35], glow: [170, 190, 255, 0], disc: [255, 248, 224, 0], lights: 1, stars: 1, fire: 1, fade: "#141c3c" },
  dawn:    { sky: ["#2a3566", "#5b5a8f", "#c98aa6", "#f2b8a0"], tint: [70, 60, 124, 0.3], cloud: ["#c48fb0", 0.45],
             far: [140, 120, 172, 0.32], glow: [255, 190, 170, 0.35], disc: [255, 200, 160, 0.7], lights: 0.6, stars: 0.35, fire: 0.45, fade: "#5b5a8f" },
  sunrise: { sky: ["#6f9fd6", "#a9c3e6", "#f3c9b8", "#ffd9a8"], tint: [255, 170, 120, 0.12], cloud: ["#ffc8a8", 0.35],
             far: [150, 160, 212, 0.32], glow: [255, 220, 170, 0.65], disc: [255, 214, 150, 0.95], lights: 0.2, stars: 0, fire: 0, fade: "#eef4fb" },
  day:     { sky: ["#6fa3da", "#a9cdee", "#dcebf6", "#f6dbe3"], tint: [0, 0, 0, 0], cloud: ["#ffffff", 0],
             far: [150, 170, 214, 0.3], glow: [255, 246, 222, 0.75], disc: [255, 250, 232, 0.8], lights: 0, stars: 0, fire: 0, fade: "#eef4fb" },
  golden:  { sky: ["#6b98d0", "#b5c6e0", "#f2d1b0", "#ffc796"], tint: [255, 180, 110, 0.12], cloud: ["#ffd4a8", 0.3],
             far: [160, 150, 190, 0.32], glow: [255, 214, 160, 0.7], disc: [255, 220, 160, 0.95], lights: 0.12, stars: 0, fire: 0, fade: "#f6eadb" },
  sunset:  { sky: ["#3e4f8f", "#8a6fa6", "#e8908a", "#ffb070"], tint: [230, 110, 90, 0.2], cloud: ["#f09a9a", 0.5],
             far: [150, 110, 152, 0.35], glow: [255, 160, 110, 0.7], disc: [255, 170, 110, 1], lights: 0.4, stars: 0.05, fire: 0.2, fade: "#8a6fa6" },
  dusk:    { sky: ["#1c2550", "#3b3f78", "#7a5f8f", "#c0808a"], tint: [60, 50, 112, 0.38], cloud: ["#574d84", 0.62],
             far: [90, 90, 142, 0.35], glow: [220, 150, 170, 0.2], disc: [255, 160, 130, 0.35], lights: 0.85, stars: 0.6, fire: 0.8, fade: "#2a2f5c" },
};
const DEFAULT_TIMES = { dawn: "5:45", sunrise: "6:45", day: "8:00", golden: "18:00", sunset: "19:00", dusk: "20:00", night: "21:00" };

function parseClock(s, fallback) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || "").trim());
  return m ? clamp(+m[1], 0, 23) * 60 + clamp(+m[2], 0, 59) : fallback;
}
let TOD_KEYS = null, SUN_SPAN = null, MOON_SPAN = null;
function setupTimes(rules) {
  const cfg = (rules && rules.sky && rules.sky.times) || {};
  const t = {};
  Object.keys(DEFAULT_TIMES).forEach((k) => { t[k] = parseClock(cfg[k], parseClock(DEFAULT_TIMES[k], 0)); });
  TOD_KEYS = [[t.dawn - 60, "night"], [t.dawn, "dawn"], [t.sunrise, "sunrise"], [t.day, "day"], [t.golden - 90, "day"],
    [t.golden, "golden"], [t.sunset, "sunset"], [t.dusk, "dusk"], [t.night, "night"]].sort((a, b) => a[0] - b[0]);
  SUN_SPAN = [(t.dawn + t.sunrise) / 2, (t.sunset + t.dusk) / 2];
  MOON_SPAN = [t.dusk, t.sunrise + 1440];
}
setupTimes(null);

function clockMinutes() { const d = new Date(); return d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60; }
const smooth = (f) => f * f * (3 - 2 * f);
function mixArr(a, b, f) { return a.map((v, k) => lerp(v, b[k], f)); }
function rgbaStr(c, alphaScale) { return "rgba(" + Math.round(c[0]) + "," + Math.round(c[1]) + "," + Math.round(c[2]) + "," + (c[3] * (alphaScale == null ? 1 : alphaScale)).toFixed(3) + ")"; }
function hexStr(c) { return "#" + c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, "0")).join(""); }

function arcPos(m, span, wrap) {
  let mm = m;
  if (wrap && mm < span[0]) mm += 1440;
  const p = (mm - span[0]) / (span[1] - span[0]);
  if (p < -0.05 || p > 1.05) return null;
  const pc = clamp(p, 0, 1);
  return { x: 0.08 + 0.84 * pc, y: 0.4 - Math.sin(Math.PI * pc) * 0.33, vis: clamp(Math.min(p, 1 - p) * 8 + 0.2, 0, 1) };
}

function timeOfDay(minutes) {
  const day = S.rules && S.rules.sky && S.rules.sky.day_night === false;
  const m = day ? 720 : ((minutes % 1440) + 1440) % 1440;
  let a = TOD_KEYS[TOD_KEYS.length - 1], b = TOD_KEYS[0], f = 0;
  for (let k = 0; k < TOD_KEYS.length; k++) {
    if (m < TOD_KEYS[k][0]) { b = TOD_KEYS[k]; a = TOD_KEYS[k - 1] || [TOD_KEYS[TOD_KEYS.length - 1][0] - 1440, TOD_KEYS[TOD_KEYS.length - 1][1]]; break; }
    if (k === TOD_KEYS.length - 1) { a = TOD_KEYS[k]; b = [TOD_KEYS[0][0] + 1440, TOD_KEYS[0][1]]; }
  }
  f = b[0] === a[0] ? 0 : smooth(clamp((m - a[0]) / (b[0] - a[0]), 0, 1));
  const A = PALETTES[a[1]], B = PALETTES[b[1]];
  const sky = A.sky.map((h, k) => hexStr(mixArr(rgb(h), rgb(B.sky[k]), f)));
  const cloud = mixArr(rgb(A.cloud[0]), rgb(B.cloud[0]), f), cloudAmt = lerp(A.cloud[1], B.cloud[1], f);
  return {
    minutes: m, sky,
    tint: mixArr(A.tint, B.tint, f), far: mixArr(A.far, B.far, f),
    glow: mixArr(A.glow, B.glow, f), disc: mixArr(A.disc, B.disc, f),
    lights: lerp(A.lights, B.lights, f), stars: lerp(A.stars, B.stars, f), fire: lerp(A.fire, B.fire, f),
    fade: hexStr(mixArr(rgb(A.fade), rgb(B.fade), f)),
    cloud, cloudAmt, cloudKey: hexStr(cloud) + ":" + cloudAmt.toFixed(2),
    sun: day ? { x: 0.8, y: 0.12, vis: 1 } : arcPos(m, SUN_SPAN, false),
    moon: day ? null : arcPos(m, MOON_SPAN, true),
  };
}

// Clouds are tinted once per palette change, not every frame.
const TINTED = { key: null, list: [] };
function cloudSprite(k) {
  const T = S.tod;
  if (!T || T.cloudAmt < 0.01) return SKY.sprites[k];
  if (TINTED.key !== T.cloudKey) {
    TINTED.key = T.cloudKey;
    TINTED.list = SKY.sprites.map((src) => {
      const c = document.createElement("canvas"); c.width = src.width; c.height = src.height;
      const x = c.getContext("2d");
      x.drawImage(src, 0, 0);
      x.globalCompositeOperation = "source-atop";
      x.fillStyle = rgbaStr([...T.cloud, T.cloudAmt]); x.fillRect(0, 0, c.width, c.height);
      return c;
    });
  }
  return TINTED.list[k];
}

// Drawers call light() wherever something glows. Lights are only collected
// while the world layer is being drawn, in device pixels.
S.lights = []; S.lightCtx = null;
function light(ctx, x, y, r, color, k) {
  if (!S.lightCtx || ctx !== S.lightCtx) return;
  const m = ctx.getTransform(), p = new DOMPoint(x, y).matrixTransform(m);
  S.lights.push({ x: p.x, y: p.y, r: r * Math.hypot(m.a, m.b), color, k: k == null ? 1 : k });
}

function drawCelestial(ctx) {
  const T = S.tod, W = S.W, H = S.H;
  if (T.stars > 0.01) {
    SKY.stars.forEach((st) => {
      const tw = REDUCED ? 0.8 : 0.55 + 0.45 * Math.sin(S.t * (1 + st.ph * 0.3) + st.ph * 6);
      ctx.fillStyle = "rgba(255,250,235," + (T.stars * tw * st.a).toFixed(3) + ")";
      ctx.beginPath(); ctx.arc(st.x * W, st.y * H, st.s, 0, 7); ctx.fill();
    });
  }
  if (T.sun && T.glow[3] > 0.01) {
    const sx = T.sun.x * W, sy = T.sun.y * H, vis = T.sun.vis;
    const g = ctx.createRadialGradient(sx, sy, 0, sx, sy, Math.max(W, H) * 0.55);
    g.addColorStop(0, rgbaStr(T.glow, vis));
    g.addColorStop(0.25, rgbaStr(T.glow, 0.33 * vis));
    g.addColorStop(1, rgbaStr(T.glow, 0));
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    if (T.disc[3] > 0.01) {
      const r = 14 + Math.min(W, H) * 0.018;
      const d = ctx.createRadialGradient(sx, sy, 0, sx, sy, r * 1.6);
      d.addColorStop(0, rgbaStr(T.disc, vis)); d.addColorStop(0.6, rgbaStr(T.disc, vis)); d.addColorStop(1, rgbaStr(T.disc, 0));
      ctx.fillStyle = d; ctx.beginPath(); ctx.arc(sx, sy, r * 1.6, 0, 7); ctx.fill();
    }
  }
  if (T.moon && T.stars > 0.05) {
    const mx = T.moon.x * W, my = T.moon.y * H, a = T.moon.vis * Math.min(1, T.stars * 1.3), r = 15;
    const g = ctx.createRadialGradient(mx, my, r * 0.8, mx, my, r * 5);
    g.addColorStop(0, "rgba(210,222,255," + (0.28 * a).toFixed(3) + ")"); g.addColorStop(1, "rgba(210,222,255,0)");
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(mx, my, r * 5, 0, 7); ctx.fill();
    ctx.fillStyle = "rgba(246,243,232," + a.toFixed(3) + ")"; ctx.beginPath(); ctx.arc(mx, my, r, 0, 7); ctx.fill();
    ctx.fillStyle = "rgba(205,205,218," + (0.55 * a).toFixed(3) + ")";
    [[-4, -3, 3.2], [5, 2, 2.4], [-1, 6, 1.8], [3, -6, 1.4]].forEach(([dx, dy, s]) => { ctx.beginPath(); ctx.arc(mx + dx, my + dy, s, 0, 7); ctx.fill(); });
  }
}

// Dim the world layer for the hour, then let every light glow through.
function applyTimeOfDay(c, indoor) {
  const T = S.tod;
  c.save();
  c.setTransform(1, 0, 0, 1, 0, 0);
  const a = T.tint[3] * (indoor ? 0.8 : 1);
  if (a > 0.005) {
    c.globalCompositeOperation = "source-atop";
    c.fillStyle = rgbaStr(T.tint, a / (T.tint[3] || 1));
    c.fillRect(0, 0, c.canvas.width, c.canvas.height);
  }
  if (T.lights > 0.02 && S.lights.length) {
    c.globalCompositeOperation = "lighter";
    S.lights.forEach((L) => {
      const k = L.k * T.lights * (indoor ? 0.5 : 0.55);
      const g = c.createRadialGradient(L.x, L.y, 0, L.x, L.y, L.r);
      g.addColorStop(0, "rgba(" + L.color + "," + k.toFixed(3) + ")");
      g.addColorStop(0.45, "rgba(" + L.color + "," + (k * 0.35).toFixed(3) + ")");
      g.addColorStop(1, "rgba(" + L.color + ",0)");
      c.fillStyle = g; c.beginPath(); c.arc(L.x, L.y, L.r, 0, 7); c.fill();
    });
  }
  c.restore();
}

// -------------------------------------------------------------- buildings
// Every drawer gets the ground point (x, y) at the tile's centre.
function shadow(ctx, x, y, rx, ry, a) { ellipse(ctx, x + 2, y + 2, rx, ry, "rgba(40,70,50," + (a || 0.18) + ")"); }

function box(ctx, x, y, a, h, cl, cr, ct) {
  const L = [x - a, y], F = [x, y + a / 2], R = [x + a, y], B = [x, y - a / 2];
  poly(ctx, [L, F, [F[0], F[1] - h], [L[0], L[1] - h]], cl);
  poly(ctx, [F, R, [R[0], R[1] - h], [F[0], F[1] - h]], cr);
  if (ct) poly(ctx, [[B[0], B[1] - h], [R[0], R[1] - h], [F[0], F[1] - h], [L[0], L[1] - h]], ct);
}
// A point on the left wall (s: 0 = left corner, 1 = front corner) at height h.
function onLeft(x, y, a, s, h) { return [x - a + a * s, y + (a / 2) * s - h]; }
function onRight(x, y, a, s, h) { return [x + a * s, y + a / 2 - (a / 2) * s - h]; }
function leftRect(ctx, x, y, a, s0, s1, h0, h1, fill) {
  poly(ctx, [onLeft(x, y, a, s0, h0), onLeft(x, y, a, s1, h0), onLeft(x, y, a, s1, h1), onLeft(x, y, a, s0, h1)], fill);
}
function rightRect(ctx, x, y, a, s0, s1, h0, h1, fill) {
  poly(ctx, [onRight(x, y, a, s0, h0), onRight(x, y, a, s1, h0), onRight(x, y, a, s1, h1), onRight(x, y, a, s0, h1)], fill);
}

function gableHouse(ctx, x, y, o) {
  const { a, h, rh } = o;
  box(ctx, x, y, a, h, o.wallL, o.wallR);
  const oh = 3, A = a + oh;
  const Lt = [x - A, y - h + 1], Ft = [x, y + A / 2 - h + 1], Rt = [x + A, y - h + 1], Bt = [x, y - A / 2 - h + 1];
  const Rg1 = [x - A / 2, y - A / 4 - h - rh], Rg2 = [x + A / 2, y + A / 4 - h - rh];
  poly(ctx, [Bt, Rt, Rg2, Rg1], o.roofB);
  if (o.behindFront) o.behindFront();
  const fR = [x + a, y - h], fF = [x, y + a / 2 - h], g2 = [x + a / 2, y + a / 4 - h - rh + 2];
  poly(ctx, [fF, fR, g2], o.wallR);
  if (o.onGable) o.onGable(fF, fR, g2);
  poly(ctx, [Lt, Ft, Rg2, Rg1], o.roofF);
  ctx.beginPath(); ctx.moveTo(Rg1[0], Rg1[1]); ctx.lineTo(Rg2[0], Rg2[1]);
  ctx.strokeStyle = "rgba(255,255,255,0.35)"; ctx.lineWidth = 1.2; ctx.stroke();
  ctx.beginPath(); ctx.moveTo(Lt[0], Lt[1]); ctx.lineTo(Ft[0], Ft[1]);
  ctx.strokeStyle = "rgba(0,0,0,0.12)"; ctx.lineWidth = 1.5; ctx.stroke();
  return { Rg1, Rg2 };
}

function smoke(ctx, x, y, t) {
  if (REDUCED) return;
  for (let k = 0; k < 3; k++) {
    const p = (t * 0.32 + k / 3) % 1;
    ctx.fillStyle = "rgba(255,255,255," + (0.5 * (1 - p)) + ")";
    ctx.beginPath(); ctx.arc(x + p * 9 + Math.sin(p * 5 + k) * 2, y - p * 26, 2.2 + p * 4.5, 0, 7); ctx.fill();
  }
}

function glow(ctx, x, y, r, rgb, a) {
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, "rgba(" + rgb + "," + a + ")");
  g.addColorStop(1, "rgba(" + rgb + ",0)");
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill();
}

const DRAW = {
  pine(ctx, x, y, t, seed) {
    shadow(ctx, x, y, 13, 6);
    const sway = REDUCED ? 0 : Math.sin(t * 1.1 + seed * 6) * 0.9;
    const blue = seed > 0.6;
    poly(ctx, [[x - 2.5, y], [x + 2.5, y], [x + 2, y - 13], [x - 2, y - 13]], "#7d553a");
    for (let k = 0; k < 3; k++) {
      const by = y - 9 - k * 10, w = 15 - k * 3.6, ax = x + sway * (k + 1) / 2, ay = by - 19 + k;
      poly(ctx, [[ax, ay], [x - w, by], [x, by + 3]], blue ? mix("#5aa486", "#7cc0a0", k * 0.25) : mix("#56a466", "#79c27f", k * 0.25));
      poly(ctx, [[ax, ay], [x, by + 3], [x + w, by]], blue ? "#3f7f6c" : "#3e8350");
    }
  },

  blossom(ctx, x, y, t, seed) {
    shadow(ctx, x, y, 16, 7);
    poly(ctx, [[x - 3, y], [x + 3, y], [x + 2, y - 18], [x - 2, y - 18]], "#8a5d43");
    ctx.strokeStyle = "#8a5d43"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(x, y - 14); ctx.lineTo(x + 7, y - 22); ctx.stroke();
    const r = mulberry(Math.floor(seed * 1e6));
    const puffs = [[0, -32, 11], [-9, -27, 9], [9, -26, 9], [-4, -38, 8], [6, -36, 8], [0, -24, 8]];
    puffs.forEach(([dx, dy, s]) => ellipse(ctx, x + dx + 2, y + dy + 2, s, s * 0.9, "#e693b0"));
    puffs.forEach(([dx, dy, s]) => ellipse(ctx, x + dx, y + dy, s, s * 0.9, "#f5b4c9"));
    puffs.forEach(([dx, dy, s]) => ellipse(ctx, x + dx - s * 0.3, y + dy - s * 0.35, s * 0.45, s * 0.35, "#fdd9e4"));
    for (let k = 0; k < 5; k++) ellipse(ctx, x - 12 + r() * 24, y - 40 + r() * 20, 1.3, 1.3, "#fff2f6");
    if (!REDUCED) for (let k = 0; k < 3; k++) {
      const p = (t * 0.22 + k / 3 + seed) % 1;
      ctx.globalAlpha = 1 - p;
      ellipse(ctx, x - 12 + k * 11 + Math.sin(p * 7 + k) * 5, y - 26 + p * 30, 1.8, 1.1, "#f7a9c3");
      ctx.globalAlpha = 1;
    }
  },

  flowers(ctx, x, y, t, seed) {
    ellipse(ctx, x, y + 1, 19, 9, "rgba(90,150,80,0.28)");
    const r = mulberry(Math.floor(seed * 1e6) + 3);
    const cols = ["#ffffff", "#ffd86b", "#f59fb8", "#b9a2f5", "#ff9f80"];
    const pts = [];
    for (let k = 0; k < 11; k++) {
      const u = r() * 2 - 1, v = r() * 2 - 1;
      if (Math.abs(u) + Math.abs(v) > 1.05) continue;
      pts.push([x + u * 18, y + v * 8, cols[Math.floor(r() * cols.length)]]);
    }
    pts.sort((p, q) => p[1] - q[1]).forEach(([fx, fy, c]) => {
      ctx.strokeStyle = "#4f9550"; ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(fx, fy); ctx.lineTo(fx, fy - 6); ctx.stroke();
      ellipse(ctx, fx - 1.6, fy - 3, 1.8, 0.9, "#6db35f");
      ellipse(ctx, fx, fy - 7.2, 2.6, 2.3, c);
      ellipse(ctx, fx, fy - 7.2, 0.9, 0.9, c === "#ffd86b" ? "#e59a3c" : "#ffe9a8");
    });
  },

  lantern(ctx, x, y, t, seed) {
    shadow(ctx, x, y, 7, 3.5);
    const pulse = REDUCED ? 0.4 : 0.36 + Math.sin(t * 2 + seed * 9) * 0.08;
    glow(ctx, x + 7, y - 20, 22, "255,214,140", pulse);
    light(ctx, x + 8, y - 20, 52, "255,200,120", 1);
    poly(ctx, [[x - 1.6, y], [x + 1.6, y], [x + 1.4, y - 30], [x - 1.4, y - 30]], "#6b4a3a");
    ctx.strokeStyle = "#6b4a3a"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(x, y - 29); ctx.lineTo(x + 8, y - 29); ctx.lineTo(x + 8, y - 26); ctx.stroke();
    poly(ctx, [[x + 4, y - 25], [x + 12, y - 25], [x + 11, y - 15], [x + 5, y - 15]], "#ffd98a", "#7a5a44", 1.2);
    poly(ctx, [[x + 3.5, y - 25], [x + 12.5, y - 25], [x + 8, y - 28]], "#7a5a44");
    ellipse(ctx, x + 8, y - 20, 2, 3, "#fff3cc");
  },

  garden(ctx, x, y, t, seed) {
    const a = 25;
    poly(ctx, [[x - a, y], [x, y + a / 2], [x + a, y], [x, y - a / 2]], "#9b7150", "#7a573b", 1.5);
    const P = (s, r) => [x - a + a * s + a * r, y + (a / 2) * s - (a / 2) * r];
    const r = mulberry(Math.floor(seed * 1e6) + 5);
    [0.22, 0.5, 0.78].forEach((row, k) => {
      const p0 = P(0.08, row), p1 = P(0.92, row);
      ctx.strokeStyle = "#7d5a3d"; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(p0[0], p0[1] + 1); ctx.lineTo(p1[0], p1[1] + 1); ctx.stroke();
      const crop = r();
      for (let s = 0.16; s <= 0.86; s += 0.14) {
        const [px, py] = P(s, row);
        if (crop < 0.25 && k === 1) { ellipse(ctx, px, py - 2, 3.6, 3, "#f0a04b"); ellipse(ctx, px - 1, py - 3, 1.2, 1, "#ffc77a"); }
        else if (crop > 0.8) { ellipse(ctx, px, py - 2.5, 3.4, 2.8, "#8fd081"); ellipse(ctx, px, py - 3, 1.8, 1.5, "#b9e8a6"); }
        else {
          ctx.strokeStyle = "#4f9550"; ctx.lineWidth = 1;
          ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px, py - 4); ctx.stroke();
          ellipse(ctx, px - 2, py - 4.5, 2.2, 1.2, "#7cc76b"); ellipse(ctx, px + 2, py - 5, 2.2, 1.2, "#6db35f");
        }
      }
    });
  },

  well(ctx, x, y, t) {
    shadow(ctx, x, y, 15, 7);
    ellipse(ctx, x, y - 1, 14, 7, "#8d92a5");
    const g = ctx.createLinearGradient(x - 14, 0, x + 14, 0);
    g.addColorStop(0, "#c7ccd8"); g.addColorStop(1, "#8f94a8");
    ctx.fillStyle = g; ctx.fillRect(x - 14, y - 13, 28, 12);
    ellipse(ctx, x, y - 13, 14, 7, "#cfd4df");
    ellipse(ctx, x, y - 13, 10, 5, "#5d9fc6");
    ellipse(ctx, x - 2, y - 14, 4, 1.5, "rgba(255,255,255," + (REDUCED ? 0.4 : 0.3 + Math.sin(t * 2) * 0.15) + ")");
    ctx.strokeStyle = "rgba(80,85,110,0.25)"; ctx.lineWidth = 1;
    for (let k = 1; k < 3; k++) { ctx.beginPath(); ctx.ellipse(x, y - 13 + k * 4, 14, 7, 0, 0.15, Math.PI - 0.15); ctx.stroke(); }
    ctx.fillStyle = "#7a573b"; ctx.fillRect(x - 13, y - 36, 2.5, 25); ctx.fillRect(x + 10.5, y - 36, 2.5, 25);
    ctx.strokeStyle = "#7a573b"; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(x - 12, y - 31); ctx.lineTo(x + 12, y - 31); ctx.stroke();
    ctx.strokeStyle = "#b9a58a"; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(x + 2, y - 31); ctx.lineTo(x + 2, y - 23); ctx.stroke();
    poly(ctx, [[x - 1, y - 23], [x + 5, y - 23], [x + 4.3, y - 18], [x - 0.3, y - 18]], "#9b6a43");
    poly(ctx, [[x - 18, y - 33], [x, y - 46], [x + 18, y - 33], [x + 16, y - 30], [x, y - 42], [x - 16, y - 30]], "#c26a5c");
    poly(ctx, [[x, y - 46], [x + 18, y - 33], [x + 16, y - 30], [x, y - 42]], "#a3554a");
  },

  cottage(ctx, x, y, t, seed) {
    shadow(ctx, x, y, 24, 11);
    const roofs = [["#e08a6d", "#bf6a52"], ["#6f93cf", "#56789f"], ["#7fb07e", "#5f8f61"]];
    const [rf, rb] = roofs[Math.floor(seed * roofs.length)];
    const a = 20, h = 20;
    let chim = null;
    gableHouse(ctx, x, y, {
      a, h, rh: 14, wallL: "#f4e7d1", wallR: "#e1cfb2", roofF: rf, roofB: rb,
      behindFront: () => {
        const cx = x + 9, cy = y - h - 9;
        box(ctx, cx, cy, 3.4, 11, "#c9a98c", "#a98a70", "#8c7262");
        chim = [cx, cy - 13];
      },
    });
    leftRect(ctx, x, y, a, 0.52, 0.78, 0, 13, "#8a5d43");
    leftRect(ctx, x, y, a, 0.12, 0.34, 7, 14, "#ffd98a");
    rightRect(ctx, x, y, a, 0.3, 0.62, 7, 14, "#ffd98a");
    rightRect(ctx, x, y, a, 0.45, 0.47, 7, 14, "#c9ae8e");
    if (chim) smoke(ctx, chim[0], chim[1], t);
    light(ctx, x - 9, y - 5, 24, "255,205,130", 0.7);
    light(ctx, x + 9, y - 5, 26, "255,205,130", 0.75);
  },

  pond(ctx, x, y, t, seed) {
    ellipse(ctx, x, y + 1, 24, 12.5, "#c2b398");
    const g = ctx.createLinearGradient(0, y - 11, 0, y + 12);
    g.addColorStop(0, "#5aa3c8"); g.addColorStop(1, "#86cbe3");
    ellipse(ctx, x, y + 1, 21, 10.5, g);
    const sh = REDUCED ? 0 : Math.sin(t * 1.4) * 3;
    ctx.strokeStyle = "rgba(255,255,255,0.55)"; ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.ellipse(x - 4 + sh, y + 2, 7, 2, 0, Math.PI * 1.1, Math.PI * 1.9); ctx.stroke();
    ctx.beginPath(); ctx.ellipse(x + 7 - sh, y - 2, 4, 1.4, 0, Math.PI * 1.1, Math.PI * 1.9); ctx.stroke();
    [[-9, -1], [6, 4], [10, -3]].forEach(([dx, dy], k) => {
      ctx.beginPath(); ctx.moveTo(x + dx, y + dy);
      ctx.ellipse(x + dx, y + dy, 4, 2.2, 0, 0.5, Math.PI * 2 - 0.1); ctx.closePath();
      ctx.fillStyle = k === 1 ? "#7cbf69" : "#68aa5a"; ctx.fill();
    });
    ellipse(ctx, x - 9, y - 2, 1.6, 1.2, "#f7b4c9");
    ctx.strokeStyle = "#5f8f4f"; ctx.lineWidth = 1.2;
    [[-17, -3], [-15, -5], [15, -5]].forEach(([dx, dy]) => {
      ctx.beginPath(); ctx.moveTo(x + dx, y + dy); ctx.lineTo(x + dx + 0.5, y + dy - 12); ctx.stroke();
      ellipse(ctx, x + dx + 0.5, y + dy - 12, 1.3, 2.6, "#8a5d43");
    });
  },

  windmill(ctx, x, y, t, seed) {
    shadow(ctx, x, y, 18, 8);
    poly(ctx, [[x - 14, y - 1], [x, y + 6], [x, y - 46], [x - 8, y - 50]], "#f1e6d4");
    poly(ctx, [[x, y + 6], [x + 14, y - 1], [x + 8, y - 50], [x, y - 46]], "#d6c6ad");
    poly(ctx, [[x - 8, y + 1.5], [x - 3, y + 3.8], [x - 3, y - 9], [x - 8, y - 11]], "#8a5d43");
    poly(ctx, [[x - 7, y - 26], [x - 3.5, y - 24.5], [x - 3.5, y - 31], [x - 7, y - 32.5]], "#ffd98a");
    poly(ctx, [[x + 3.5, y - 22], [x + 7, y - 23.5], [x + 7, y - 30], [x + 3.5, y - 28.5]], "#ffd98a");
    light(ctx, x, y - 27, 26, "255,205,130", 0.7);
    poly(ctx, [[x - 11, y - 48], [x, y - 43], [x, y - 64]], "#a86e5c");
    poly(ctx, [[x, y - 43], [x + 11, y - 48], [x, y - 64]], "#86564a");
    const hx = x - 5, hy = y - 50, ang = (REDUCED ? 0.4 : t * 0.9) + seed * 6;
    for (let k = 0; k < 4; k++) {
      ctx.save();
      ctx.translate(hx, hy); ctx.scale(0.8, 1); ctx.rotate(ang + k * Math.PI / 2);
      ctx.fillStyle = "#f8f2e6"; ctx.fillRect(6, 0.5, 25, 7);
      ctx.strokeStyle = "#8a6a52"; ctx.lineWidth = 0.9; ctx.strokeRect(6, 0.5, 25, 7);
      ctx.beginPath(); for (let s = 12; s < 31; s += 6) { ctx.moveTo(s, 0.5); ctx.lineTo(s, 7.5); } ctx.stroke();
      ctx.strokeStyle = "#6b4a3a"; ctx.lineWidth = 1.6; ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(32, 0); ctx.stroke();
      ctx.restore();
    }
    ellipse(ctx, hx, hy, 2.8, 2.8, "#5a3f31");
  },

  balloon(ctx, x, y, t, seed) {
    const lift = REDUCED ? 0 : Math.sin(t * 0.9 + seed * 5) * 3;
    shadow(ctx, x + 4, y, 10, 4.5, 0.14);
    const cx = x + 4, cy = y - 72 + lift;
    ctx.strokeStyle = "rgba(122,100,80,0.8)"; ctx.lineWidth = 0.9;
    ctx.beginPath(); ctx.moveTo(x - 4, y); ctx.quadraticCurveTo(x - 6, y - 20, cx, cy + 27); ctx.stroke();
    poly(ctx, [[x - 5.5, y + 1], [x - 2.5, y + 1], [x - 3.5, y - 5], [x - 4.5, y - 5]], "#6b4a3a");
    const pal = seed > 0.5 ? ["#f2846f", "#fbeedd"] : ["#5fb3b0", "#fbeedd"];
    ctx.save();
    ctx.beginPath(); ctx.ellipse(cx, cy, 17, 19, 0, 0, 7);
    ctx.moveTo(cx - 10, cy + 14); ctx.lineTo(cx + 10, cy + 14); ctx.lineTo(cx + 5, cy + 22); ctx.lineTo(cx - 5, cy + 22); ctx.closePath();
    ctx.clip();
    ctx.fillStyle = pal[0]; ctx.fillRect(cx - 20, cy - 22, 40, 46);
    ellipse(ctx, cx, cy + 2, 11, 24, pal[1]);
    ellipse(ctx, cx, cy + 2, 4, 24, pal[0]);
    const hl = ctx.createRadialGradient(cx - 7, cy - 9, 1, cx - 2, cy - 2, 24);
    hl.addColorStop(0, "rgba(255,255,255,0.45)"); hl.addColorStop(0.5, "rgba(255,255,255,0)"); hl.addColorStop(1, "rgba(40,30,80,0.3)");
    ctx.fillStyle = hl; ctx.fillRect(cx - 20, cy - 22, 40, 46);
    ctx.restore();
    ctx.strokeStyle = "#7a5a44"; ctx.lineWidth = 0.9;
    ctx.beginPath(); ctx.moveTo(cx - 5, cy + 22); ctx.lineTo(cx - 3.5, cy + 27); ctx.moveTo(cx + 5, cy + 22); ctx.lineTo(cx + 3.5, cy + 27); ctx.stroke();
    poly(ctx, [[cx - 4.5, cy + 27], [cx + 4.5, cy + 27], [cx + 3.6, cy + 33], [cx - 3.6, cy + 33]], "#9b6a43");
    light(ctx, cx, cy + 22, 20, "255,160,90", 0.8);
  },

  tower(ctx, x, y, t, seed) {
    shadow(ctx, x, y, 17, 8);
    const r = 13, h = 62;
    const g = ctx.createLinearGradient(x - r, 0, x + r, 0);
    g.addColorStop(0, "#e2e4ed"); g.addColorStop(0.55, "#c5c8d6"); g.addColorStop(1, "#9ea2b8");
    ellipse(ctx, x, y, r, r * 0.5, "#9ea2b8");
    ctx.fillStyle = g; ctx.fillRect(x - r, y - h, r * 2, h);
    ctx.strokeStyle = "rgba(80,80,115,0.18)"; ctx.lineWidth = 1;
    for (let k = 1; k < 7; k++) { ctx.beginPath(); ctx.ellipse(x, y - k * 9, r, r * 0.5, 0, 0.1, Math.PI - 0.1); ctx.stroke(); }
    ctx.beginPath(); ctx.moveTo(x - 4, y - 32); ctx.lineTo(x - 4, y - 42); ctx.arc(x - 1.5, y - 42, 2.5, Math.PI, 0); ctx.lineTo(x + 1, y - 32); ctx.closePath();
    ctx.fillStyle = "#ffd98a"; ctx.fill();
    light(ctx, x - 1.5, y - 37, 24, "255,205,130", 0.8);
    poly(ctx, [[x - 5, y + 1], [x + 1, y + 1], [x + 1, y - 10], [x - 5, y - 10]], "#7a573b");
    ellipse(ctx, x, y - h, r + 3.5, (r + 3.5) * 0.5, "#8f93a8");
    ellipse(ctx, x, y - h - 1.5, r + 3, (r + 3) * 0.5, "#b5b8c8");
    const d = ctx.createLinearGradient(x - r, 0, x + r, 0);
    d.addColorStop(0, "#9fb3ea"); d.addColorStop(1, "#5d6cb2");
    ctx.beginPath(); ctx.ellipse(x, y - h - 2, r, 15, 0, Math.PI, 0); ctx.fillStyle = d; ctx.fill();
    ctx.strokeStyle = "#c9a04f"; ctx.lineWidth = 4; ctx.lineCap = "round";
    ctx.beginPath(); ctx.moveTo(x + 2, y - h - 10); ctx.lineTo(x + 17, y - h - 21); ctx.stroke();
    ctx.strokeStyle = "#e8c77a"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(x + 4, y - h - 12); ctx.lineTo(x + 15, y - h - 20); ctx.stroke();
    ellipse(ctx, x - 4, y - h - 10, 3, 4, "rgba(255,255,255,0.35)");
    if (!REDUCED) {
      const tw = Math.max(0, Math.sin(t * 1.3 + seed * 9));
      ctx.fillStyle = "rgba(255,250,220," + tw + ")";
      const sx = x + 22, sy = y - h - 30, s = 2 + tw * 2;
      poly(ctx, [[sx, sy - s * 2], [sx + s * 0.5, sy - s * 0.5], [sx + s * 2, sy], [sx + s * 0.5, sy + s * 0.5], [sx, sy + s * 2], [sx - s * 0.5, sy + s * 0.5], [sx - s * 2, sy], [sx - s * 0.5, sy - s * 0.5]], ctx.fillStyle);
    }
  },

  crystal(ctx, x, y, t, seed) {
    ellipse(ctx, x + 1, y + 2, 16, 7, "rgba(110,80,190,0.22)");
    const pulse = REDUCED ? 0.32 : 0.28 + Math.sin(t * 1.5 + seed * 7) * 0.1;
    glow(ctx, x, y - 24, 38, "196,176,255", pulse);
    light(ctx, x, y - 24, 62, "190,170,255", 1);
    const shards = [[0, 48, 7.5, 0.02], [-10, 28, 6, -0.28], [10, 33, 6.5, 0.22], [-4, 15, 5, -0.12], [5, 13, 4.5, 0.3]];
    shards.forEach(([dx, h, w, lean]) => {
      const bx = x + dx, by = y + 2, tx = bx + lean * h, ty = by - h;
      const sl = [tx - w * 0.9 + lean * 4, ty + w * 1.6], sr = [tx + w * 0.9 + lean * 4, ty + w * 1.6];
      poly(ctx, [[bx - w, by - 2], [bx, by], [tx, ty], sl], "#d6c8ff");
      poly(ctx, [[bx, by], [bx + w, by - 2], sr, [tx, ty]], "#9a80ea");
      ctx.strokeStyle = "rgba(255,255,255,0.6)"; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(tx, ty); ctx.stroke();
    });
    if (!REDUCED) for (let k = 0; k < 3; k++) {
      const an = t * 0.8 + k * 2.1;
      const sx = x + Math.cos(an) * 19, sy = y - 26 + Math.sin(an) * 7 - k * 7, s = 1.2 + Math.max(0, Math.sin(t * 3 + k)) * 1.6;
      poly(ctx, [[sx, sy - s * 2], [sx + s * 0.4, sy - s * 0.4], [sx + s * 2, sy], [sx + s * 0.4, sy + s * 0.4], [sx, sy + s * 2], [sx - s * 0.4, sy + s * 0.4], [sx - s * 2, sy], [sx - s * 0.4, sy - s * 0.4]], "rgba(255,255,255,0.9)");
    }
  },

  dock(ctx, x, y, t, seed) {
    shadow(ctx, x, y, 26, 12);
    box(ctx, x, y, 25, 9, "#a77b52", "#8f6845", "#d4a373");
    ctx.strokeStyle = "rgba(122,87,59,0.55)"; ctx.lineWidth = 1;
    for (let k = 1; k < 6; k++) {
      const s = k / 6;
      ctx.beginPath(); ctx.moveTo(x - 25 + 25 * s, y - 9 - 12.5 * s); ctx.lineTo(x + 25 * s, y - 9 + 12.5 - 12.5 * s); ctx.stroke();
    }
    ctx.fillStyle = "#6b4a3a"; ctx.fillRect(x + 13, y - 22, 3, 12);
    const lift = REDUCED ? 0 : Math.sin(t * 0.7 + seed * 4) * 3;
    const cx = x + 4, cy = y - 50 + lift;
    ctx.strokeStyle = "rgba(122,100,80,0.8)"; ctx.lineWidth = 0.9;
    ctx.beginPath(); ctx.moveTo(x + 14.5, y - 22); ctx.quadraticCurveTo(x + 18, y - 32, cx + 6, cy + 16); ctx.stroke();
    ctx.strokeStyle = "#7a5a44";
    ctx.beginPath(); ctx.moveTo(cx - 10, cy + 8); ctx.lineTo(cx - 6, cy + 14); ctx.moveTo(cx + 10, cy + 8); ctx.lineTo(cx + 6, cy + 14); ctx.stroke();
    poly(ctx, [[cx - 9, cy + 13], [cx + 9, cy + 13], [cx + 7, cy + 19], [cx - 7, cy + 19]], "#9b6a43");
    ellipse(ctx, cx - 3, cy + 15.5, 1.4, 1.4, "#ffd98a"); ellipse(ctx, cx + 3, cy + 15.5, 1.4, 1.4, "#ffd98a");
    light(ctx, cx, cy + 15, 18, "255,205,130", 0.7);
    poly(ctx, [[cx - 22, cy - 1], [cx - 31, cy - 9], [cx - 29, cy], [cx - 31, cy + 8]], "#c7a2e8");
    const g = ctx.createLinearGradient(0, cy - 11, 0, cy + 11);
    g.addColorStop(0, "#fbfcff"); g.addColorStop(1, "#c9d1e6");
    ellipse(ctx, cx, cy, 25, 10.5, g);
    ctx.strokeStyle = "rgba(168,139,240,0.8)"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.ellipse(cx, cy, 25, 10.5, 0, Math.PI * 0.15, Math.PI * 0.85); ctx.stroke();
    ellipse(ctx, cx - 6, cy - 4, 10, 2.5, "rgba(255,255,255,0.7)");
    const spin = REDUCED ? 0.6 : Math.abs(Math.sin(t * 14));
    ellipse(ctx, cx - 27, cy + 4, 1.2 + spin * 1.8, 6, "rgba(122,90,68,0.75)");
  },

  library(ctx, x, y, t, seed) {
    shadow(ctx, x, y, 30, 14);
    const a = 26, h = 30;
    let cup = null;
    gableHouse(ctx, x, y, {
      a, h, rh: 16, wallL: "#eef0f7", wallR: "#d3d9ea", roofF: "#6b7fc4", roofB: "#53629e",
      onGable: (F, R, G) => {
        const cx = (F[0] + R[0] + G[0]) / 3, cy = (F[1] + R[1] + G[1]) / 3 + 2;
        ellipse(ctx, cx, cy, 4.5, 4.5, "#ffd98a");
        ctx.strokeStyle = "#b9a37a"; ctx.lineWidth = 0.8;
        ctx.beginPath(); for (let k = 0; k < 4; k++) { const an = k * Math.PI / 4; ctx.moveTo(cx - Math.cos(an) * 4.5, cy - Math.sin(an) * 4.5); ctx.lineTo(cx + Math.cos(an) * 4.5, cy + Math.sin(an) * 4.5); } ctx.stroke();
      },
    });
    [0.12, 0.38, 0.64, 0.9].forEach((s) => leftRect(ctx, x, y, a, s - 0.035, s + 0.035, 0, h, "#fbfcff"));
    leftRect(ctx, x, y, a, 0.21, 0.31, 14, 24, "#ffd98a");
    leftRect(ctx, x, y, a, 0.73, 0.83, 14, 24, "#ffd98a");
    leftRect(ctx, x, y, a, 0.45, 0.57, 0, 14, "#6b4a3a");
    rightRect(ctx, x, y, a, 0.2, 0.4, 10, 20, "#ffd98a");
    rightRect(ctx, x, y, a, 0.6, 0.8, 10, 20, "#ffd98a");
    light(ctx, x - 13, y - 13, 30, "255,205,130", 0.75);
    light(ctx, x + 13, y - 9, 30, "255,205,130", 0.75);
    const mx = x, my = y - h - 8 - 4;
    box(ctx, mx, my + 6, 5, 6, "#eef0f7", "#d3d9ea");
    ctx.beginPath(); ctx.ellipse(mx, my - 0.5, 5, 6, 0, Math.PI, 0); ctx.fillStyle = "#53629e"; ctx.fill();
    ctx.strokeStyle = "#6b4a3a"; ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(mx, my - 6); ctx.lineTo(mx, my - 20); ctx.stroke();
    const wave = REDUCED ? 0 : Math.sin(t * 3 + seed * 5) * 1.6;
    poly(ctx, [[mx, my - 20], [mx + 10, my - 18 + wave], [mx, my - 14]], "#b49af5");
  },
};

// Rough height above the ground point, used for hover and remove hit tests.
const HEIGHT = { pine: 44, blossom: 50, flowers: 16, lantern: 34, garden: 14, well: 48, cottage: 58,
  pond: 20, windmill: 82, balloon: 96, tower: 102, crystal: 54, dock: 66, library: 82 };
const THUMB = { pine: 0.9, blossom: 0.85, flowers: 1, lantern: 1, garden: 0.95, well: 0.85, cottage: 0.8,
  pond: 0.95, windmill: 0.56, balloon: 0.44, tower: 0.44, crystal: 0.75, dock: 0.62, library: 0.56 };

function drawBuilding(ctx, type, x, y, t, seed) {
  const fn = DRAW[type];
  if (fn) { ctx.save(); fn(ctx, x, y, t, seed); ctx.restore(); }
}

// ------------------------------------------------------------------ rooms
// Rooms use a lattice where tile (i, j) covers a in [i, i+1), b in [j, j+1).
// P(a, b, h) projects a lattice point at height h to the screen.
function tone(hex, k) { return k >= 0 ? mix(hex, "#ffffff", k) : mix(hex, "#000000", -k); }
function fp(size, rot) { return rot ? [size[1], size[0]] : [size[0], size[1]]; }
function roomP(a, b, h) { return [(a - b) * HW, (a + b) * HH - (h || 0)]; }

const ROOM_STYLE = {
  cottage: { wallL: "#e6d6bc", wallR: "#f4e9d6", trim: "#8a5d43", floor: ["#c99a6b", "#c3935f", "#cfa274"],
    line: "rgba(110,70,40,0.28)", slab: ["#a97f57", "#8c6646"], pattern: "planks", wh: 112 },
  windmill: { wallL: "#dcd8cf", wallR: "#efece6", trim: "#9a8f80", floor: ["#b9b4ad", "#aea9a1", "#c2bdb5"],
    line: "rgba(80,75,70,0.32)", slab: ["#9a948b", "#827c74"], pattern: "flags", wh: 122 },
  tower: { wallL: "#a4abc2", wallR: "#b9c0d6", trim: "#7d84a0", floor: ["#8f93a8", "#9a9eb3", "#878ba0"],
    line: "rgba(50,50,80,0.32)", slab: ["#7d819a", "#686c85"], pattern: "flags", wh: 126 },
  library: { wallL: "#3d6b66", wallR: "#4b7f79", trim: "#7a573b", floor: ["#a8744c", "#b5805a", "#9e6c46"],
    line: "rgba(70,40,20,0.3)", slab: ["#8c6646", "#74533a"], pattern: "parquet", wh: 132 },
};

function roomGeo(btype) {
  const def = S.rules.rooms[btype];
  const st = ROOM_STYLE[def.style];
  const [W, D] = def.size;
  return { def, st, W, D, wh: st.wh, P: roomP,
    bounds: { x0: -D * HW - 14, x1: W * HW + 14, y0: -st.wh - 10, y1: (W + D) * HH + 30 } };
}

// A footprint-space drawing helper. u runs along an item's length, v from its
// back (0) to its front (1). Turning an item just swaps which grid axis is which.
function makeF(ctx, P, i, j, size, rot) {
  const [la, lb] = fp(size, rot);
  const ab = rot ? (u, v) => [i + v * la, j + u * lb] : (u, v) => [i + u * la, j + v * lb];
  const pt = (u, v, h) => { const q = ab(u, v); return P(q[0], q[1], h); };
  const F = { i, j, la, lb, rot, pt, ab, P, ctx };
  F.box = (u0, u1, v0, v1, h0, h1, c) => {
    const p = ab(u0, v0), q = ab(u1, v1);
    const a0 = Math.min(p[0], q[0]), a1 = Math.max(p[0], q[0]), b0 = Math.min(p[1], q[1]), b1 = Math.max(p[1], q[1]);
    poly(ctx, [P(a0, b1, h0), P(a1, b1, h0), P(a1, b1, h1), P(a0, b1, h1)], tone(c, -0.06));
    poly(ctx, [P(a1, b0, h0), P(a1, b1, h0), P(a1, b1, h1), P(a1, b0, h1)], tone(c, -0.22));
    poly(ctx, [P(a0, b0, h1), P(a1, b0, h1), P(a1, b1, h1), P(a0, b1, h1)], tone(c, 0.1));
  };
  // Draw several boxes back to front.
  F.boxes = (list) => {
    list.map((bx) => { const c = ab((bx[0] + bx[1]) / 2, (bx[2] + bx[3]) / 2); return { bx, d: c[0] + c[1] }; })
      .sort((x, y) => x.d - y.d || x.bx[4] - y.bx[4])
      .forEach(({ bx }) => F.box(...bx));
  };
  F.flat = (u0, v0, u1, v1, h, fill) => poly(ctx, [pt(u0, v0, h), pt(u1, v0, h), pt(u1, v1, h), pt(u0, v1, h)], fill);
  F.uv = (pts, h, fill, stroke, lw) => poly(ctx, pts.map(([u, v]) => pt(u, v, h)), fill, stroke, lw);
  F.front = (u0, u1, h0, h1, v, fill) => poly(ctx, [pt(u0, v, h0), pt(u1, v, h0), pt(u1, v, h1), pt(u0, v, h1)], fill);
  F.c = pt(0.5, 0.5, 0);
  return F;
}

// --------------------------------------------------------------- the shell
function wallPt(wall, s, h) { return wall === "R" ? roomP(s, 0, h) : roomP(0, s, h); }
function wallRect(ctx, wall, s0, s1, h0, h1, fill) {
  poly(ctx, [wallPt(wall, s0, h0), wallPt(wall, s1, h0), wallPt(wall, s1, h1), wallPt(wall, s0, h1)], fill);
}
function wallOval(ctx, wall, sc, hc, rs, rh, fill, stroke, lw) {
  const pts = [];
  for (let k = 0; k < 28; k++) { const an = (k / 28) * Math.PI * 2; pts.push(wallPt(wall, sc + Math.cos(an) * rs, hc + Math.sin(an) * rh)); }
  poly(ctx, pts, fill, stroke, lw);
}
function windowShape(wall, s0, s1, h0, h1, arch) {
  const pts = [wallPt(wall, s0, h0), wallPt(wall, s1, h0)];
  if (arch) {
    const sc = (s0 + s1) / 2, rs = (s1 - s0) / 2, top = h1 - rs * 22;
    pts.push(wallPt(wall, s1, top));
    for (let k = 1; k < 12; k++) { const an = (k / 12) * Math.PI; pts.push(wallPt(wall, sc + Math.cos(an) * rs, top + Math.sin(an) * rs * 22)); }
    pts.push(wallPt(wall, s0, top));
  } else pts.push(wallPt(wall, s1, h1), wallPt(wall, s0, h1));
  return pts;
}
function drawWindow(ctx, wall, s0, s1, h0, h1, o) {
  o = o || {};
  const pts = windowShape(wall, s0, s1, h0, h1, o.arch);
  const ys = pts.map((p) => p[1]);
  const g = ctx.createLinearGradient(0, Math.min(...ys), 0, Math.max(...ys));
  const T = S.tod;
  g.addColorStop(0, T.sky[0]); g.addColorStop(0.7, T.sky[2]); g.addColorStop(1, T.sky[3]);
  poly(ctx, pts, g);
  ctx.save();
  ctx.beginPath(); pts.forEach((p, k) => (k ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); ctx.closePath(); ctx.clip();
  const c = wallPt(wall, s0 + (s1 - s0) * 0.35, h0 + (h1 - h0) * 0.55);
  const drift = REDUCED ? 0 : Math.sin(S.t * 0.15) * 6;
  if (T.stars > 0.05) {
    const r = mulberry(Math.floor(s0 * 100) + 7);
    for (let k = 0; k < 7; k++) {
      const p = wallPt(wall, s0 + r() * (s1 - s0), h0 + (0.3 + r() * 0.65) * (h1 - h0));
      ellipse(ctx, p[0], p[1], 0.9, 0.9, "rgba(255,250,235," + (T.stars * (0.5 + 0.5 * Math.sin(S.t * 2 + k))).toFixed(3) + ")");
    }
  }
  const puff = "rgba(" + Math.round(lerp(255, T.cloud[0], T.cloudAmt)) + "," + Math.round(lerp(255, T.cloud[1], T.cloudAmt)) + "," + Math.round(lerp(255, T.cloud[2], T.cloudAmt)) + ",0.9)";
  ellipse(ctx, c[0] + drift, c[1], 14, 5, puff);
  ellipse(ctx, c[0] + 9 + drift, c[1] - 3, 9, 5, puff);
  ctx.restore();
  poly(ctx, pts, null, o.frame || "#7a573b", 3);
  const sm = (s0 + s1) / 2, hm = (h0 + h1) / 2;
  ctx.strokeStyle = o.frame || "#7a573b"; ctx.lineWidth = 1.6;
  ctx.beginPath();
  let a = wallPt(wall, sm, h0), b = wallPt(wall, sm, o.arch ? h1 - 4 : h1); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]);
  a = wallPt(wall, s0, hm); b = wallPt(wall, s1, hm); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]);
  ctx.stroke();
  wallRect(ctx, wall, s0 - 0.08, s1 + 0.08, h0 - 4, h0, o.frame || "#8a6a52");
  if (o.curtain) {
    wallRect(ctx, wall, s0 - 0.22, s0 + 0.08, h0 - 10, h1 + 6, o.curtain);
    wallRect(ctx, wall, s1 - 0.08, s1 + 0.22, h0 - 10, h1 + 6, o.curtain);
    wallRect(ctx, wall, s0 - 0.3, s1 + 0.3, h1 + 6, h1 + 10, "#8a5d43");
  }
}
function sunPatch(ctx, s0, s1) {
  // light from a right-wall window falling across the floor
  const day = 1 - S.tod.lights;
  const sun = S.tod.stars > 0.5 ? "205,215,255" : "255,242,205";  // moonlight after dark
  const a = S.tod.stars > 0.5 ? 0.07 : 0.2 * day;
  if (a > 0.01) poly(ctx, [roomP(s0 + 0.3, 0.4, 0), roomP(s1 + 0.3, 0.4, 0), roomP(s1 + 1.0, 2.3, 0), roomP(s0 + 1.0, 2.3, 0)], "rgba(" + sun + "," + a.toFixed(3) + ")");
}

function drawRoomShell(ctx, g) {
  const { W, D, st } = g, wh = st.wh, SL = 16, tt = 0.16, P = roomP;
  // shadow far below so the room feels like it floats
  const sh = P(W / 2, D / 2, -SL - 70);
  ellipse(ctx, sh[0], sh[1], (W + D) * HW * 0.3, (W + D) * HH * 0.22, "rgba(60,80,130,0.05)");
  // slab
  poly(ctx, [P(-tt, D, 0), P(W, D, 0), P(W, D, -SL), P(-tt, D, -SL)], st.slab[0]);
  poly(ctx, [P(W, -tt, 0), P(W, D, 0), P(W, D, -SL), P(W, -tt, -SL)], st.slab[1]);
  // floor
  for (let i = 0; i < W; i++) for (let j = 0; j < D; j++) {
    const k = hash(i, j, 77);
    poly(ctx, [P(i, j), P(i + 1, j), P(i + 1, j + 1), P(i, j + 1)], st.floor[Math.floor(k * 3)]);
    ctx.strokeStyle = st.line; ctx.lineWidth = 1;
    ctx.beginPath();
    if (st.pattern === "planks") {
      for (const f of [1 / 3, 2 / 3]) { const a = P(i, j + f), b = P(i + 1, j + f); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); }
      const off = 0.25 + k * 0.5, a = P(i + off, j), b = P(i + off, j + 1 / 3); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]);
    } else if (st.pattern === "parquet") {
      for (const f of [0.25, 0.5, 0.75]) {
        const a = (i + j) % 2 ? P(i, j + f) : P(i + f, j), b = (i + j) % 2 ? P(i + 1, j + f) : P(i + f, j + 1);
        ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]);
      }
    }
    ctx.stroke();
    if (st.pattern === "flags" || st.pattern === "parquet") poly(ctx, [P(i, j), P(i + 1, j), P(i + 1, j + 1), P(i, j + 1)], null, st.line, 1.2);
  }
  // walls
  poly(ctx, [P(0, 0, 0), P(W, 0, 0), P(W, 0, wh), P(0, 0, wh)], st.wallR);
  poly(ctx, [P(0, 0, 0), P(0, D, 0), P(0, D, wh), P(0, 0, wh)], st.wallL);
  ROOM_DECOR[g.def.style](ctx, g);
  // baseboards
  wallRect(ctx, "R", 0, W, 0, 6, tone(st.trim, 0.05));
  wallRect(ctx, "L", 0, D, 0, 6, tone(st.trim, -0.08));
  // dollhouse cutaway: wall tops and cut ends
  poly(ctx, [P(-tt, -tt, wh), P(W, -tt, wh), P(W, 0, wh), P(0, 0, wh)], "#f7f2ea");
  poly(ctx, [P(-tt, -tt, wh), P(0, 0, wh), P(0, D, wh), P(-tt, D, wh)], "#efe8dc");
  poly(ctx, [P(W, 0, 0), P(W, -tt, 0), P(W, -tt, wh), P(W, 0, wh)], tone(st.wallR, -0.25));
  poly(ctx, [P(0, D, 0), P(-tt, D, 0), P(-tt, D, wh), P(0, D, wh)], tone(st.wallL, -0.18));
}

const ROOM_DECOR = {
  cottage(ctx, g) {
    const { W, D, wh } = g;
    for (let s = 1.25; s < W; s += 1.25) wallRect(ctx, "R", s - 0.06, s + 0.06, 0, wh, "#9b6c4c");
    for (let s = 1.25; s < D; s += 1.25) if (Math.abs(s - 2.5) > 0.7) wallRect(ctx, "L", s - 0.06, s + 0.06, 0, wh, "#8a5f42");
    wallRect(ctx, "R", 0, W, wh - 16, wh - 9, "#9b6c4c");
    wallRect(ctx, "L", 0, D, wh - 16, wh - 9, "#8a5f42");
    drawWindow(ctx, "R", 2.75, 3.75, 42, 84, { curtain: "#f0b9c4" });
    // a little painting of hills
    wallRect(ctx, "L", 3.55, 4.45, 46, 76, "#8a5d43");
    wallRect(ctx, "L", 3.62, 4.38, 50, 72, "#cfe5f6");
    poly(ctx, [wallPt("L", 3.62, 50), wallPt("L", 4.38, 50), wallPt("L", 4.38, 58), wallPt("L", 4.0, 64), wallPt("L", 3.62, 58)], "#8cc873");
    sunPatch(ctx, 2.75, 3.75);
  },
  windmill(ctx, g) {
    const { W, D, wh } = g;
    const r = mulberry(31);
    for (let k = 0; k < 26; k++) {
      const wall = k % 2 ? "R" : "L", s = 0.2 + r() * ((wall === "R" ? W : D) - 0.4), h = 12 + r() * (wh - 26);
      wallOval(ctx, wall, s, h, 0.16 + r() * 0.12, 4 + r() * 3, null, "rgba(120,110,95,0.22)", 1);
    }
    wallRect(ctx, "R", 0, W, wh - 24, wh - 18, "#8a6a52");
    wallRect(ctx, "L", 0, D, wh - 24, wh - 18, "#7a5d48");
    wallOval(ctx, "R", 2.0, 76, 0.5, 19, "#cfe5f6", "#7a573b", 3);
    const c = wallPt("R", 2.0, 76);
    ctx.strokeStyle = "#7a573b"; ctx.lineWidth = 1.5; ctx.beginPath();
    let a = wallPt("R", 1.5, 76), b = wallPt("R", 2.5, 76); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]);
    a = wallPt("R", 2.0, 57); b = wallPt("R", 2.0, 95); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
    ellipse(ctx, c[0] - 4, c[1] - 2, 8, 3, "rgba(255,255,255,0.8)");
  },
  tower(ctx, g) {
    const { W, D, wh } = g;
    ctx.strokeStyle = "rgba(60,65,95,0.22)"; ctx.lineWidth = 1;
    for (const wall of ["R", "L"]) {
      const len = wall === "R" ? W : D;
      for (let h = 16, row = 0; h < wh; h += 16, row++) {
        let a = wallPt(wall, 0, h), b = wallPt(wall, len, h);
        ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
        for (let s = (row % 2) * 0.35 + 0.35; s < len; s += 0.7) {
          a = wallPt(wall, s, h - 16); b = wallPt(wall, s, h);
          ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
        }
      }
    }
    drawWindow(ctx, "L", 2.2, 3.2, 46, 100, { arch: true, frame: "#5d6382" });
    // star chart
    wallOval(ctx, "R", 2.55, 72, 0.85, 30, "#2c3566", "#c9a04f", 2.5);
    const r = mulberry(8);
    for (let k = 0; k < 14; k++) {
      const an = r() * Math.PI * 2, d = Math.sqrt(r()) * 0.75;
      const p = wallPt("R", 2.55 + Math.cos(an) * d, 72 + Math.sin(an) * d * 27);
      const tw = REDUCED ? 1 : 0.6 + 0.4 * Math.sin(S.t * 2 + k);
      ellipse(ctx, p[0], p[1], 1.4 * tw, 1.4 * tw, "#f4e2a6");
    }
    ctx.strokeStyle = "rgba(244,226,166,0.55)"; ctx.lineWidth = 0.8; ctx.beginPath();
    [[2.1, 80], [2.4, 66], [2.8, 72], [3.05, 58]].forEach(([s, h], k) => { const p = wallPt("R", s, h); k ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]); });
    ctx.stroke();
  },
  library(ctx, g) {
    const { W, D, wh } = g;
    ctx.strokeStyle = "rgba(255,255,255,0.06)"; ctx.lineWidth = 3;
    for (const wall of ["R", "L"]) {
      const len = wall === "R" ? W : D;
      for (let s = 0.25; s < len; s += 0.5) { const a = wallPt(wall, s, 44), b = wallPt(wall, s, wh); ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke(); }
    }
    wallRect(ctx, "R", 0, W, 0, 42, "#8a6142");
    wallRect(ctx, "L", 0, D, 0, 42, "#7a5538");
    for (let s = 0.2; s < W - 0.3; s += 0.8) wallRect(ctx, "R", s, s + 0.6, 9, 34, "#9c7150");
    wallRect(ctx, "R", 0, W, 42, 46, "#6b4a36");
    wallRect(ctx, "L", 0, D, 42, 46, "#5e412f");
    drawWindow(ctx, "R", 3.6, 4.8, 56, 122, { arch: true, frame: "#5e412f", curtain: "#8d3b4a" });
    sunPatch(ctx, 3.6, 4.8);
  },
};

// ---------------------------------------------------------------- fixtures
function flames(ctx, F, v, u0, u1, h0, t) {
  const n = 5;
  for (let k = 0; k < n; k++) {
    const u = u0 + (u1 - u0) * ((k + 0.5) / n), fl = REDUCED ? 0.8 : 0.65 + 0.35 * Math.sin(t * 9 + k * 1.7);
    const base = F.pt(u, v, h0), w = 4.2, h = (11 + (k % 2) * 6) * fl;
    poly(ctx, [[base[0] - w, base[1]], [base[0] + w, base[1]], [base[0] + 0.6, base[1] - h]], k % 2 ? "#ffb347" : "#ff8a3d");
    poly(ctx, [[base[0] - w * 0.5, base[1]], [base[0] + w * 0.5, base[1]], [base[0], base[1] - h * 0.55]], "#ffe08a");
  }
}

const DRAW_FIX = {
  fireplace(ctx, F, t, g) {
    const glowAt = F.pt(0.5, 1.2, 0);
    glow(ctx, glowAt[0], glowAt[1], 70, "255,170,90", REDUCED ? 0.18 : 0.15 + Math.sin(t * 5) * 0.03);
    light(ctx, glowAt[0], glowAt[1] - 10, 120, "255,150,80", REDUCED ? 0.75 : 0.7 + Math.sin(t * 5) * 0.08);
    F.box(0, 1, 0, 0.75, 0, 4, "#8f877e");
    F.box(0.05, 0.95, 0, 0.55, 4, 46, "#bdb4a8");
    F.front(0.22, 0.78, 4, 30, 0.551, "#3a2a25");
    flames(ctx, F, 0.5, 0.3, 0.7, 6, t);
    F.box(0, 1, 0, 0.63, 46, 51, "#8a5d43");
    F.box(0.22, 0.78, 0, 0.32, 51, g.wh, "#b3aa9e");
    ctx.save(); ctx.globalAlpha = 0.9;
    [[0.25, "#d9b56f"], [0.7, "#7fb3c9"]].forEach(([u, c]) => { const p = F.pt(u, 0.4, 51); poly(ctx, [[p[0] - 3, p[1]], [p[0] + 3, p[1]], [p[0] + 2.4, p[1] - 9], [p[0] - 2.4, p[1] - 9]], c); });
    ctx.restore();
  },
  millstone(ctx, F, t, g) {
    const c = F.pt(0.5, 0.5, 0), rx = 46, ry = 23;
    ellipse(ctx, c[0], c[1] + 2, rx + 4, ry + 3, "rgba(40,40,50,0.15)");
    // wooden platform, with a sack of flour at the back
    F.box(0.05, 0.95, 0.05, 0.95, 0, 6, "#9b6c4c");
    const sk = F.pt(0.86, 0.14, 6);
    ellipse(ctx, sk[0], sk[1] - 9, 9, 11, "#e9dfc9"); ellipse(ctx, sk[0], sk[1] - 20, 5, 3, "#d8ccb2");
    ctx.strokeStyle = "#b9a98a"; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.moveTo(sk[0] - 4, sk[1] - 18); ctx.lineTo(sk[0] + 4, sk[1] - 18); ctx.stroke();
    // lower stone
    ellipse(ctx, c[0], c[1] - 6, rx * 0.8, ry * 0.8, "#8f8a82");
    ctx.fillStyle = "#a9a49b"; ctx.fillRect(c[0] - rx * 0.8, c[1] - 18, rx * 1.6, 12);
    ellipse(ctx, c[0], c[1] - 18, rx * 0.8, ry * 0.8, "#c3beb4");
    // upper (turning) stone
    ctx.fillStyle = "#9f9a91"; ctx.fillRect(c[0] - rx * 0.74, c[1] - 27, rx * 1.48, 9);
    ellipse(ctx, c[0], c[1] - 27, rx * 0.74, ry * 0.74, "#d1ccc2");
    const an = REDUCED ? 0.3 : t * 0.5;
    ctx.strokeStyle = "rgba(90,85,78,0.45)"; ctx.lineWidth = 1.2;
    for (let k = 0; k < 8; k++) {
      const a = an + (k * Math.PI) / 4;
      ctx.beginPath(); ctx.moveTo(c[0] + Math.cos(a) * rx * 0.2, c[1] - 27 + Math.sin(a) * ry * 0.2);
      ctx.lineTo(c[0] + Math.cos(a) * rx * 0.7, c[1] - 27 + Math.sin(a) * ry * 0.7); ctx.stroke();
    }
    ellipse(ctx, c[0], c[1] - 27, 5, 2.5, "#6e6860");
    // hopper and shaft
    poly(ctx, [[c[0] - 14, c[1] - 50], [c[0] + 14, c[1] - 50], [c[0] + 5, c[1] - 32], [c[0] - 5, c[1] - 32]], "#a77b52");
    poly(ctx, [[c[0], c[1] - 50], [c[0] + 14, c[1] - 50], [c[0] + 5, c[1] - 32], [c[0], c[1] - 32]], "#8f6845");
    ctx.fillStyle = "#6b4a3a"; ctx.fillRect(c[0] - 3, c[1] - g.wh - 4, 6, g.wh - 46);
    const gy = c[1] - g.wh + 26;
    ctx.strokeStyle = "#7a573b"; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.ellipse(c[0], gy, 26, 9, 0, 0, Math.PI * 2); ctx.stroke();
    ctx.lineWidth = 2;
    for (let k = 0; k < 12; k++) {
      const a = (REDUCED ? 0 : t * 0.5) + (k * Math.PI) / 6;
      const x = c[0] + Math.cos(a) * 26, y = gy + Math.sin(a) * 9;
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, y - 5); ctx.stroke();
    }
    ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(c[0] - 26, gy); ctx.lineTo(c[0] + 26, gy); ctx.stroke();
  },
  telescope(ctx, F, t) {
    const c = F.pt(0.55, 0.55, 0);
    ellipse(ctx, c[0], c[1] + 2, 20, 9, "rgba(30,30,60,0.15)");
    ctx.strokeStyle = "#5a4334"; ctx.lineWidth = 2.5; ctx.lineCap = "round";
    [F.pt(0.2, 0.85, 0), F.pt(0.9, 0.8, 0), F.pt(0.55, 0.15, 0)].forEach((p) => {
      ctx.beginPath(); ctx.moveTo(p[0], p[1]); ctx.lineTo(c[0], c[1] - 38); ctx.stroke();
    });
    ctx.strokeStyle = "#b8893e"; ctx.lineWidth = 10;
    ctx.beginPath(); ctx.moveTo(c[0] + 14, c[1] - 30); ctx.lineTo(c[0] - 22, c[1] - 66); ctx.stroke();
    ctx.strokeStyle = "#e3bf72"; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.moveTo(c[0] + 12, c[1] - 33); ctx.lineTo(c[0] - 20, c[1] - 65); ctx.stroke();
    ctx.strokeStyle = "#8a6430"; ctx.lineWidth = 12;
    ctx.beginPath(); ctx.moveTo(c[0] - 20, c[1] - 64); ctx.lineTo(c[0] - 26, c[1] - 70); ctx.stroke();
    ellipse(ctx, c[0] + 15, c[1] - 29, 3, 3, "#3a3550");
  },
  shelves(ctx, F, t) {
    F.box(0, 1, 0, 0.42, 0, 110, "#5e412f");
    const r = mulberry(101), cols = ["#8d3b4a", "#2f4a7a", "#5f8f61", "#c9a04f", "#7a4f8a", "#b8623f", "#3d6b66", "#e3d6bb"];
    for (let lvl = 0; lvl < 5; lvl++) {
      const h0 = 6 + lvl * 21;
      F.front(0, 1, h0 - 3, h0, 0.425, "#6b4a36");
      for (let u = 0.012; u < 0.985;) {
        const w = 0.012 + r() * 0.016, bh = 11 + r() * 7;
        if (r() > 0.06) F.front(u, Math.min(0.985, u + w), h0, h0 + bh, 0.43, cols[Math.floor(r() * cols.length)]);
        u += w + 0.002;
      }
    }
    F.front(0, 1, 107, 110, 0.425, "#6b4a36");
    // rolling ladder
    ctx.strokeStyle = "#a77b52"; ctx.lineWidth = 2.2;
    const a0 = F.pt(0.62, 0.95, 0), a1 = F.pt(0.62, 0.45, 104), b0 = F.pt(0.7, 0.95, 0), b1 = F.pt(0.7, 0.45, 104);
    ctx.beginPath(); ctx.moveTo(a0[0], a0[1]); ctx.lineTo(a1[0], a1[1]); ctx.moveTo(b0[0], b0[1]); ctx.lineTo(b1[0], b1[1]); ctx.stroke();
    ctx.lineWidth = 1.5;
    for (let k = 1; k < 8; k++) {
      const f = k / 8, p = [lerp(a0[0], a1[0], f), lerp(a0[1], a1[1], f)], q = [lerp(b0[0], b1[0], f), lerp(b0[1], b1[1], f)];
      ctx.beginPath(); ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1]); ctx.stroke();
    }
  },
};

// --------------------------------------------------------------- furniture
function legs(F, u0, u1, v0, v1, h, c) {
  const w = 0.07;
  F.boxes([[u0, u0 + w, v0, v0 + w, 0, h, c], [u1 - w, u1, v0, v0 + w, 0, h, c], [u0, u0 + w, v1 - w, v1, 0, h, c], [u1 - w, u1, v1 - w, v1, 0, h, c]]);
}

const DRAW_FURN = {
  armchair(ctx, F) {
    legs(F, 0.12, 0.88, 0.15, 0.92, 5, "#5e412f");
    F.boxes([[0.1, 0.9, 0.12, 0.34, 5, 36, "#d88c7a"], [0.08, 0.24, 0.2, 0.92, 5, 22, "#d0806e"], [0.24, 0.76, 0.3, 0.92, 5, 16, "#d88c7a"], [0.76, 0.92, 0.2, 0.92, 5, 22, "#d0806e"]]);
    F.box(0.26, 0.74, 0.34, 0.9, 16, 19, "#e9a898");
  },
  sofa(ctx, F) {
    legs(F, 0.05, 0.95, 0.15, 0.92, 5, "#5e412f");
    F.boxes([[0.04, 0.96, 0.1, 0.34, 5, 36, "#4f8f91"], [0.02, 0.1, 0.2, 0.94, 5, 23, "#468385"], [0.1, 0.9, 0.3, 0.94, 5, 16, "#4f8f91"], [0.9, 0.98, 0.2, 0.94, 5, 23, "#468385"]]);
    F.box(0.12, 0.49, 0.34, 0.9, 16, 20, "#6aaeb0");
    F.box(0.51, 0.88, 0.34, 0.9, 16, 20, "#6aaeb0");
    F.box(0.14, 0.26, 0.31, 0.37, 18, 29, "#f2c46d");
    F.box(0.74, 0.86, 0.31, 0.37, 18, 29, "#e8a0a8");
  },
  bed(ctx, F) {
    F.box(0.04, 0.98, 0.06, 0.94, 0, 10, "#8a5d43");
    F.box(0.06, 0.96, 0.08, 0.92, 10, 18, "#f6f1e7");
    F.box(0.28, 0.97, 0.06, 0.94, 14, 20, "#e8a0a8");
    const cols = ["#f2c46d", "#8fb8de", "#e8a0a8", "#9fcf94"];
    for (let x = 0; x < 6; x++) for (let y = 0; y < 3; y++) {
      if ((x + y) % 2) F.flat(0.3 + x * 0.11, 0.1 + y * 0.28, 0.3 + (x + 1) * 0.11, 0.1 + (y + 1) * 0.28, 20.1, cols[(x + y * 2) % 4]);
    }
    F.box(0.08, 0.26, 0.16, 0.84, 18, 24, "#ffffff");
    F.box(0, 0.06, 0.04, 0.96, 0, 42, "#7a5039");
  },
  table(ctx, F) {
    legs(F, 0.12, 0.88, 0.12, 0.88, 26, "#7a5039");
    F.box(0.06, 0.94, 0.06, 0.94, 26, 30, "#a3714c");
    F.flat(0.25, 0.25, 0.75, 0.75, 30.2, "rgba(255,255,255,0.75)");
    const c = F.pt(0.5, 0.5, 30);
    ctx.fillStyle = "#7fb3c9"; ctx.fillRect(c[0] - 3.5, c[1] - 12, 7, 12);
    ellipse(ctx, c[0], c[1] - 12, 3.5, 1.6, "#a8d0de");
    [[-6, -18, "#f5b4c9"], [1, -21, "#ffd86b"], [6, -17, "#ffffff"], [-1, -15, "#f59fb8"]].forEach(([dx, dy, col]) => ellipse(ctx, c[0] + dx, c[1] + dy, 3, 2.6, col));
    [[0.3, 0.3], [0.7, 0.7]].forEach(([u, v]) => { const p = F.pt(u, v, 30.4); ellipse(ctx, p[0], p[1], 6, 3, "#f8f6f0"); ellipse(ctx, p[0], p[1], 3.5, 1.7, "#e6e0d2"); });
  },
  sidetable(ctx, F) {
    const c = F.pt(0.5, 0.5, 0);
    ellipse(ctx, c[0], c[1], 9, 4.5, "#7a5039");
    ctx.fillStyle = "#8a5d43"; ctx.fillRect(c[0] - 2, c[1] - 22, 4, 22);
    ellipse(ctx, c[0], c[1] - 23, 15, 7.5, "#8a5d43");
    ellipse(ctx, c[0], c[1] - 25, 15, 7.5, "#b07e56");
    ellipse(ctx, c[0] + 2, c[1] - 26, 5, 2.4, "#f8f6f0");
    ctx.fillStyle = "#f8f6f0"; ctx.fillRect(c[0] - 1, c[1] - 32, 6, 6);
    ellipse(ctx, c[0] + 2, c[1] - 32, 3, 1.3, "#b98b5e");
    ctx.strokeStyle = "#f8f6f0"; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.arc(c[0] + 6, c[1] - 29, 2, -1.2, 1.2); ctx.stroke();
  },
  bookshelf(ctx, F) {
    F.box(0.06, 0.94, 0.05, 0.45, 0, 76, "#7a5039");
    const r = mulberry(F.i * 7 + F.j * 13 + 5), cols = ["#8d3b4a", "#2f4a7a", "#5f8f61", "#c9a04f", "#7a4f8a", "#b8623f", "#e3d6bb"];
    for (let lvl = 0; lvl < 3; lvl++) {
      const h0 = 6 + lvl * 23;
      F.front(0.06, 0.94, h0 - 3, h0, 0.455, "#5e412f");
      for (let u = 0.1; u < 0.9;) {
        const w = 0.04 + r() * 0.05, bh = 12 + r() * 7;
        if (r() > 0.1) F.front(u, Math.min(0.9, u + w), h0, h0 + bh, 0.46, cols[Math.floor(r() * cols.length)]);
        u += w + 0.006;
      }
    }
    F.front(0.06, 0.94, 73, 76, 0.455, "#5e412f");
  },
  lamp(ctx, F, t) {
    const c = F.pt(0.5, 0.5, 0);
    glow(ctx, c[0], c[1] - 56, 60, "255,214,140", REDUCED ? 0.28 : 0.26 + Math.sin(t * 1.8 + F.i) * 0.03);
    light(ctx, c[0], c[1] - 30, 105, "255,205,145", 0.7);
    ellipse(ctx, c[0], c[1], 9, 4.5, "#4a3a32");
    ctx.fillStyle = "#4a3a32"; ctx.fillRect(c[0] - 1.3, c[1] - 52, 2.6, 52);
    poly(ctx, [[c[0] - 13, c[1] - 46], [c[0] + 13, c[1] - 46], [c[0] + 8, c[1] - 64], [c[0] - 8, c[1] - 64]], "#f6e3b4");
    poly(ctx, [[c[0], c[1] - 46], [c[0] + 13, c[1] - 46], [c[0] + 8, c[1] - 64], [c[0], c[1] - 64]], "#e9cf95");
    ellipse(ctx, c[0], c[1] - 46, 13, 3, "#ffe7a6");
  },
  plant(ctx, F, t) {
    const c = F.pt(0.5, 0.5, 0);
    ellipse(ctx, c[0] + 2, c[1] + 2, 12, 5, "rgba(40,30,30,0.15)");
    poly(ctx, [[c[0] - 10, c[1] - 16], [c[0] + 10, c[1] - 16], [c[0] + 7, c[1]], [c[0] - 7, c[1]]], "#c8704d");
    poly(ctx, [[c[0], c[1] - 16], [c[0] + 10, c[1] - 16], [c[0] + 7, c[1]], [c[0], c[1]]], "#ab5c3e");
    ellipse(ctx, c[0], c[1] - 16, 10, 3.5, "#6e4a33");
    const sway = REDUCED ? 0 : Math.sin(t * 0.9 + F.j) * 0.04;
    const leaf = (an, len, col) => {
      ctx.save(); ctx.translate(c[0], c[1] - 17); ctx.rotate(an + sway);
      ctx.strokeStyle = "#4a7f45"; ctx.lineWidth = 1.3; ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, -len * 0.55); ctx.stroke();
      ctx.translate(0, -len * 0.55);
      ctx.beginPath(); ctx.moveTo(0, 0);
      ctx.bezierCurveTo(-len * 0.42, -len * 0.12, -len * 0.36, -len * 0.62, 0, -len * 0.75);
      ctx.bezierCurveTo(len * 0.36, -len * 0.62, len * 0.42, -len * 0.12, 0, 0);
      ctx.fillStyle = col; ctx.fill();
      ctx.strokeStyle = "rgba(255,255,255,0.3)"; ctx.lineWidth = 0.8;
      ctx.beginPath(); ctx.moveTo(0, -1); ctx.lineTo(0, -len * 0.7); ctx.stroke();
      ctx.strokeStyle = tone(col, -0.25); ctx.lineWidth = 1.2;
      for (const k of [0.3, 0.5]) { ctx.beginPath(); ctx.moveTo(len * 0.3, -len * k); ctx.lineTo(len * 0.14, -len * (k - 0.02)); ctx.stroke(); }
      ctx.restore();
    };
    [[-1.15, 24, "#4f9a5a"], [1.1, 22, "#4f9a5a"], [-0.55, 30, "#5fae68"], [0.5, 28, "#5fae68"], [0.02, 34, "#6cbd73"]].forEach(([an, len, col]) => leaf(an, len, col));
  },
  desk(ctx, F) {
    F.boxes([[0.05, 0.13, 0.15, 0.88, 0, 28, "#6b4a36"], [0.6, 0.95, 0.12, 0.9, 0, 28, "#7a5039"]]);
    F.front(0.63, 0.92, 16, 25, 0.905, "#8a5d43");
    F.front(0.63, 0.92, 4, 13, 0.905, "#8a5d43");
    F.box(0.02, 0.98, 0.08, 0.95, 28, 31, "#9b6a43");
    F.flat(0.25, 0.35, 0.5, 0.8, 31.2, "#f8f6f0");
    F.flat(0.28, 0.4, 0.52, 0.85, 31.4, "#efe9dc");
    const p = F.pt(0.8, 0.3, 31);
    ellipse(ctx, p[0], p[1], 5, 2.2, "#c9a04f");
    ctx.fillStyle = "#c9a04f"; ctx.fillRect(p[0] - 0.8, p[1] - 12, 1.6, 12);
    poly(ctx, [[p[0] - 9, p[1] - 11], [p[0] + 9, p[1] - 11], [p[0] + 6, p[1] - 17], [p[0] - 6, p[1] - 17]], "#3f8a5c");
    glow(ctx, p[0], p[1] - 6, 22, "255,230,160", 0.3);
    light(ctx, p[0], p[1] - 6, 60, "255,225,160", 0.8);
  },
  globe(ctx, F, t) {
    const c = F.pt(0.5, 0.5, 0);
    ctx.strokeStyle = "#6b4a36"; ctx.lineWidth = 2;
    [[-9, 3], [9, 3], [0, -4]].forEach(([dx, dy]) => { ctx.beginPath(); ctx.moveTo(c[0] + dx, c[1] + dy); ctx.lineTo(c[0], c[1] - 14); ctx.stroke(); });
    const gy = c[1] - 30, r = 13;
    ctx.save(); ctx.beginPath(); ctx.arc(c[0], gy, r, 0, 7); ctx.clip();
    ctx.fillStyle = "#6fa8d6"; ctx.fillRect(c[0] - r, gy - r, r * 2, r * 2);
    const sp = REDUCED ? 0 : (t * 6) % 52;
    [[-20, -4, 9, 6], [6, 3, 7, 5], [18, -6, 6, 8], [32, 2, 8, 6]].forEach(([dx, dy, w, h]) => {
      const x = (((dx + sp) % 52) + 52) % 52 - 26;
      ellipse(ctx, c[0] + x, gy + dy, w, h, "#8fc47a");
      ellipse(ctx, c[0] + x - 52, gy + dy, w, h, "#8fc47a");
    });
    const hl = ctx.createRadialGradient(c[0] - 4, gy - 5, 1, c[0], gy, r);
    hl.addColorStop(0, "rgba(255,255,255,0.45)"); hl.addColorStop(1, "rgba(20,30,70,0.25)");
    ctx.fillStyle = hl; ctx.fillRect(c[0] - r, gy - r, r * 2, r * 2);
    ctx.restore();
    ctx.strokeStyle = "#c9a04f"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(c[0], gy, r + 3, Math.PI * 0.6, Math.PI * 2.4); ctx.stroke();
  },
  petbed(ctx, F) {
    const c = F.pt(0.5, 0.5, 0);
    ellipse(ctx, c[0], c[1] + 1, 22, 11, "rgba(60,40,80,0.12)");
    ellipse(ctx, c[0], c[1] - 3, 21, 10.5, "#9d86d6");
    ellipse(ctx, c[0], c[1] - 5, 15, 7, "#d9ccf5");
    ellipse(ctx, c[0], c[1] - 4.5, 12, 5.5, "#cbbcf0");
  },
};

// -------------------------------------------------------------------- rugs
// Patterns are laid out in footprint space, so they turn with the rug.
function rugFringe(F, h, col) {
  const ctx = F.ctx;
  ctx.strokeStyle = col; ctx.lineWidth = 1;
  for (const u of [0.015, 0.985]) {
    for (let v = 0.08; v <= 0.92; v += 0.035) {
      const p = F.pt(u, v, h), q = F.pt(u < 0.5 ? -0.02 : 1.02, v, h);
      ctx.beginPath(); ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1]); ctx.stroke();
    }
  }
}
function diamond(F, uc, vc, ru, rv, h, fill, stroke) { F.uv([[uc, vc - rv], [uc + ru, vc], [uc, vc + rv], [uc - ru, vc]], h, fill, stroke, 1); }

const DRAW_RUG = {
  kilim(ctx, F) {
    const h = 0.5, L = F.rot ? F.lb : F.la;  // length in tiles
    const ar = 1 / L;                         // keeps motifs square-ish
    rugFringe(F, h, "#efe3c8");
    F.flat(0.03, 0.1, 0.97, 0.9, h, "#b8423a");
    F.flat(0.03, 0.1, 0.97, 0.2, h, "#2f4a7a");
    F.flat(0.03, 0.8, 0.97, 0.9, h, "#2f4a7a");
    F.flat(0.03, 0.22, 0.97, 0.26, h, "#e0a33a");
    F.flat(0.03, 0.74, 0.97, 0.78, h, "#e0a33a");
    for (let k = 0; k < 3 * L; k++) {
      const uc = 0.03 + (k + 0.5) * (0.94 / (3 * L));
      diamond(F, uc, 0.5, 0.11 * ar * 1.6, 0.22, h, k % 2 ? "#efe3c8" : "#2f4a7a");
      diamond(F, uc, 0.5, 0.06 * ar * 1.6, 0.12, h, k % 2 ? "#b8423a" : "#e0a33a");
      diamond(F, uc, 0.5, 0.02 * ar * 1.6, 0.04, h, "#efe3c8");
    }
    for (let k = 0; k < 9 * L; k++) {
      const u = 0.03 + (k + 0.5) * (0.94 / (9 * L));
      diamond(F, u, 0.15, 0.012, 0.03, h, "#efe3c8");
      diamond(F, u, 0.85, 0.012, 0.03, h, "#efe3c8");
    }
  },
  oushak(ctx, F) {
    const h = 0.5;
    rugFringe(F, h, "#f3ead8");
    F.flat(0.03, 0.04, 0.97, 0.96, h, "#d39a7c");
    F.flat(0.1, 0.11, 0.9, 0.89, h, "#efe2cc");
    F.flat(0.13, 0.14, 0.87, 0.86, h, "#c98a6b");
    for (let k = 0; k < 10; k++) {
      const s = (k + 0.5) / 10;
      ellipseUV(F, 0.065, 0.05 + s * 0.9, 0.018, 0.018, h, "#9db08a");
      ellipseUV(F, 0.935, 0.05 + s * 0.9, 0.018, 0.018, h, "#9db08a");
      ellipseUV(F, 0.05 + s * 0.9, 0.075, 0.018, 0.018, h, "#8aa0b8");
      ellipseUV(F, 0.05 + s * 0.9, 0.925, 0.018, 0.018, h, "#8aa0b8");
    }
    diamond(F, 0.5, 0.5, 0.3, 0.3, h, "#efe2cc");
    diamond(F, 0.5, 0.5, 0.22, 0.22, h, "#9db08a");
    ellipseUV(F, 0.5, 0.5, 0.13, 0.13, h, "#efe2cc");
    ellipseUV(F, 0.5, 0.5, 0.07, 0.07, h, "#8aa0b8");
    for (const [u, v] of [[0.13, 0.14], [0.87, 0.14], [0.13, 0.86], [0.87, 0.86]]) {
      F.uv([[u, v], [u + (u < 0.5 ? 0.14 : -0.14), v], [u, v + (v < 0.5 ? 0.14 : -0.14)]], h, "#efe2cc");
    }
    // soft wear: lighter patches that make it look loved
    ellipseUV(F, 0.38, 0.6, 0.12, 0.08, h + 0.05, "rgba(255,248,236,0.16)");
  },
  hereke(ctx, F, t) {
    const h = 0.5;
    rugFringe(F, h, "#f6efdf");
    F.flat(0.025, 0.025, 0.975, 0.975, h, "#23305a");
    F.flat(0.05, 0.05, 0.95, 0.95, h, "#efe3c8");
    F.flat(0.06, 0.06, 0.94, 0.94, h, "#23305a");
    for (let k = 0; k < 16; k++) {
      const s = 0.08 + (k + 0.5) * (0.84 / 16);
      for (const [u, v] of [[s, 0.1], [s, 0.9], [0.1, s], [0.9, s]]) diamond(F, u, v, 0.022, 0.022, h, k % 2 ? "#d8a845" : "#9c2233");
    }
    F.flat(0.14, 0.14, 0.86, 0.86, h, "#efe3c8");
    F.flat(0.15, 0.15, 0.85, 0.85, h, "#9c2233");
    // field: little rosettes on a lattice
    for (let x = 0; x < 6; x++) for (let y = 0; y < 6; y++) {
      const u = 0.2 + x * 0.12, v = 0.2 + y * 0.12;
      if (Math.abs(u - 0.5) + Math.abs(v - 0.5) < 0.3) continue;
      diamond(F, u, v, 0.03, 0.03, h, (x + y) % 2 ? "#d8a845" : "#e7d2a6");
      ellipseUV(F, u, v, 0.008, 0.008, h, "#23305a");
    }
    // corner spandrels
    for (const [u, v] of [[0.15, 0.15], [0.85, 0.15], [0.15, 0.85], [0.85, 0.85]]) {
      const du = u < 0.5 ? 0.17 : -0.17, dv = v < 0.5 ? 0.17 : -0.17;
      F.uv([[u, v], [u + du, v], [u, v + dv]], h, "#23305a");
      F.uv([[u, v], [u + du * 0.6, v], [u, v + dv * 0.6]], h, "#d8a845");
    }
    // the medallion
    diamond(F, 0.5, 0.5, 0.3, 0.3, h, "#23305a");
    diamond(F, 0.5, 0.5, 0.26, 0.26, h, "#d8a845");
    for (let k = 0; k < 8; k++) {
      const an = (k / 8) * Math.PI * 2;
      ellipseUV(F, 0.5 + Math.cos(an) * 0.15, 0.5 + Math.sin(an) * 0.15, 0.04, 0.04, h, "#9c2233");
    }
    ellipseUV(F, 0.5, 0.5, 0.12, 0.12, h, "#efe3c8");
    diamond(F, 0.5, 0.5, 0.09, 0.09, h, "#9c2233");
    ellipseUV(F, 0.5, 0.5, 0.035, 0.035, h, "#d8a845");
    // a silk sheen that drifts across
    const sweep = REDUCED ? 0.4 : (Math.sin(t * 0.35) + 1) / 2;
    F.uv([[sweep - 0.25, 0.03], [sweep - 0.1, 0.03], [sweep + 0.25, 0.97], [sweep + 0.1, 0.97]].map(([u, v]) => [clamp(u, 0.03, 0.97), v]), h + 0.1, "rgba(255,250,235,0.10)");
  },
};
function ellipseUV(F, uc, vc, ru, rv, h, fill) {
  const pts = [];
  for (let k = 0; k < 16; k++) { const an = (k / 16) * Math.PI * 2; pts.push([uc + Math.cos(an) * ru, vc + Math.sin(an) * rv]); }
  F.uv(pts, h, fill);
}

// Height above the floor, for hover and remove hit tests.
const FURN_HEIGHT = { armchair: 36, sofa: 36, bed: 42, table: 50, sidetable: 34, bookshelf: 76, lamp: 66,
  plant: 50, desk: 46, globe: 46, petbed: 10, kilim: 2, oushak: 2, hereke: 2 };

function drawFurniture(ctx, type, P, it, t) {
  const spec = S.rules.furniture[type];
  if (!spec) return;
  const F = makeF(ctx, P, it.i, it.j, spec.size, it.rot || 0);
  ctx.save();
  (spec.layer === "rug" ? DRAW_RUG : DRAW_FURN)[type](ctx, F, t);
  ctx.restore();
}

function drawFixture(ctx, fx, P, t, g) {
  const F = makeF(ctx, P, fx.i, fx.j, fx.size, fx.rot || 0);
  ctx.save(); DRAW_FIX[fx.type](ctx, F, t, g); ctx.restore();
}

// ------------------------------------------------------- depth ordering
// Objects carry lattice ranges [i0,i1) x [j0,j1). A is behind B when it ends
// before B starts along one axis while overlapping on the other.
function depthSort(objs) {
  const n = objs.length;
  if (n < 2) return objs;
  const ov = (a0, a1, b0, b1) => a0 < b1 - 1e-6 && b0 < a1 - 1e-6;
  const behind = (A, B) => (A.i1 <= B.i0 + 1e-6 && ov(A.j0, A.j1, B.j0, B.j1)) || (A.j1 <= B.j0 + 1e-6 && ov(A.i0, A.i1, B.i0, B.i1));
  const indeg = new Array(n).fill(0), out = objs.map(() => []);
  for (let x = 0; x < n; x++) for (let y = 0; y < n; y++) {
    if (x !== y && behind(objs[x], objs[y])) { out[x].push(y); indeg[y]++; }
  }
  const key = (o) => o.i0 + o.i1 + o.j0 + o.j1;
  const ready = [], res = [], used = new Array(n).fill(false);
  for (let x = 0; x < n; x++) if (!indeg[x]) ready.push(x);
  while (res.length < n) {
    if (!ready.length) {  // a cycle (shouldn't happen with valid layouts): fall back to depth
      let best = -1; for (let x = 0; x < n; x++) if (!used[x] && (best < 0 || key(objs[x]) < key(objs[best]))) best = x;
      ready.push(best);
    }
    ready.sort((a, b) => key(objs[b]) - key(objs[a]));
    const x = ready.pop();
    if (used[x]) continue;
    used[x] = true; res.push(objs[x]);
    out[x].forEach((y) => { if (--indeg[y] === 0 && !used[y]) ready.push(y); });
  }
  return res;
}

// ----------------------------------------------------------------- animals
// Drawn in side view at the ground point, facing +x. The caller mirrors for -x.
const COATS = {
  cat: [["#e59a52", "#c97a36"], ["#9aa0ad", "#7c8290"], ["#3d3a44", "#2b2930"], ["#efe0c4", "#d8c3a0"], ["#f4f1ec", "#d9d2c8"]],
  rabbit: [["#f4f1ec", "#e2dcd2"], ["#b08a68", "#977253"], ["#a9a6a3", "#8f8c89"], ["#5f4b3f", "#4a3a30"]],
  squirrel: [["#c8733e", "#a95d2f"], ["#9a9086", "#80776e"]],
  raccoon: [["#8e8a8a", "#6f6b6b"]],
  porcupine: [["#7a5a45", "#5a4334"], ["#8a7058", "#6a5442"]],
};
function coat(type, id) { const list = COATS[type]; return list[Math.floor(hash(id, 3, 11) * list.length)]; }

function legLine(ctx, x, y0, y1, w, col) { ctx.strokeStyle = col; ctx.lineWidth = w; ctx.lineCap = "round"; ctx.beginPath(); ctx.moveTo(x, y0); ctx.lineTo(x, y1); ctx.stroke(); }
function eye(ctx, x, y, closed) {
  if (closed) { ctx.strokeStyle = "#2b2930"; ctx.lineWidth = 0.9; ctx.beginPath(); ctx.arc(x, y - 0.4, 1, 0.2, Math.PI - 0.2); ctx.stroke(); }
  else { ellipse(ctx, x, y, 0.95, 1.1, "#2b2930"); ellipse(ctx, x + 0.3, y - 0.4, 0.3, 0.3, "#ffffff"); }
}

const DRAW_ANIMAL = {
  cat(ctx, s, c) {
    const [fur, dark] = c, p = s.phase, t = S.t;
    if (s.state === "sleep") {
      ellipse(ctx, 0, -4.5, 8.5, 4.6, fur);
      ctx.strokeStyle = dark; ctx.lineWidth = 2.2; ctx.beginPath(); ctx.arc(1, -3, 7.5, 0.1, 1.9); ctx.stroke();
      ellipse(ctx, 5.5, -5.2, 3.8, 3.3, fur);
      poly(ctx, [[3.6, -7.4], [4.6, -10], [6, -7.6]], fur); poly(ctx, [[6.2, -7.8], [7.8, -9.8], [8.4, -6.8]], fur);
      eye(ctx, 7, -5.2, true);
      return;
    }
    const sit = s.state === "sit" || s.state === "groom";
    // tail
    const sway = Math.sin(t * 2.2 + s.seed * 6) * 2;
    ctx.strokeStyle = fur; ctx.lineWidth = 2.4; ctx.lineCap = "round";
    ctx.beginPath();
    if (sit) { ctx.moveTo(-3, -2); ctx.quadraticCurveTo(-9, -1, -7 + sway * 0.3, -6); }
    else { ctx.moveTo(-7, -8.5); ctx.quadraticCurveTo(-12, -10, -11 + sway * 0.5, -16); }
    ctx.stroke();
    if (sit) {
      legLine(ctx, 1.5, -4, 0, 2, dark);
      ellipse(ctx, 0, -7, 5.2, 6.6, fur);
      ellipse(ctx, 2, -6, 2.8, 4.2, tone(fur, 0.18));
      legLine(ctx, 3.5, -4, 0, 2, fur);
    } else {
      const sw = s.state === "walk" ? Math.sin(p) * 2.2 : 0;
      legLine(ctx, -4.5 - sw, -6, 0, 2, dark); legLine(ctx, 4 + sw, -6, 0, 2, dark);
      ellipse(ctx, 0, -8, 8.2, 4.4, fur);
      legLine(ctx, -3 + sw, -6, 0, 2, fur); legLine(ctx, 5.5 - sw, -6, 0, 2, fur);
      ctx.strokeStyle = dark; ctx.lineWidth = 1.1;
      for (const x of [-3.5, -0.5, 2.5]) { ctx.beginPath(); ctx.moveTo(x, -12); ctx.quadraticCurveTo(x + 1, -9, x, -7); ctx.stroke(); }
    }
    const hx = sit ? 3 : 8, hy = sit ? -15 : -12.5 + (s.state === "walk" ? Math.sin(p * 2) * 0.3 : 0);
    const lick = s.state === "groom" ? Math.max(0, Math.sin(t * 5)) * 1.5 : 0;
    ellipse(ctx, hx, hy + lick, 4.2, 3.8, fur);
    poly(ctx, [[hx - 3.4, hy - 1.5 + lick], [hx - 2.6, hy - 6 + lick], [hx - 0.4, hy - 3.2 + lick]], fur);
    poly(ctx, [[hx + 0.6, hy - 3.4 + lick], [hx + 2.6, hy - 6 + lick], [hx + 3.6, hy - 1.6 + lick]], fur);
    poly(ctx, [[hx - 2.6, hy - 2.5 + lick], [hx - 2.3, hy - 4.6 + lick], [hx - 1.2, hy - 3.2 + lick]], "#f2b8b8");
    eye(ctx, hx + 1.6, hy - 0.4 + lick, s.state === "groom");
    ellipse(ctx, hx + 3.8, hy + 1 + lick, 0.8, 0.6, "#e8908f");
  },

  rabbit(ctx, s, c) {
    const [fur, dark] = c, t = S.t;
    const hop = s.state === "walk" ? Math.abs(Math.sin(s.phase * 0.5)) : 0;
    const lift = -hop * 6;
    ctx.save(); ctx.translate(0, lift);
    const stretch = 1 + hop * 0.12;
    ellipse(ctx, -2.5, -4, 4.5, 3.6, dark);
    ellipse(ctx, 0, -6, 7 * stretch, 5.4 / stretch, fur);
    ellipse(ctx, -7, -7.5, 2.4, 2.4, "#ffffff");
    ellipse(ctx, 4, -1.5, 2.4, 1.2, fur);
    const sniff = s.state === "sniff" ? Math.sin(t * 14) * 0.4 : 0;
    const hx = 6, hy = -10;
    const earBack = s.state === "walk" ? 0.5 : 0.15 + Math.sin(t * 1.3 + s.seed * 5) * 0.08;
    for (const [dx, k] of [[-1.2, 0], [1, 1]]) {
      ctx.save(); ctx.translate(hx + dx - 1, hy - 3); ctx.rotate(-earBack - k * 0.12);
      ellipse(ctx, 0, -5, 1.8, 5.4, k ? fur : dark);
      if (k) ellipse(ctx, 0, -5, 0.9, 4.2, "#f2b8b8");
      ctx.restore();
    }
    ellipse(ctx, hx, hy, 4, 3.6, fur);
    eye(ctx, hx + 1.6, hy - 0.6, false);
    ellipse(ctx, hx + 3.8, hy + 0.8 + sniff, 0.8, 0.6, "#e8908f");
    ctx.restore();
  },

  squirrel(ctx, s, c) {
    const [fur, dark] = c, t = S.t;
    const flick = s.state === "flick" ? Math.sin(t * 16) * 0.22 : Math.sin(t * 1.5 + s.seed * 4) * 0.05;
    const run = s.state === "walk" ? Math.sin(s.phase * 1.3) : 0;
    ctx.save(); ctx.translate(-4, -5); ctx.rotate(flick - run * 0.08);
    ctx.beginPath();
    ctx.moveTo(0, 0); ctx.bezierCurveTo(-9, -1, -10, -12, -4, -16); ctx.bezierCurveTo(1, -19, 3, -13, -1, -11);
    ctx.bezierCurveTo(-5, -9, -4, -4, 2, -3); ctx.closePath();
    ctx.fillStyle = fur; ctx.fill();
    ctx.strokeStyle = tone(fur, 0.25); ctx.lineWidth = 1; ctx.stroke();
    ctx.restore();
    const up = s.state === "sit" || s.state === "flick";
    legLine(ctx, -1 - run, -3, 0, 1.6, dark); legLine(ctx, 3 + run, -3, 0, 1.6, dark);
    if (up) { ellipse(ctx, 0, -6, 3.8, 5.2, fur); ellipse(ctx, 1.4, -5.5, 2, 3.4, tone(fur, 0.35)); }
    else ellipse(ctx, 0, -5, 5.2, 3.6, fur);
    const hx = up ? 1.8 : 4.6, hy = up ? -12 : -8 + run * 0.3;
    ellipse(ctx, hx, hy, 3.1, 2.8, fur);
    poly(ctx, [[hx - 1.6, hy - 2], [hx - 0.8, hy - 5], [hx + 0.4, hy - 2.4]], fur);
    eye(ctx, hx + 1.2, hy - 0.4, false);
    ellipse(ctx, hx + 3, hy + 0.6, 0.6, 0.5, "#4a3a32");
    if (up) ellipse(ctx, hx + 1.5, hy + 3.2, 1.2, 1.3, "#a87b4f");
  },

  raccoon(ctx, s, c) {
    const [fur, dark] = c, t = S.t;
    const wob = s.state === "walk" ? Math.sin(s.phase) * 0.06 : 0;
    ctx.save(); ctx.rotate(wob);
    ctx.save(); ctx.translate(-7, -8); ctx.rotate(-0.35 + Math.sin(t * 1.6 + s.seed * 5) * 0.08);
    ellipse(ctx, -4, 0, 5.5, 2.8, fur);
    for (const x of [-7, -4, -1]) { ctx.fillStyle = "#3b3838"; ctx.fillRect(x - 0.7, -2.7, 1.5, 5.4); }
    ellipse(ctx, -9, 0, 1.4, 1.8, "#3b3838");
    ctx.restore();
    const sw = s.state === "walk" ? Math.sin(s.phase) * 2 : 0;
    legLine(ctx, -5 - sw, -5, 0, 2.4, "#3b3838"); legLine(ctx, 4 + sw, -5, 0, 2.4, "#3b3838");
    ellipse(ctx, 0, -7.5, 8.6, 5.4, fur);
    ellipse(ctx, 1, -5.5, 6, 2.8, tone(fur, 0.12));
    legLine(ctx, -3 + sw, -5, 0, 2.4, "#4a4646"); legLine(ctx, 6 - sw, -5, 0, 2.4, "#4a4646");
    const sniff = s.state === "sniff" ? 2.5 + Math.sin(t * 9) * 0.6 : 0;
    const hx = 8.5, hy = -10 + sniff;
    ellipse(ctx, hx, hy, 4.6, 4, fur);
    poly(ctx, [[hx - 3.4, hy - 2], [hx - 2.8, hy - 5.8], [hx - 0.8, hy - 3.2]], fur);
    poly(ctx, [[hx + 0.4, hy - 3.4], [hx + 2, hy - 6], [hx + 3, hy - 2.4]], fur);
    ellipse(ctx, hx + 1.4, hy - 0.4, 3.8, 1.7, "#3b3838");
    ellipse(ctx, hx + 3.5, hy + 1.2, 2.4, 1.8, "#e9e4de");
    ellipse(ctx, hx + 5.4, hy + 0.9, 0.8, 0.7, "#2b2930");
    ellipse(ctx, hx + 1.5, hy - 0.5, 0.9, 0.9, "#ffffff"); ellipse(ctx, hx + 1.7, hy - 0.5, 0.5, 0.5, "#2b2930");
    ctx.restore();
  },

  porcupine(ctx, s, c) {
    const [fur, dark] = c, t = S.t;
    const sh = s.state === "walk" ? Math.sin(s.phase) * 0.6 : 0;
    const curl = s.state === "sleep";
    legLine(ctx, -4, -2, 0, 2.2, dark); legLine(ctx, 3, -2, 0, 2.2, dark);
    ctx.save(); ctx.translate(sh * 0.5, 0);
    const r = mulberry(s.seed * 1e6 | 0);
    const ry = curl ? 6 : 7.4, rx = curl ? 8 : 9.4;
    const quillLen = 4.5 + (curl ? 1.5 : 0) + (s.state === "sniff" ? 0 : Math.sin(t * 1.2) * 0.3);
    for (let k = 0; k < 30; k++) {
      const an = Math.PI + (k / 29) * Math.PI + (r() - 0.5) * 0.08;
      const bx = Math.cos(an) * rx * 0.9, by = -4 + Math.sin(an) * ry * 0.9;
      const ex = bx + Math.cos(an - 0.35) * quillLen, ey = by + Math.sin(an - 0.35) * quillLen;
      ctx.strokeStyle = dark; ctx.lineWidth = 1.3; ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(ex, ey); ctx.stroke();
      ctx.strokeStyle = "#ece1cc"; ctx.lineWidth = 1.1; ctx.beginPath(); ctx.moveTo(lerp(bx, ex, 0.65), lerp(by, ey, 0.65)); ctx.lineTo(ex, ey); ctx.stroke();
    }
    ctx.beginPath(); ctx.ellipse(0, -4, rx, ry, 0, Math.PI, 0); ctx.lineTo(rx, -1); ctx.lineTo(-rx, -1); ctx.closePath();
    ctx.fillStyle = fur; ctx.fill();
    if (!curl) {
      const hx = 8.6, hy = -4 + (s.state === "sniff" ? Math.sin(t * 8) * 0.5 + 1 : 0);
      ellipse(ctx, hx, hy, 3.6, 3, "#b9967a");
      eye(ctx, hx + 0.8, hy - 0.8, false);
      ellipse(ctx, hx + 3.4, hy + 0.3, 1, 0.8, "#4a3a32");
    } else eye(ctx, 6, -3.2, true);
    ctx.restore();
  },
};

function drawAnimal(ctx, type, x, y, st, scale, col) {
  const fn = DRAW_ANIMAL[type];
  if (!fn) return;
  ctx.save();
  ellipse(ctx, x, y + 0.5, 8 * scale, 2.6 * scale, "rgba(40,40,60,0.16)");
  ctx.translate(x, y); ctx.scale(scale * st.face, scale);
  fn(ctx, st, col);
  ctx.restore();
}

// ----------------------------------------------------------------- roaming
const SPECIES = {
  cat:       { speed: 0.85, idles: ["sit", "groom", "idle", "sleep"], naps: true, rest: [2.5, 7] },
  rabbit:    { speed: 1.25, idles: ["idle", "sniff", "sniff", "sit"], hop: true, rest: [1.2, 3.5] },
  squirrel:  { speed: 1.9, idles: ["idle", "flick", "sit", "flick"], bursts: true, rest: [0.6, 2.2] },
  raccoon:   { speed: 0.7, idles: ["sniff", "idle", "sniff", "sit"], rest: [1.8, 4.5] },
  porcupine: { speed: 0.34, idles: ["idle", "sniff", "sleep"], naps: true, rest: [3, 7] },
};

// A grid tells an animal where it may walk and how to turn lattice points into
// world-space screen coordinates.
const STEPS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const ROAM_MIN = 4;   // a region smaller than this is a pocket, unless it's all there is

function makeGrid(kind, key, W, D, walk, project, beds) {
  const free = [];
  for (let i = 0; i < W; i++) for (let j = 0; j < D; j++) if (walk(i, j)) free.push([i, j]);
  // Label connected patches of open ground so animals never start in, or aim
  // for, a spot they can't walk to.
  const region = new Map(), sizes = [];
  free.forEach(([i0, j0]) => {
    if (region.has(i0 + "," + j0)) return;
    const id = sizes.length, stack = [[i0, j0]];
    region.set(i0 + "," + j0, id);
    let n = 0;
    while (stack.length) {
      const [i, j] = stack.pop(); n++;
      for (const [di, dj] of STEPS) {
        const ni = i + di, nj = j + dj, k = ni + "," + nj;
        if (ni < 0 || nj < 0 || ni >= W || nj >= D || region.has(k) || !walk(ni, nj)) continue;
        region.set(k, id); stack.push([ni, nj]);
      }
    }
    sizes.push(n);
  });
  const need = Math.min(ROAM_MIN, Math.max(0, ...sizes));
  const regionOf = (i, j) => region.get(i + "," + j);
  const roomy = (i, j) => { const id = regionOf(i, j); return id != null && sizes[id] >= need; };
  const homes = free.filter(([i, j]) => roomy(i, j));
  return { kind, key, W, D, walk, project, free, homes, regionOf, roomy,
    beds: (beds || []).filter(([i, j]) => roomy(i, j)) };
}

function bfs(grid, from, to) {
  const k = (i, j) => i * 64 + j;
  const prev = new Map([[k(from[0], from[1]), null]]);
  const q = [from];
  while (q.length) {
    const [i, j] = q.shift();
    if (i === to[0] && j === to[1]) {
      const path = []; let cur = [i, j];
      while (cur) { path.unshift(cur); cur = prev.get(k(cur[0], cur[1])); }
      return path.slice(1);
    }
    for (const [di, dj] of STEPS) {
      const ni = i + di, nj = j + dj;
      if (ni < 0 || nj < 0 || ni >= grid.W || nj >= grid.D || prev.has(k(ni, nj)) || !grid.walk(ni, nj)) continue;
      prev.set(k(ni, nj), [i, j]); q.push([ni, nj]);
    }
  }
  return null;
}

function makeAgent(animal, grid, spawn) {
  const r = mulberry(animal.id * 9301 + 49297);
  const pool = grid.homes.length ? grid.homes : grid.free;
  const start = spawn && grid.roomy(spawn[0], spawn[1]) ? spawn : pool[Math.floor(r() * pool.length)] || [0, 0];
  return { animal, grid, a: start[0] + 0.5, b: start[1] + 0.5, path: [], state: "idle", timer: 0.4 + r() * 2,
    face: r() < 0.5 ? 1 : -1, phase: 0, seed: hash(animal.id, 1, 2), heart: 0, after: null, burst: 0 };
}

function agentTile(ag) { return [Math.floor(ag.a), Math.floor(ag.b)]; }

function planWalk(ag) {
  const sp = SPECIES[ag.animal.type], g = ag.grid, here = agentTile(ag);
  let target = null;
  ag.after = null;
  const mine = g.regionOf(here[0], here[1]);
  const reachable = (t) => g.regionOf(t[0], t[1]) === mine && (t[0] !== here[0] || t[1] !== here[1]);
  const beds = g.beds.filter(reachable);
  if (sp.naps && beds.length && Math.random() < 0.35) { target = beds[Math.floor(Math.random() * beds.length)]; ag.after = "sleep"; }
  else {
    const mates = g.free.filter(reachable);
    const near = mates.filter(([i, j]) => Math.abs(i - here[0]) + Math.abs(j - here[1]) <= 5);
    const pick = near.length ? near : mates;
    if (pick.length) target = pick[Math.floor(Math.random() * pick.length)];
  }
  const path = target ? bfs(g, here, target) : null;
  if (path && path.length) { ag.path = path; ag.state = "walk"; ag.burst = 0; return true; }
  return false;
}

function restAgent(ag) {
  const sp = SPECIES[ag.animal.type];
  ag.state = ag.after || sp.idles[Math.floor(Math.random() * sp.idles.length)];
  ag.after = null;
  ag.timer = lerp(sp.rest[0], sp.rest[1], Math.random()) * (ag.state === "sleep" ? 2.2 : 1);
  if (Math.random() < 0.3) ag.face *= -1;
}

const HOP_TIME = 0.8;

function startHop(ag) {
  const to = ag.grid.homes[Math.floor(Math.random() * ag.grid.homes.length)];
  if (!to) return false;
  if (REDUCED) { ag.a = to[0] + 0.5; ag.b = to[1] + 0.5; restAgent(ag); return true; }
  ag.hop = { t: 0, to, from: agentScreen(ag), moved: false };
  ag.path = []; ag.state = "idle";
  return true;
}

function updateAgent(ag, dt) {
  if (ag.heart > 0) ag.heart -= dt;
  const sp = SPECIES[ag.animal.type];
  if (ag.hop) {
    const h = ag.hop;
    h.t += dt;
    if (!h.moved && h.t >= HOP_TIME / 2) { ag.a = h.to[0] + 0.5; ag.b = h.to[1] + 0.5; h.moved = true; }
    if (h.t >= HOP_TIME) { ag.hop = null; restAgent(ag); }
    return;
  }
  // furniture or a building can appear under an animal; walk it out to open ground
  const here = agentTile(ag);
  if (!ag.grid.walk(here[0], here[1]) && ag.state !== "walk") {
    let best = null, bestD = 1e9;
    ag.grid.homes.forEach(([i, j]) => { const d = Math.abs(i - here[0]) + Math.abs(j - here[1]); if (d < bestD) { bestD = d; best = [i, j]; } });
    if (best) { ag.path = [best]; ag.state = "walk"; }
  }
  if (ag.state !== "walk") {
    ag.timer -= dt;
    if (ag.timer <= 0) {
      // closed in by trees or furniture: hop out the next time they get restless
      if (ag.grid.walk(here[0], here[1]) && !ag.grid.roomy(here[0], here[1]) && startHop(ag)) return;
      if (!planWalk(ag)) restAgent(ag);
    }
    return;
  }
  if (REDUCED) { ag.phase = 0; }
  const next = ag.path[0];
  if (!next) { restAgent(ag); return; }
  let speed = sp.speed;
  if (sp.hop) speed *= 0.4 + 1.2 * Math.abs(Math.sin(ag.phase * 0.5));
  if (sp.bursts) { ag.burst += dt; if (ag.burst % 1.4 > 1.0) speed *= 0.05; }
  const tx = next[0] + 0.5, ty = next[1] + 0.5, dx = tx - ag.a, dy = ty - ag.b, dist = Math.hypot(dx, dy);
  const stepLen = speed * dt;
  ag.phase += dt * (sp.hop ? 9 : 10 * sp.speed + 4);
  const sdx = (dx - dy);  // screen x direction of travel
  if (Math.abs(sdx) > 0.01) ag.face = sdx > 0 ? 1 : -1;
  if (dist <= stepLen) {
    ag.a = tx; ag.b = ty; ag.path.shift();
    if (!ag.path.length) restAgent(ag);
    else if (!ag.grid.walk(ag.path[0][0], ag.path[0][1])) { ag.path = []; restAgent(ag); }
  } else { ag.a += (dx / dist) * stepLen; ag.b += (dy / dist) * stepLen; }
}

function agentScreen(ag) { return ag.grid.project(ag.a, ag.b); }

function agentScale(ag) { return ag.grid.kind === "room" ? 1.4 : 1; }

function drawPuff(ctx, x, y, p, sc) {
  ctx.fillStyle = "rgba(255,255,255," + (0.85 * (1 - p)) + ")";
  for (let k = 0; k < 5; k++) {
    const an = (k / 5) * Math.PI * 2 + 0.4, d = (4 + p * 10) * sc;
    ctx.beginPath(); ctx.arc(x + Math.cos(an) * d, y - 6 * sc + Math.sin(an) * d * 0.5, (2.4 + p * 2) * sc, 0, 7); ctx.fill();
  }
}

function drawAgent(ctx, ag) {
  const [x, y] = agentScreen(ag), sc = agentScale(ag);
  const col = coat(ag.animal.type, ag.animal.id);
  if (ag.hop) {
    const h = ag.hop, half = HOP_TIME / 2, out = h.t < half;
    const p = out ? h.t / half : (h.t - half) / half;
    ctx.save();
    ctx.globalAlpha = out ? 1 - p : p;
    drawAnimal(ctx, ag.animal.type, x, y - (out ? p : 1 - p) * 6 * sc, ag, sc, col);
    ctx.restore();
    drawPuff(ctx, out ? x : h.from[0], out ? y : h.from[1], out ? p * 0.6 : 0.6 + p * 0.4, sc);
    return;
  }
  drawAnimal(ctx, ag.animal.type, x, y, ag, sc, col);
  if (ag.state === "sleep" && !REDUCED) {
    ctx.fillStyle = "rgba(80,90,130,0.7)"; ctx.font = "600 7px " + "Avenir Next, sans-serif";
    for (let k = 0; k < 2; k++) {
      const p = (S.t * 0.4 + k * 0.5 + ag.seed) % 1;
      ctx.globalAlpha = 1 - p; ctx.fillText("z", x + (6 + p * 6) * sc, y - (12 + p * 12) * sc); ctx.globalAlpha = 1;
    }
  }
  if (ag.heart > 0) {
    const p = 1 - ag.heart / 1.4, hx = x + 1, hy = y - (22 + p * 14) * sc;
    ctx.globalAlpha = Math.min(1, ag.heart * 2);
    ctx.fillStyle = "#f07a95";
    ctx.beginPath(); ctx.moveTo(hx, hy + 3);
    ctx.bezierCurveTo(hx - 6, hy - 2, hx - 3, hy - 6, hx, hy - 3);
    ctx.bezierCurveTo(hx + 3, hy - 6, hx + 6, hy - 2, hx, hy + 3); ctx.fill();
    ctx.globalAlpha = 1;
  }
}

function agentHit(ag, wx, wy) {
  const [x, y] = agentScreen(ag), sc = agentScale(ag);
  return wx > x - 13 * sc && wx < x + 13 * sc && wy > y - 22 * sc && wy < y + 5;
}

function agentObj(ag) { return { i0: ag.a - 0.22, i1: ag.a + 0.22, j0: ag.b - 0.22, j1: ag.b + 0.22, draw: (ctx) => drawAgent(ctx, ag), agent: ag }; }

// ----------------------------------------------------------------- worlds
S.friends = {};             // code -> {ok, world, error, fetchedAt}
S.scene = { kind: "world" };
S.agents = []; S.grids = {}; S.spawn = null; S.rot = 0; S.fade = null; S.worldCam = null;
const ROOMS = {};

function isMine() { return S.view === "mine"; }
function islandById(id) { return S.rules.islands.find((i) => i.id === id); }
function nextLocked(w) {
  return S.rules.islands.slice().sort((a, b) => a.id - b.id).find((i) => w.unlocked.indexOf(i.id) < 0) || null;
}
function worldFor(view) {
  if (view === "mine") return S.mine;
  const f = S.friends[view];
  return f && f.world ? cleanWorld(f) : null;
}
function currentWorld() { return worldFor(S.view); }
function friendName(code) {
  const f = S.friends[code];
  if (f && f.world) return cleanWorld(f).name;
  const k = (S.settings.friendCodes || []).indexOf(code);
  return "Friend " + (k + 1);
}

// A friend's file came from the internet, so keep only things we know how to draw.
function cleanWorld(f) {
  if (f.clean && f.clean.src === f.world) return f.clean;
  const w = f.world || {};
  const ids = new Set(S.rules.islands.map((i) => i.id));
  const unlocked = (Array.isArray(w.unlocked) ? w.unlocked : [0]).map(Number).filter((n) => ids.has(n));
  if (unlocked.indexOf(0) < 0) unlocked.unshift(0);
  const seen = new Set();
  const buildings = (Array.isArray(w.buildings) ? w.buildings : []).filter((b) => {
    const ok = b && DRAW[b.type] && unlocked.indexOf(b.island) >= 0 && S.geo[b.island] && S.geo[b.island].tileMap[b.i + "," + b.j];
    const k = ok && b.island + ":" + b.i + ":" + b.j;
    if (!ok || seen.has(k)) return false;
    seen.add(k); return true;
  });
  const byId = new Map(buildings.map((b) => [b.id, b]));
  const interiors = {};
  const src = w.interiors && typeof w.interiors === "object" ? w.interiors : {};
  Object.keys(src).forEach((k) => {
    const b = byId.get(Number(k));
    if (!b || !S.rules.rooms[b.type]) return;
    const [W, D] = S.rules.rooms[b.type].size;
    const good = (it, rug) => {
      const spec = it && S.rules.furniture[it.type];
      if (!spec || (spec.layer === "rug") !== rug || !Number.isInteger(it.i) || !Number.isInteger(it.j)) return false;
      const [la, lb] = fp(spec.size, it.rot ? 1 : 0);
      return it.i >= 0 && it.j >= 0 && it.i + la <= W && it.j + lb <= D;
    };
    interiors[k] = { items: (src[k].items || []).filter((it) => good(it, false)), rugs: (src[k].rugs || []).filter((it) => good(it, true)) };
  });
  const animals = (Array.isArray(w.animals) ? w.animals : []).filter((a) => a && DRAW_ANIMAL[a.type] && a.home &&
    ((a.home.room != null && byId.has(a.home.room) && S.rules.rooms[byId.get(a.home.room).type]) ||
     (a.home.island != null && unlocked.indexOf(a.home.island) >= 0)))
    .map((a) => ({ id: Number(a.id) || 0, type: a.type, name: String(a.name || "Friend").slice(0, 20),
      home: a.home.room != null ? { room: a.home.room } : { island: a.home.island } }));
  f.clean = { src: f.world, name: String(w.name || "Your friend").slice(0, 40), unlocked, buildings, interiors, animals,
    resources: w.resources || {}, stats: w.stats || {}, last_active: w.last_active };
  return f.clean;
}

function roomFor(btype) { return ROOMS[btype] || (ROOMS[btype] = roomGeo(btype)); }
function insideOf(w, bid) {
  const r = (w.interiors || {})[String(bid)] || {};
  return { items: r.items || [], rugs: r.rugs || [] };
}
function currentRoom() {
  const w = currentWorld();
  if (S.scene.kind !== "room" || !w) return null;
  const b = w.buildings.find((x) => x.id === S.scene.bid);
  if (!b || !S.rules.rooms[b.type]) return null;
  return { b, g: roomFor(b.type), def: S.rules.rooms[b.type], inside: insideOf(w, b.id) };
}
function hasRoom(b) { return !!(b && S.rules.rooms && S.rules.rooms[b.type]); }

function roomPlaceName(w, b) {
  const isl = islandById(b.island), def = S.rules.rooms[b.type];
  const same = w.buildings.filter((x) => x.type === b.type && x.island === b.island);
  const n = same.length > 1 ? " (" + (same.indexOf(b) + 1) + ")" : "";
  return def.name + n + " on " + isl.name;
}
function homeName(w, home) {
  if (home.room != null) { const b = w.buildings.find((x) => x.id === home.room); return b ? roomPlaceName(w, b) : "a room"; }
  const isl = islandById(home.island); return "Outside on " + (isl ? isl.name : "an island");
}

// ------------------------------------------------------------------ canvas
const canvas = $("world");
const mainCtx = canvas.getContext("2d");
let ctx = mainCtx;                     // swapped to the world layer while it's drawn
const layer = document.createElement("canvas");
const layerCtx = layer.getContext("2d");
S.timeOverride = null;                 // minutes after midnight, for previewing

function resize() {
  S.dpr = Math.min(window.devicePixelRatio || 1, 2);
  S.W = window.innerWidth; S.H = window.innerHeight;
  canvas.width = Math.round(S.W * S.dpr); canvas.height = Math.round(S.H * S.dpr);
  layer.width = canvas.width; layer.height = canvas.height;
}
function toWorld(sx, sy) { return [(sx - S.W / 2) / S.cam.zoom + S.cam.x, (sy - S.H / 2) / S.cam.zoom + S.cam.y]; }
function toScreen(wx, wy) { return [(wx - S.cam.x) * S.cam.zoom + S.W / 2, (wy - S.cam.y) * S.cam.zoom + S.H / 2]; }

function fitCamera(instant) {
  const w = currentWorld();
  if (!w || !S.rules) return;
  let x0, x1, y0, y1, maxZoom = 1.25, shift = 0;
  if (S.scene.kind === "room") {
    const r = currentRoom(); if (!r) return;
    ({ x0, x1, y0, y1 } = r.g.bounds); maxZoom = 2.8;
  } else {
    const list = w.unlocked.map(islandById).filter(Boolean);
    if (isMine()) { const n = nextLocked(w); if (n) list.push(n); }
    x0 = Infinity; x1 = -Infinity; y0 = Infinity; y1 = -Infinity;
    list.forEach((isl) => {
      const g = S.geo[isl.id];
      x0 = Math.min(x0, isl.x - g.hw); x1 = Math.max(x1, isl.x + g.hw);
      y0 = Math.min(y0, isl.y - g.hh - 70); y1 = Math.max(y1, isl.y + g.hh + g.depth * 0.6);
    });
    if (!$("welcome").hidden && S.W >= 880) shift = 340;
  }
  const availH = S.H - (S.scene.kind === "room" ? 200 : 240), availW = S.W - 120 - shift;
  const zoom = clamp(Math.min(availW / (x1 - x0), availH / (y1 - y0)), 0.45, maxZoom);
  const target = { x: (x0 + x1) / 2 - (shift / 2) / zoom, y: (y0 + y1) / 2 + 30 / zoom, zoom };
  if (instant) Object.assign(S.cam, target); else S.camTo = target;
}

function zoomAt(factor, sx, sy) {
  const [wx, wy] = toWorld(sx, sy);
  const lim = S.scene.kind === "room" ? [0.8, 4] : [0.4, 2.2];
  S.cam.zoom = clamp(S.cam.zoom * factor, lim[0], lim[1]);
  const [nx, ny] = toWorld(sx, sy);
  S.cam.x += wx - nx; S.cam.y += wy - ny;
  S.camTo = null;
}

// -------------------------------------------------------------------- grids
function islandGrid(w, isl) {
  const g = S.geo[isl.id];
  const blocked = new Set(w.buildings.filter((b) => b.island === isl.id && !(S.rules.buildings[b.type] || {}).walkable).map((b) => b.i + "," + b.j));
  return makeGrid("island", "isl:" + isl.id, g.n, g.n, (i, j) => !!g.tileMap[i + "," + j] && !blocked.has(i + "," + j),
    (a, b) => [isl.x + (a - b) * HW, isl.y + bob(isl.id) + (a + b - g.n) * HH]);
}
function roomBlocked(r) {
  const set = new Set(), fx = r.def.fixture;
  const mark = (i, j, size, rot) => { const [la, lb] = fp(size, rot); for (let a = 0; a < la; a++) for (let b = 0; b < lb; b++) set.add((i + a) + "," + (j + b)); };
  if (fx) mark(fx.i, fx.j, fx.size, fx.rot || 0);
  r.inside.items.forEach((it) => { const sp = S.rules.furniture[it.type]; if (sp && !sp.walkable) mark(it.i, it.j, sp.size, it.rot || 0); });
  return set;
}
function roomGrid(r) {
  const blocked = roomBlocked(r), [W, D] = r.def.size;
  const beds = r.inside.items.filter((it) => it.type === "petbed").map((it) => [it.i, it.j]);
  return makeGrid("room", "room:" + r.b.id, W, D, (i, j) => i >= 0 && j >= 0 && i < W && j < D && !blocked.has(i + "," + j),
    (a, b) => roomP(a, b, 0), beds);
}
function homeKey(home) { return home.room != null ? "room:" + home.room : "isl:" + home.island; }

function syncAgents() {
  const w = currentWorld();
  if (!w || !S.rules) { S.agents = []; S.grids = {}; return; }
  const grids = {};
  if (S.scene.kind === "room") { const r = currentRoom(); if (r) grids["room:" + r.b.id] = roomGrid(r); }
  else w.unlocked.forEach((id) => { const isl = islandById(id); if (isl) grids["isl:" + id] = islandGrid(w, isl); });
  const next = [];
  (w.animals || []).forEach((an) => {
    const key = homeKey(an.home), grid = grids[key];
    if (!grid) return;
    let ag = S.agents.find((x) => x.animal.id === an.id && x.grid.key === key && x.view === S.view);
    if (ag) { ag.animal = an; ag.grid = grid; }
    else {
      ag = makeAgent(an, grid, S.spawn && S.spawn.key === key ? S.spawn.tile : null);
      ag.view = S.view;
    }
    next.push(ag);
  });
  S.spawn = null;
  S.agents = next; S.grids = grids;
}

// --------------------------------------------------------------- hit tests
function buildingAt(sx, sy) {
  const w = currentWorld(); if (!w) return null;
  const [wx, wy] = toWorld(sx, sy);
  let best = null, bestY = -Infinity;
  w.buildings.forEach((b) => {
    const isl = islandById(b.island), g = S.geo[b.island], tile = g && g.tileMap[b.i + "," + b.j];
    if (!tile) return;
    const gx = isl.x + tile.x, gy = isl.y + bob(isl.id) + tile.y, h = HEIGHT[b.type] || 40;
    if (wx > gx - 24 && wx < gx + 24 && wy > gy - h && wy < gy + 13 && gy > bestY) { best = b; bestY = gy; }
  });
  return best;
}
function tileAt(sx, sy) {
  const w = currentWorld(); if (!w) return null;
  const [wx, wy] = toWorld(sx, sy);
  const order = w.unlocked.map(islandById).filter(Boolean).sort((a, b) => b.y - a.y);
  for (const isl of order) {
    const g = S.geo[isl.id];
    const lx = (wx - isl.x) / HW, ly = (wy - isl.y - bob(isl.id)) / HH + (g.n - 1);
    const i = Math.round((lx + ly) / 2), j = Math.round((ly - lx) / 2);
    const tile = g.tileMap[i + "," + j];
    if (tile) return { island: isl.id, i, j, tile };
  }
  return null;
}
function agentAt(sx, sy) {
  const [wx, wy] = toWorld(sx, sy);
  let best = null, bestY = -Infinity;
  S.agents.forEach((ag) => { const y = agentScreen(ag)[1]; if (agentHit(ag, wx, wy) && y > bestY) { best = ag; bestY = y; } });
  return best;
}
function latAt(sx, sy) {
  const [wx, wy] = toWorld(sx, sy);
  return { a: (wx / HW + wy / HH) / 2, b: (wy / HH - wx / HW) / 2 };
}
function itemAt(r, sx, sy, layer) {
  const [wx, wy] = toWorld(sx, sy);
  const lat = latAt(sx, sy);
  let best = null, bestD = -Infinity;
  const list = layer === "rug" ? r.inside.rugs : r.inside.items;
  list.forEach((it) => {
    const sp = S.rules.furniture[it.type]; if (!sp) return;
    const [la, lb] = fp(sp.size, it.rot || 0);
    let hit = lat.a >= it.i && lat.a < it.i + la && lat.b >= it.j && lat.b < it.j + lb;
    if (!hit && layer !== "rug") {
      const xs = [roomP(it.i, it.j + lb)[0], roomP(it.i + la, it.j)[0]];
      const top = roomP(it.i, it.j)[1] - (FURN_HEIGHT[it.type] || 30), bot = roomP(it.i + la, it.j + lb)[1];
      hit = wx > xs[0] && wx < xs[1] && wy > top && wy < bot;
    }
    const d = it.i + la + it.j + lb;
    if (hit && d > bestD) { best = it; bestD = d; }
  });
  return best;
}

// ---------------------------------------------------------------- rules
function costOf(kind, type) {
  if (kind === "build") return S.rules.buildings[type].cost;
  if (kind === "item") return S.rules.furniture[type].cost;
  if (kind === "animal") return S.rules.animals[type].cost;
  return {};
}
function specOf(kind, type) {
  return kind === "build" ? S.rules.buildings[type] : kind === "item" ? S.rules.furniture[type] : S.rules.animals[type];
}
function occupied(w, island, i, j) { return w.buildings.some((b) => b.island === island && b.i === i && b.j === j); }
function affordable(cost) {
  const r = S.mine.resources;
  return Object.keys(cost || {}).every((k) => (r[k] || 0) >= cost[k]);
}
function missingText(cost) {
  const r = S.mine.resources, names = S.rules.resources;
  const parts = Object.keys(cost).filter((k) => (r[k] || 0) < cost[k])
    .map((k) => (cost[k] - (r[k] || 0)) + " more " + names[k].name.toLowerCase());
  return "You need " + parts.join(" and ") + ".";
}
function animalsAt(w, home) { return (w.animals || []).filter((a) => homeKey(a.home) === homeKey(home)); }
function homeCheck(w, home, excludeId) {
  const living = animalsAt(w, home).filter((a) => a.id !== excludeId).length;
  let cap, free, place;
  if (home.room != null) {
    const b = w.buildings.find((x) => x.id === home.room), def = S.rules.rooms[b.type];
    cap = def.animal_cap; place = "This " + def.name.toLowerCase();
    free = roomGrid({ b, def, inside: insideOf(w, b.id) }).free.length;
  } else {
    const isl = islandById(home.island);
    cap = S.rules.island_animal_cap; place = isl.name;
    free = islandGrid(w, isl).free.length;
  }
  if (living >= cap) return place + " already has " + cap + " animals, which is the most it can hold.";
  if (free < living + 1) return "There's no free floor left for another animal to roam.";
  return null;
}
function anchorFor(type, rot, lat) {
  const [la, lb] = fp(S.rules.furniture[type].size, rot);
  return { i: Math.round(lat.a - la / 2), j: Math.round(lat.b - lb / 2), la, lb };
}
function itemCheck(r, type, i, j, rot) {
  const sp = S.rules.furniture[type], [W, D] = r.def.size, [la, lb] = fp(sp.size, rot);
  if (i < 0 || j < 0 || i + la > W || j + lb > D) return "That doesn't fit there.";
  const tiles = []; for (let a = 0; a < la; a++) for (let b = 0; b < lb; b++) tiles.push([i + a, j + b]);
  const fx = r.def.fixture;
  if (fx) { const [fa, fb] = fp(fx.size, fx.rot || 0); if (tiles.some(([a, b]) => a >= fx.i && a < fx.i + fa && b >= fx.j && b < fx.j + fb)) return "The " + fx.name.toLowerCase() + " is in the way."; }
  const rug = sp.layer === "rug";
  const clash = (rug ? r.inside.rugs : r.inside.items).some((it) => {
    const os = S.rules.furniture[it.type]; if (!os) return false;
    const [oa, ob] = fp(os.size, it.rot || 0);
    return tiles.some(([a, b]) => a >= it.i && a < it.i + oa && b >= it.j && b < it.j + ob);
  });
  if (clash) return rug ? "A rug is already there." : "Something is already there.";
  if (!rug && !sp.walkable) {
    const living = animalsAt(S.mine, { room: r.b.id }).length;
    if (living && roomGrid(r).free.length - tiles.length < living) return "Leave a free spot for each animal that lives here.";
  }
  if (!affordable(sp.cost)) return missingText(sp.cost);
  return null;
}

// ----------------------------------------------------------------- render
function render(now) {
  const dt = Math.min(0.05, (now - (S.last || now)) / 1000);
  S.last = now; S.t += dt;
  if (S.camTo) {
    const k = 1 - Math.pow(0.002, dt);
    S.cam.x = lerp(S.cam.x, S.camTo.x, k); S.cam.y = lerp(S.cam.y, S.camTo.y, k); S.cam.zoom = lerp(S.cam.zoom, S.camTo.zoom, k);
    if (Math.abs(S.cam.zoom - S.camTo.zoom) < 0.001 && Math.abs(S.cam.x - S.camTo.x) < 0.5) S.camTo = null;
  }
  S.agents.forEach((ag) => updateAgent(ag, dt));
  S.tod = timeOfDay(S.timeOverride != null ? S.timeOverride : clockMinutes());

  ctx.setTransform(S.dpr, 0, 0, S.dpr, 0, 0);
  drawSky(ctx, dt);
  drawClouds(ctx, "sea", dt);
  const w = currentWorld();
  if (w && S.rules) {
    // The world is drawn on its own layer so the hour's light can dim it
    // without dimming the sky behind it.
    const z = S.cam.zoom, r = currentRoom();
    layerCtx.setTransform(1, 0, 0, 1, 0, 0);
    layerCtx.clearRect(0, 0, layer.width, layer.height);
    layerCtx.setTransform(S.dpr * z, 0, 0, S.dpr * z, S.dpr * (S.W / 2 - S.cam.x * z), S.dpr * (S.H / 2 - S.cam.y * z));
    S.lights = []; S.lightCtx = layerCtx; ctx = layerCtx;
    try { if (r) renderRoom(r); else renderWorld(w); }
    finally { ctx = mainCtx; S.lightCtx = null; }
    applyTimeOfDay(layerCtx, !!r);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(layer, 0, 0);
  }
  ctx.setTransform(S.dpr, 0, 0, S.dpr, 0, 0);
  if (S.scene.kind === "world") drawClouds(ctx, "front", dt);
  drawMotes(ctx, dt);
  if (S.fade) {
    S.fade.t += dt;
    const half = S.fade.dur / 2, f = S.fade.t;
    if (!S.fade.fired && f >= half) { S.fade.fired = true; S.fade.mid(); }
    const alpha = f < half ? f / half : Math.max(0, 1 - (f - half) / half);
    const fc = hexRgb(S.tod.fade);
    ctx.fillStyle = "rgba(" + fc.join(",") + "," + alpha + ")"; ctx.fillRect(0, 0, S.W, S.H);
    if (f >= S.fade.dur) S.fade = null;
  }
  placeUnlock();
  requestAnimationFrame(render);
}

function renderWorld(w) {
  const ghost = isMine() ? nextLocked(w) : null;
  const isles = w.unlocked.map(islandById).filter(Boolean);
  const all = ghost ? isles.concat([ghost]) : isles;
  all.slice().sort((a, b) => a.y - b.y).forEach((isl) => drawIslandBase(ctx, isl, S.geo[isl.id], isl === ghost));
  all.forEach((isl) => {
    if (isl.parent == null) return;
    const p = islandById(isl.parent);
    if (w.unlocked.indexOf(p.id) < 0) return;
    drawBridge(ctx, p, S.geo[p.id], isl, S.geo[isl.id], isl === ghost);
  });

  let preview = null;
  const tool = S.tool, h = S.hoverTile;
  if (isMine() && tool && h && (tool.kind === "build" || tool.kind === "animal")) {
    const isl = islandById(h.island);
    let ok;
    if (tool.kind === "build") ok = !occupied(w, h.island, h.i, h.j) && affordable(costOf("build", tool.type));
    else ok = S.grids["isl:" + h.island] && S.grids["isl:" + h.island].roomy(h.i, h.j) && affordable(costOf("animal", tool.type));
    tileHighlight(ctx, isl, h.tile, ok ? "rgba(168,139,240,0.35)" : "rgba(230,120,140,0.35)");
    if (ok && tool.kind === "build") preview = { type: tool.type, island: h.island, i: h.i, j: h.j, ghost: true };
  } else if (isMine() && tool && tool.kind === "remove" && S.hoverBuilding) {
    const b = S.hoverBuilding, isl = islandById(b.island);
    tileHighlight(ctx, isl, S.geo[b.island].tileMap[b.i + "," + b.j], "rgba(230,120,140,0.4)");
  } else if (!tool && S.hoverBuilding && hasRoom(S.hoverBuilding)) {
    const b = S.hoverBuilding, isl = islandById(b.island);
    tileHighlight(ctx, isl, S.geo[b.island].tileMap[b.i + "," + b.j], "rgba(255,255,255,0.28)");
  }

  isles.slice().sort((a, b) => a.y - b.y).forEach((isl) => {
    const objs = [];
    const add = (b) => {
      const tile = S.geo[isl.id].tileMap[b.i + "," + b.j];
      objs.push({ i0: b.i, i1: b.i + 1, j0: b.j, j1: b.j + 1, draw: (c) => {
        const x = isl.x + tile.x, y = isl.y + bob(isl.id) + tile.y;
        if (b.ghost) c.globalAlpha = 0.6;
        drawBuilding(c, b.type, x, y, S.t, hash(b.island, b.i * 13 + b.j, 9));
        c.globalAlpha = 1;
      } });
    };
    w.buildings.forEach((b) => { if (b.island === isl.id) add(b); });
    if (preview && preview.island === isl.id) add(preview);
    S.agents.forEach((ag) => { if (ag.grid.key === "isl:" + isl.id) objs.push(agentObj(ag)); });
    depthSort(objs).forEach((o) => o.draw(ctx));
  });
}

function footprintHighlight(i, j, la, lb, color) {
  for (let a = 0; a < la; a++) for (let b = 0; b < lb; b++) {
    poly(ctx, [roomP(i + a, j + b), roomP(i + a + 1, j + b), roomP(i + a + 1, j + b + 1), roomP(i + a, j + b + 1)], color, "rgba(255,255,255,0.85)", 1.2);
  }
}

function renderRoom(r) {
  drawRoomShell(ctx, r.g);
  r.inside.rugs.forEach((it) => drawFurniture(ctx, it.type, roomP, it, S.t));
  // low things animals walk onto (pet beds) sit in the floor layer too
  r.inside.items.forEach((it) => { const sp = S.rules.furniture[it.type]; if (sp && sp.walkable) drawFurniture(ctx, it.type, roomP, it, S.t); });
  const tool = S.tool, lat = S.hoverLat;
  let ghostItem = null;
  if (isMine() && tool && lat) {
    if (tool.kind === "item") {
      const an = anchorFor(tool.type, S.rot, lat);
      const err = itemCheck(r, tool.type, an.i, an.j, S.rot);
      footprintHighlight(an.i, an.j, an.la, an.lb, err ? "rgba(230,120,140,0.35)" : "rgba(168,139,240,0.32)");
      if (!err) ghostItem = { type: tool.type, i: an.i, j: an.j, rot: S.rot };
      if (!err && S.rules.furniture[tool.type].layer === "rug") {
        ctx.globalAlpha = 0.7; drawFurniture(ctx, tool.type, roomP, ghostItem, S.t); ctx.globalAlpha = 1; ghostItem = null;
      }
    } else if (tool.kind === "animal") {
      const i = Math.floor(lat.a), j = Math.floor(lat.b), grid = S.grids["room:" + r.b.id];
      if (i >= 0 && j >= 0 && i < r.def.size[0] && j < r.def.size[1]) {
        const ok = grid && grid.roomy(i, j) && affordable(costOf("animal", tool.type));
        footprintHighlight(i, j, 1, 1, ok ? "rgba(168,139,240,0.32)" : "rgba(230,120,140,0.35)");
      }
    } else if (tool.kind === "remove") {
      const it = itemAt(r, S.mouse[0], S.mouse[1]) || itemAt(r, S.mouse[0], S.mouse[1], "rug");
      if (it) { const [la, lb] = fp(S.rules.furniture[it.type].size, it.rot || 0); footprintHighlight(it.i, it.j, la, lb, "rgba(230,120,140,0.35)"); }
    }
  }
  const objs = [];
  const fx = r.def.fixture;
  if (fx) { const [la, lb] = fp(fx.size, fx.rot || 0); objs.push({ i0: fx.i, i1: fx.i + la, j0: fx.j, j1: fx.j + lb, draw: (c) => drawFixture(c, fx, roomP, S.t, r.g) }); }
  const addItem = (it, ghost) => {
    const sp = S.rules.furniture[it.type]; if (!sp) return;
    const [la, lb] = fp(sp.size, it.rot || 0);
    objs.push({ i0: it.i, i1: it.i + la, j0: it.j, j1: it.j + lb, tag: it.type, draw: (c) => {
      if (ghost) c.globalAlpha = 0.6;
      drawFurniture(c, it.type, roomP, it, S.t);
      c.globalAlpha = 1;
    } });
  };
  r.inside.items.forEach((it) => { const sp = S.rules.furniture[it.type]; if (sp && !sp.walkable) addItem(it); });
  if (ghostItem) addItem(ghostItem, true);
  S.agents.forEach((ag) => { if (ag.grid.key === "room:" + r.b.id) objs.push(agentObj(ag)); });
  const order = depthSort(objs);
  if (S.debug) S.debug.order = order.map((o) => (o.agent ? "ag:" + o.agent.animal.name : o.tag || "fx") + "@" + [o.i0, o.i1, o.j0, o.j1].map((v) => +v.toFixed(2)).join(","));
  order.forEach((o) => o.draw(ctx));
}

// ------------------------------------------------------------------ input
let press = null;
canvas.addEventListener("pointerdown", (e) => {
  if (e.button === 2) { setTool(null); return; }
  press = { x: e.clientX, y: e.clientY, cx: S.cam.x, cy: S.cam.y, moved: false };
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener("pointermove", (e) => {
  S.mouse = [e.clientX, e.clientY];
  if (press) {
    const dx = e.clientX - press.x, dy = e.clientY - press.y;
    if (!press.moved && Math.hypot(dx, dy) > 4) { press.moved = true; canvas.classList.add("dragging"); hideTip(); }
    if (press.moved) { S.camTo = null; S.cam.x = press.cx - dx / S.cam.zoom; S.cam.y = press.cy - dy / S.cam.zoom; return; }
  }
  updateHover();
});
canvas.addEventListener("pointerup", (e) => {
  const p = press; press = null;
  canvas.classList.remove("dragging");
  if (p && !p.moved && !S.fade) onClick(e.clientX, e.clientY);
});
canvas.addEventListener("pointerleave", () => {
  S.mouse = null; S.hoverTile = null; S.hoverBuilding = null; S.hoverAgent = null; S.hoverLat = null; hideTip();
});
canvas.addEventListener("contextmenu", (e) => e.preventDefault());
canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  if (e.ctrlKey) zoomAt(Math.exp(-e.deltaY * 0.01), e.clientX, e.clientY);
  else { S.camTo = null; S.cam.x += e.deltaX / S.cam.zoom; S.cam.y += e.deltaY / S.cam.zoom; }
  updateHover();
}, { passive: false });

function anyDialogOpen() {
  return !$("settings").hidden || !$("confirm").hidden || !$("name-dialog").hidden || !$("pet-card").hidden || !$("visit-menu").hidden;
}
window.addEventListener("keydown", (e) => {
  const typing = e.target && (e.target.tagName === "INPUT" || e.target.tagName === "SELECT");
  if (e.key === "Escape") {
    if (!$("name-dialog").hidden) closeNameDialog();
    else if (!$("settings").hidden) closeSettings();
    else if (!$("confirm").hidden) closeConfirm();
    else if (!$("pet-card").hidden) closePetCard();
    else if (!$("visit-menu").hidden) closeVisitMenu();
    else if (S.tool) setTool(null);
    else if (S.scene.kind === "room") exitRoom();
    return;
  }
  if (typing) { if (e.key === "Enter" && e.target.id === "name-input") $("name-ok").click(); return; }
  if (e.key === "r" || e.key === "R") {
    if (S.tool && S.tool.kind === "item") { S.rot = S.rot ? 0 : 1; showToolHint(); }
  } else if (e.key === "=" || e.key === "+") zoomAt(1.15, S.W / 2, S.H / 2);
  else if (e.key === "-") zoomAt(1 / 1.15, S.W / 2, S.H / 2);
  else if (e.key === "0") fitCamera(false);
});

function updateHover() {
  if (!S.mouse) return;
  const [sx, sy] = S.mouse;
  const room = currentRoom();
  S.hoverAgent = agentAt(sx, sy);
  if (room) { S.hoverLat = latAt(sx, sy); S.hoverTile = null; S.hoverBuilding = null; }
  else { S.hoverLat = null; S.hoverTile = tileAt(sx, sy); S.hoverBuilding = buildingAt(sx, sy); }
  const placing = !!S.tool && S.tool.kind !== "remove" && isMine();
  canvas.classList.toggle("placing", placing);
  canvas.classList.toggle("pointing", !placing && (!!S.hoverAgent || (!!S.hoverBuilding && hasRoom(S.hoverBuilding) && !S.tool)));
  if (placing) { hideTip(); return; }
  const remove = S.tool && S.tool.kind === "remove";
  if (S.hoverAgent && !remove) {
    const an = S.hoverAgent.animal;
    showTip(sx, sy, an.name, "the " + S.rules.animals[an.type].name.toLowerCase() + (isMine() ? ". Click to say hello." : ""));
    return;
  }
  if (room) {
    const it = itemAt(room, sx, sy) || (remove ? itemAt(room, sx, sy, "rug") : null);
    if (it) {
      const sp = S.rules.furniture[it.type];
      showTip(sx, sy, sp.name, remove ? "Click to remove. You get everything back." : sp.desc);
      return;
    }
    const fx = room.def.fixture, lat = S.hoverLat;
    if (fx && !remove) {
      const [la, lb] = fp(fx.size, fx.rot || 0);
      if (lat.a >= fx.i && lat.a < fx.i + la && lat.b >= fx.j && lat.b < fx.j + lb) { showTip(sx, sy, fx.name, "Part of the " + room.def.name.toLowerCase() + "."); return; }
    }
    if (!remove) { const rug = itemAt(room, sx, sy, "rug"); if (rug) { const sp = S.rules.furniture[rug.type]; showTip(sx, sy, sp.name, sp.desc); return; } }
    hideTip(); return;
  }
  if (S.hoverBuilding) {
    const spec = S.rules.buildings[S.hoverBuilding.type];
    const body = remove ? "Click to remove. You get everything back." : hasRoom(S.hoverBuilding) ? "Click to step inside." : spec.desc;
    showTip(sx, sy, spec.name, body);
  } else hideTip();
}

async function act(cmd, payload, spawn) {
  const r = await call(cmd, payload);
  if (!r) return null;
  if (r.ok) { if (spawn) S.spawn = spawn; applyWorld(r.world); }
  if (r.msg && (!r.ok || cmd !== "build" && cmd !== "placeItem")) toast(r.msg, !r.ok);
  return r;
}

async function onClick(sx, sy) {
  if (!S.rules) return;
  closePetCard(); closeVisitMenu();
  const room = currentRoom(), tool = S.tool, mine = isMine();
  const ag = agentAt(sx, sy);
  if (!mine || !tool) {
    if (ag) { ag.heart = 1.4; if (mine) openPetCard(ag, sx, sy); return; }
  }
  if (room) return onRoomClick(room, sx, sy, tool, mine);

  const b = buildingAt(sx, sy);
  if (!mine || !tool) {
    if (b && hasRoom(b)) { enterRoom(b); return; }
    if (mine && !b && tileAt(sx, sy)) showHint("Pick something from the tray below to build here.", 2600);
    return;
  }
  if (tool.kind === "remove") {
    if (!b) return;
    const inside = insideOf(S.mine, b.id), pets = animalsAt(S.mine, { room: b.id });
    if (inside.items.length || inside.rugs.length || pets.length) {
      const name = S.rules.buildings[b.type].name.toLowerCase();
      openConfirm("Remove this " + name + "? Everything inside is refunded" + (pets.length ? " and its animals move outside." : "."), "Remove", () => act("remove", { id: b.id }));
    } else act("remove", { id: b.id });
    return;
  }
  const h = tileAt(sx, sy);
  if (!h) return;
  if (tool.kind === "build") {
    const spec = S.rules.buildings[tool.type];
    if (occupied(S.mine, h.island, h.i, h.j)) { toast("Something is already built there.", true); return; }
    if (!affordable(spec.cost)) { toast(missingText(spec.cost), true); return; }
    await act("build", { type: tool.type, island: h.island, i: h.i, j: h.j });
    if (S.tool && !affordable(spec.cost)) setTool(null);
  } else if (tool.kind === "animal") {
    adoptAt({ island: h.island }, "isl:" + h.island, [h.i, h.j], tool.type);
  }
}

async function onRoomClick(room, sx, sy, tool, mine) {
  if (!mine || !tool) return;
  if (tool.kind === "remove") {
    const it = itemAt(room, sx, sy) || itemAt(room, sx, sy, "rug");
    if (it) act("removeItem", { building: room.b.id, id: it.id });
    return;
  }
  const lat = latAt(sx, sy);
  if (tool.kind === "item") {
    const an = anchorFor(tool.type, S.rot, lat);
    const err = itemCheck(room, tool.type, an.i, an.j, S.rot);
    if (err) { toast(err, true); return; }
    await act("placeItem", { building: room.b.id, type: tool.type, i: an.i, j: an.j, rot: S.rot });
    if (S.tool && !affordable(costOf("item", tool.type))) setTool(null);
  } else if (tool.kind === "animal") {
    const i = Math.floor(lat.a), j = Math.floor(lat.b);
    if (i < 0 || j < 0 || i >= room.def.size[0] || j >= room.def.size[1]) return;
    adoptAt({ room: room.b.id }, "room:" + room.b.id, [i, j], tool.type);
  }
}

function adoptAt(home, key, tile, type) {
  const grid = S.grids[key];
  if (!grid || !grid.walk(tile[0], tile[1])) { toast("Pick an open spot for them to start.", true); return; }
  if (!grid.roomy(tile[0], tile[1])) { toast("That spot is closed in. Pick one with room to wander.", true); return; }
  const spec = S.rules.animals[type];
  if (!affordable(spec.cost)) { toast(missingText(spec.cost), true); return; }
  const err = homeCheck(S.mine, home);
  if (err) { toast(err, true); return; }
  openNameDialog(type, async (name) => {
    const r = await act("adopt", { type, name, home }, { key, tile });
    if (r && r.ok) setTool(null);
  });
}

// -------------------------------------------------------------- scenes
function enterRoom(b) {
  const isl = islandById(b.island), tile = S.geo[b.island].tileMap[b.i + "," + b.j];
  S.worldCam = { x: S.cam.x, y: S.cam.y, zoom: S.cam.zoom };
  S.camTo = { x: isl.x + tile.x, y: isl.y + tile.y - 20, zoom: Math.min(3, S.cam.zoom * 2.6) };
  setTool(null); hideTip();
  const go = () => {
    S.scene = { kind: "room", bid: b.id };
    S.camTo = null; S.rot = 0;
    syncAgents(); fitCamera(true); buildTray(); refreshHUD();
  };
  if (REDUCED) go(); else S.fade = { t: 0, dur: 0.8, mid: go, fired: false };
}
function exitRoom() {
  if (S.scene.kind !== "room") return;
  setTool(null); hideTip(); closePetCard();
  const go = () => {
    S.scene = { kind: "world" };
    if (S.worldCam) { Object.assign(S.cam, S.worldCam); S.camTo = null; } else fitCamera(true);
    syncAgents(); buildTray(); refreshHUD();
  };
  if (REDUCED) go(); else S.fade = { t: 0, dur: 0.6, mid: go, fired: false };
}

// --------------------------------------------------------------------- UI
function costHTML(cost, check) {
  return Object.keys(cost || {}).map((k) => {
    const short = check && (S.mine.resources[k] || 0) < cost[k];
    return '<span class="' + (short ? "short" : "") + '"><svg><use href="#i-' + k + '"/></svg>' + fmt(cost[k]) + "</span>";
  }).join("");
}

const thumbCache = {};
function thumb(kind, type) {
  const key = kind + ":" + type + ":" + S.dpr;
  if (thumbCache[key]) return thumbCache[key];
  const c = document.createElement("canvas");
  c.width = 64 * S.dpr; c.height = 58 * S.dpr;
  const x = c.getContext("2d");
  x.setTransform(S.dpr, 0, 0, S.dpr, 0, 0);
  if (kind === "build") {
    poly(x, [[32, 36], [56, 47], [32, 58], [8, 47]], "#9ad583");
    const s = THUMB[type] || 0.8;
    x.translate(32, 47); x.scale(s, s);
    drawBuilding(x, type, 0, 0, 1.2, 0.3);
  } else if (kind === "item") {
    const sp = S.rules.furniture[type], [la, lb] = sp.size;
    const wpx = (la + lb) * HW, hpx = (la + lb) * HH + (FURN_HEIGHT[type] || 30);
    const s = Math.min(58 / wpx, 52 / hpx, 0.9);
    x.translate(32 - s * (la - lb) * HW / 2, 55 - s * (la + lb) * HH); x.scale(s, s);
    if (sp.layer !== "rug") poly(x, [roomP(0, 0), roomP(la, 0), roomP(la, lb), roomP(0, lb)], "#e7d3b4");
    drawFurniture(x, type, roomP, { i: 0, j: 0, rot: 0 }, 1.5);
  } else {
    ellipse(x, 32, 50, 20, 7, "#e7d3b4");
    const st = { state: "sit", phase: 0, face: 1, seed: 0.4 };
    drawAnimal(x, type, 32, 50, st, 2.2, COATS[type][0]);
  }
  return (thumbCache[key] = c);
}

function trayTabs() {
  if (S.scene.kind === "room") return [["item-furn", "Furniture"], ["item-rug", "Rugs"], ["animal", "Animals"]];
  return [["build", "Buildings"], ["animal", "Animals"]];
}
function trayEntries(tab) {
  if (tab === "build") return Object.keys(S.rules.buildings).map((t) => ["build", t]);
  if (tab === "animal") return Object.keys(S.rules.animals).map((t) => ["animal", t]);
  const rug = tab === "item-rug";
  return Object.keys(S.rules.furniture).filter((t) => (S.rules.furniture[t].layer === "rug") === rug).map((t) => ["item", t]);
}

function buildTray() {
  const tabs = trayTabs();
  if (!tabs.some(([k]) => k === S.trayTab)) S.trayTab = tabs[0][0];
  const tabWrap = $("tray-tabs");
  tabWrap.innerHTML = "";
  tabs.forEach(([key, label]) => {
    const b = document.createElement("button");
    b.textContent = label; b.className = key === S.trayTab ? "on" : "";
    b.setAttribute("aria-pressed", key === S.trayTab ? "true" : "false");
    b.onclick = () => { S.trayTab = key; setTool(null); buildTray(); };
    tabWrap.appendChild(b);
  });
  const wrap = $("tray-items");
  wrap.innerHTML = ""; wrap.scrollLeft = 0;
  trayEntries(S.trayTab).forEach(([kind, type]) => {
    const spec = specOf(kind, type);
    const btn = document.createElement("button");
    btn.className = "item"; btn.dataset.kind = kind; btn.dataset.type = type;
    btn.title = spec.desc + (kind === "item" && spec.size[0] * spec.size[1] > 1 ? " Takes " + spec.size[0] + " by " + spec.size[1] + " tiles." : "");
    btn.appendChild(thumb(kind, type).cloneNode(false));
    btn.firstChild.getContext("2d").drawImage(thumb(kind, type), 0, 0);
    btn.insertAdjacentHTML("beforeend", '<span class="label"></span><span class="cost">' + costHTML(spec.cost) + "</span>");
    btn.querySelector(".label").textContent = spec.name;
    btn.addEventListener("click", () => {
      const same = S.tool && S.tool.kind === kind && S.tool.type === type;
      setTool(same ? null : { kind, type });
    });
    wrap.appendChild(btn);
  });
  refreshTrayState();
  setTimeout(trayEdges, 0);
}
function refreshTrayState() {
  document.querySelectorAll(".item").forEach((el) => {
    const on = S.tool && S.tool.kind === el.dataset.kind && S.tool.type === el.dataset.type;
    el.classList.toggle("on", !!on);
    el.classList.toggle("poor", !affordable(costOf(el.dataset.kind, el.dataset.type)));
  });
  $("tool-remove").setAttribute("aria-pressed", S.tool && S.tool.kind === "remove" ? "true" : "false");
}
function trayEdges() {
  const items = $("tray-items");
  $("tray").classList.toggle("more-left", items.scrollLeft > 4);
  $("tray").classList.toggle("more-right", items.scrollLeft + items.clientWidth < items.scrollWidth - 4);
}

function setTool(tool) {
  S.tool = tool;
  if (!tool || tool.kind !== "item") S.rot = 0;
  refreshTrayState();
  canvas.classList.toggle("placing", !!tool && tool.kind !== "remove");
  showToolHint();
}
function showToolHint() {
  const tool = S.tool;
  if (!tool) { showHint(null); return; }
  if (tool.kind === "remove") { showHint("Click something to remove it. You get all its materials back. Esc to stop."); return; }
  const spec = specOf(tool.kind, tool.type), name = spec.name.toLowerCase();
  if (tool.kind === "build") showHint("Click a grassy spot to place a " + name + ". Esc to stop.");
  else if (tool.kind === "animal") showHint("Click an open spot to welcome a " + name + " home. Esc to stop.");
  else {
    const turn = spec.size[0] !== spec.size[1] || spec.size[0] === 1 ? " Press R to turn it." : "";
    showHint("Click the floor to place the " + name + "." + turn + " Esc to stop.");
  }
}

let hintTimer = null;
function showHint(text, ms) {
  clearTimeout(hintTimer);
  const el = $("hint");
  if (!text) { el.hidden = true; return; }
  el.textContent = text; el.hidden = false;
  if (ms) hintTimer = setTimeout(() => { el.hidden = true; if (S.tool) showToolHint(); }, ms);
}
let toastTimer = null;
function toast(text, bad) {
  const el = $("toast");
  el.textContent = text; el.className = "toast" + (bad ? " bad" : ""); el.hidden = false;
  $("hint").style.visibility = "hidden";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; $("hint").style.visibility = ""; }, 2800);
}
function showTip(sx, sy, title, body) {
  const el = $("tooltip");
  el.innerHTML = "<strong></strong><span></span>";
  el.firstChild.textContent = title; el.lastChild.textContent = body;
  el.hidden = false;
  const bw = el.offsetWidth;
  el.style.transform = "translate(" + Math.min(sx + 14, S.W - bw - 10) + "px," + (sy + 16) + "px)";
}
function hideTip() { $("tooltip").hidden = true; }

function refreshHUD() {
  const w = currentWorld(), mine = isMine(), room = currentRoom();
  document.body.classList.toggle("friend", !mine);
  document.body.classList.toggle("in-room", !!room);
  $("view-friend-label").textContent = mine ? "Visit a friend" : friendName(S.view);
  $("view-mine").classList.toggle("on", mine); $("view-friend").classList.toggle("on", !mine);
  $("view-mine").setAttribute("aria-selected", mine); $("view-friend").setAttribute("aria-selected", !mine);

  if (room) {
    $("sky-name").textContent = room.def.name;
    $("sky-sub").textContent = "On " + islandById(room.b.island).name + (mine ? "" : ", in " + w.name);
  } else if (mine) {
    $("sky-name").textContent = S.mine.name || (S.settings.profile ? S.settings.profile + "'s sky" : "Your sky");
    const st = S.mine.stats || {};
    $("sky-sub").textContent = st.answers ? fmt(st.answers) + " cards answered, " + fmt(st.new_cards) + " of them new" : "No cards answered yet";
  } else if (w) {
    $("sky-name").textContent = w.name;
    $("sky-sub").textContent = fmt((w.stats || {}).answers) + " cards answered";
  } else {
    $("sky-name").textContent = friendName(S.view);
    $("sky-sub").textContent = "Not visited yet";
  }
  $("exit-room").hidden = !room;
  const res = (w && w.resources) || {};
  ["timber", "stone", "crystal"].forEach((k) => { $("res-" + k).querySelector(".n").textContent = fmt(res[k]); });
  if (mine) refreshTrayState();
  $("welcome").hidden = !(mine && !room && S.mine.buildings.length === 0 && !(S.mine.flags || {}).welcome_dismissed);

  const banner = $("friend-banner");
  banner.hidden = mine;
  if (!mine) {
    const f = S.friends[S.view], text = $("friend-text"), btn = $("friend-refresh");
    if (!f) { text.textContent = "Checking on " + friendName(S.view); btn.hidden = true; }
    else if (!f.ok && !f.world) { text.textContent = f.error || "Couldn't reach this sky."; btn.hidden = false; }
    else { text.textContent = "Last tended " + ago(w && w.last_active) + (f.ok ? "" : ". Couldn't refresh just now."); btn.hidden = false; }
  }
  refreshSync();
}

function refreshSync() {
  const el = $("sync"), s = S.sync || {};
  let text = "Not sharing yet";
  if (s.state === "syncing") text = "Saving your sky";
  else if (s.state === "ok") text = "Saved to the cloud " + ago(s.last_push);
  else if (s.state === "error") text = s.text || "Couldn't save";
  else if (S.settings.hasToken) text = s.last_push ? "Saved to the cloud " + ago(s.last_push) : "Ready to share";
  el.className = "sync " + (s.state || "");
  $("sync-text").textContent = text;
  el.title = s.state === "error" ? (s.text || "") : "Open settings";
}

function placeUnlock() {
  const el = $("unlock"), w = S.mine;
  const nxt = isMine() && S.scene.kind === "world" && w ? nextLocked(w) : null;
  if (!nxt || !$("confirm").hidden) { el.hidden = true; return; }
  let [sx, sy] = toScreen(nxt.x, nxt.y + bob(nxt.id));
  sx = clamp(sx, 110, S.W - 110); sy = clamp(sy, 120, S.H - 180);
  el.hidden = false;
  el.style.transform = "translate(" + Math.round(sx) + "px," + Math.round(sy) + "px) translate(-50%,-50%)";
  const sig = String(nxt.id) + JSON.stringify(w.resources);
  if (el.dataset.for !== sig) {
    el.dataset.for = sig;
    $("unlock-title").textContent = "Raise " + nxt.name;
    $("unlock-cost").innerHTML = costHTML(nxt.cost, true);
    el.classList.toggle("ready", affordable(nxt.cost));
  }
}

let confirmAction = null;
function openConfirm(text, yesLabel, onYes) {
  confirmAction = onYes;
  $("confirm-text").textContent = text;
  $("confirm-yes").textContent = yesLabel;
  $("confirm").hidden = false;
  $("confirm-yes").focus();
}
function closeConfirm() { $("confirm").hidden = true; confirmAction = null; }

function floatGain(k, amount) {
  const chip = $("res-" + k);
  if (!chip) return;
  const r = chip.getBoundingClientRect();
  const f = document.createElement("div");
  f.className = "floater" + (k === "crystal" ? " c" : "");
  f.textContent = "+" + amount;
  f.style.left = (r.left + r.width / 2 - 8 + (Math.random() * 10 - 5)) + "px";
  f.style.top = (r.bottom + 14) + "px";
  $("floaters").appendChild(f);
  setTimeout(() => f.remove(), 1200);
  chip.classList.add("bump");
  setTimeout(() => chip.classList.remove("bump"), 380);
}

function applyWorld(w) {
  S.mine = w;
  if (isMine() && S.scene.kind === "room" && !currentRoom()) { S.scene = { kind: "world" }; buildTray(); }
  syncAgents(); refreshHUD();
}

function setView(v) {
  closeVisitMenu();
  if (S.view === v) return;
  S.view = v;
  S.scene = { kind: "world" }; S.worldCam = null;
  setTool(null); closePetCard();
  if (v !== "mine") {
    const f = S.friends[v];
    if (!f || !f.fetchedAt || Date.now() / 1000 - f.fetchedAt > 120) call("fetchFriend", { code: v });
  }
  syncAgents(); buildTray(); refreshHUD(); fitCamera(false);
}

// ------------------------------------------------------------ visit menu
function openVisitMenu() {
  const menu = $("visit-menu"), codes = S.settings.friendCodes || [];
  menu.innerHTML = "";
  if (!codes.length) {
    const p = document.createElement("button");
    p.className = "visit-empty"; p.textContent = "Add friends in Settings to visit their skies.";
    p.onclick = () => { closeVisitMenu(); openSettings(); };
    menu.appendChild(p);
  }
  codes.forEach((code) => {
    const f = S.friends[code], b = document.createElement("button");
    b.className = "visit-item" + (S.view === code ? " on" : "");
    b.setAttribute("role", "menuitem");
    const sub = !f ? "Checking" : f.world ? "Last tended " + ago(cleanWorld(f).last_active) : (f.error || "Couldn't reach this sky.");
    b.innerHTML = "<strong></strong><span></span>";
    b.firstChild.textContent = friendName(code); b.lastChild.textContent = sub;
    b.onclick = () => setView(code);
    menu.appendChild(b);
  });
  menu.hidden = false;
  const r = $("view-friend").getBoundingClientRect();
  menu.style.left = Math.round(r.left + r.width / 2) + "px";
  menu.style.top = Math.round(r.bottom + 8) + "px";
}
function closeVisitMenu() { $("visit-menu").hidden = true; }

// ----------------------------------------------------------- name dialog
let nameCallback = null;
function suggestName() {
  const taken = new Set((S.mine.animals || []).map((a) => a.name));
  const pool = (S.rules.pet_names || ["Pip"]).filter((n) => !taken.has(n));
  const list = pool.length ? pool : S.rules.pet_names;
  return list[Math.floor(Math.random() * list.length)];
}
function openNameDialog(type, cb) {
  nameCallback = cb;
  const spec = S.rules.animals[type];
  $("name-title").textContent = "Name your " + spec.name.toLowerCase();
  $("name-help").innerHTML = '<span class="cost">' + costHTML(spec.cost) + "</span>";
  $("name-input").value = suggestName();
  $("name-dialog").hidden = false;
  $("name-input").focus(); $("name-input").select();
}
function closeNameDialog() { $("name-dialog").hidden = true; nameCallback = null; }

// ------------------------------------------------------------ animal card
let petId = null;
function homesFor(w) {
  const out = w.unlocked.map((id) => ({ home: { island: id }, label: homeName(w, { island: id }) }));
  w.buildings.filter(hasRoom).forEach((b) => out.push({ home: { room: b.id }, label: roomPlaceName(w, b) }));
  return out;
}
function openPetCard(ag, sx, sy) {
  const an = ag.animal, card = $("pet-card");
  petId = an.id;
  $("pet-name").textContent = an.name;
  const where = homeName(S.mine, an.home);
  $("pet-where").textContent = "The " + S.rules.animals[an.type].name.toLowerCase() + ", living " +
    (an.home.room != null ? "in the " + where.charAt(0).toLowerCase() + where.slice(1) : where.charAt(0).toLowerCase() + where.slice(1)) + ".";
  $("pet-rename").value = an.name;
  const sel = $("pet-move"); sel.innerHTML = "";
  homesFor(S.mine).forEach((h, k) => {
    const o = document.createElement("option");
    o.value = String(k); o.textContent = h.label; o.dataset.home = JSON.stringify(h.home);
    if (homeKey(h.home) === homeKey(an.home)) o.selected = true;
    sel.appendChild(o);
  });
  $("pet-release").textContent = "Let " + an.name + " go";
  $("pet-release-confirm").hidden = true; $("pet-release").hidden = false;
  card.hidden = false;
  const cw = card.offsetWidth, ch = card.offsetHeight;
  card.style.left = clamp(sx + 18, 12, S.W - cw - 12) + "px";
  card.style.top = clamp(sy - ch / 2, 70, S.H - ch - 150) + "px";
}
function closePetCard() { $("pet-card").hidden = true; petId = null; }

// ---------------------------------------------------------------- settings
function friendRow(code) {
  const row = document.createElement("div");
  row.className = "code-row friend-row";
  row.innerHTML = '<input class="friend-code" placeholder="Paste a friend\'s world code"><button type="button" class="rm">Remove</button>';
  row.firstChild.value = code || "";
  row.lastChild.onclick = () => { row.remove(); updateAddFriend(); };
  return row;
}
function updateAddFriend() {
  const n = document.querySelectorAll(".friend-row").length, max = S.settings.maxFriends || 5;
  $("add-friend").disabled = n >= max;
  $("add-friend").textContent = n >= max ? "That's the most friends for now" : "Add a friend";
}
function openSettings() {
  const s = S.settings;
  $("set-name").value = S.mine.name || "";
  $("set-name").placeholder = (s.profile || "Your") + "'s sky";
  $("set-token").value = "";
  $("token-status").textContent = s.hasToken ? "A token is saved. Leave this blank to keep it." : "No token saved yet.";
  $("set-mycode").value = s.myCode || "";
  const list = $("friend-list"); list.innerHTML = "";
  const codes = s.friendCodes || [];
  (codes.length ? codes : [""]).forEach((c) => list.appendChild(friendRow(c)));
  updateAddFriend();
  $("settings").hidden = false;
  $("set-name").focus();
}
function closeSettings() { $("settings").hidden = true; }
async function saveSettings() {
  const codes = Array.from(document.querySelectorAll(".friend-code")).map((i) => i.value.trim()).filter(Boolean);
  const r = await call("settings", { name: $("set-name").value, token: $("set-token").value, friendCodes: codes });
  if (r && r.settings) {
    S.settings = r.settings;
    S.mine.name = $("set-name").value.trim().slice(0, 40);
    Object.keys(S.friends).forEach((c) => { if (S.settings.friendCodes.indexOf(c) < 0) delete S.friends[c]; });
    if (!isMine() && S.settings.friendCodes.indexOf(S.view) < 0) setView("mine");
  }
  closeSettings(); refreshHUD();
  toast("Settings saved.");
}

// ------------------------------------------------------- Python callbacks
window.SkyGame = {
  _state: S,
  // Python can call these before the page has finished booting; init carries
  // the same data, so early calls only need to be remembered, not drawn.
  onGain(p) {
    if (!S.rules) return;
    S.mine = p.world;
    Object.keys(p.gains || {}).forEach((k, n) => setTimeout(() => floatGain(k, p.gains[k]), n * 90));
    if (isMine()) syncAgents();
    refreshHUD();
  },
  onSync(s) { S.sync = Object.assign({}, s); if (S.rules) refreshSync(); },
  onFriend(f) {
    if (!f || !f.code) return;
    const first = !(S.friends[f.code] && S.friends[f.code].world);
    S.friends[f.code] = f;
    if (!S.rules) return;
    if (S.view === f.code) {
      if (S.scene.kind === "room" && !currentRoom()) { S.scene = { kind: "world" }; buildTray(); }
      syncAgents(); refreshHUD();
      if (first && f.world) fitCamera(true);
    } else refreshHUD();
    if (!$("visit-menu").hidden) openVisitMenu();
  },
  onSettings(s) { S.settings = s; if (!S.rules) return; if (!$("settings").hidden) $("set-mycode").value = s.myCode || ""; refreshSync(); },
};

// ------------------------------------------------------------------- wire
function wire() {
  $("view-mine").onclick = () => setView("mine");
  $("view-friend").onclick = (e) => { e.stopPropagation(); $("visit-menu").hidden ? openVisitMenu() : closeVisitMenu(); };
  document.addEventListener("pointerdown", (e) => {
    if (!$("visit-menu").hidden && !e.target.closest("#visit-menu") && !e.target.closest("#view-friend")) closeVisitMenu();
    if (!$("pet-card").hidden && !e.target.closest("#pet-card") && e.target !== canvas) closePetCard();
  });
  $("settings-btn").onclick = openSettings;
  $("sync").onclick = openSettings;
  $("settings-cancel").onclick = closeSettings;
  $("settings-save").onclick = saveSettings;
  $("settings").addEventListener("pointerdown", (e) => { if (e.target === $("settings")) closeSettings(); });
  $("settings-sync").onclick = async () => { await call("syncNow"); toast("Saving to the cloud."); };
  $("add-friend").onclick = () => { $("friend-list").appendChild(friendRow("")); updateAddFriend(); $("friend-list").lastChild.firstChild.focus(); };
  $("copy-code").onclick = async () => {
    const code = $("set-mycode").value;
    if (!code) { toast("Your code appears after your first save.", true); return; }
    await call("copy", { text: code }); toast("Copied your world code.");
  };
  $("friend-refresh").onclick = () => { call("fetchFriend", { code: S.view }); $("friend-text").textContent = "Checking on " + friendName(S.view); };
  $("tool-remove").onclick = () => setTool(S.tool && S.tool.kind === "remove" ? null : { kind: "remove" });
  $("exit-room").onclick = exitRoom;
  $("zoom-in").onclick = () => zoomAt(1.2, S.W / 2, S.H / 2);
  $("zoom-out").onclick = () => zoomAt(1 / 1.2, S.W / 2, S.H / 2);
  $("zoom-fit").onclick = () => fitCamera(false);
  $("welcome-ok").onclick = () => { S.mine.flags = Object.assign({}, S.mine.flags, { welcome_dismissed: true }); call("dismissWelcome"); refreshHUD(); fitCamera(false); };
  $("unlock-btn").onclick = () => {
    const nxt = nextLocked(S.mine);
    if (!nxt) return;
    if (!affordable(nxt.cost)) { toast(missingText(nxt.cost), true); return; }
    openConfirm("Raise " + nxt.name + " from the clouds? This spends the materials shown and can't be undone.", "Raise it", async () => {
      const r = await act("unlock", { island: nxt.id });
      if (r && r.ok) fitCamera(false);
    });
  };
  $("confirm-no").onclick = closeConfirm;
  $("confirm-yes").onclick = () => { const f = confirmAction; closeConfirm(); if (f) f(); };
  $("name-cancel").onclick = closeNameDialog;
  $("name-shuffle").onclick = () => { $("name-input").value = suggestName(); $("name-input").focus(); };
  $("name-ok").onclick = () => {
    const name = $("name-input").value.trim();
    if (!name) { $("name-input").focus(); return; }
    const cb = nameCallback; closeNameDialog(); if (cb) cb(name);
  };
  $("name-dialog").addEventListener("pointerdown", (e) => { if (e.target === $("name-dialog")) closeNameDialog(); });
  $("pet-close").onclick = closePetCard;
  $("pet-rename-btn").onclick = async () => { if (petId != null) { await act("renameAnimal", { id: petId, name: $("pet-rename").value }); closePetCard(); } };
  $("pet-rename").addEventListener("keydown", (e) => { if (e.key === "Enter") $("pet-rename-btn").click(); });
  $("pet-move-btn").onclick = async () => {
    const opt = $("pet-move").selectedOptions[0];
    if (petId == null || !opt) return;
    const r = await act("moveAnimal", { id: petId, home: JSON.parse(opt.dataset.home) });
    if (r && r.ok) closePetCard();
  };
  $("pet-release").onclick = () => { $("pet-release").hidden = true; $("pet-release-confirm").hidden = false; };
  $("pet-keep").onclick = () => { $("pet-release").hidden = false; $("pet-release-confirm").hidden = true; };
  $("pet-bye").onclick = async () => { if (petId != null) { const id = petId; closePetCard(); await act("releaseAnimal", { id }); } };

  const items = $("tray-items");
  items.addEventListener("wheel", (e) => {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { e.preventDefault(); items.scrollLeft += e.deltaY; }
  }, { passive: false });
  items.addEventListener("scroll", trayEdges);
  window.addEventListener("resize", () => { resize(); fitCamera(true); trayEdges(); });
  setInterval(refreshSync, 30000);
}

async function start() {
  resize();
  initSky();
  S.tod = timeOfDay(clockMinutes());
  wire();
  let data = null;
  for (let attempt = 0; attempt < 25 && !(data && data.rules); attempt++) {
    try { data = await Promise.race([call("init"), new Promise((r) => setTimeout(() => r(null), 700))]); }
    catch (e) { data = null; }
    if (!(data && data.rules)) await new Promise((r) => setTimeout(r, 250));
  }
  if (!data || !data.rules) {
    $("sky-name").textContent = "Sky Islands";
    $("sky-sub").textContent = "Couldn't load your world. Close this window and open it again.";
    requestAnimationFrame(render);
    return;
  }
  S.rules = data.rules;
  setupTimes(S.rules);
  S.mine = data.world;
  S.mine.animals = S.mine.animals || []; S.mine.interiors = S.mine.interiors || {};
  S.settings = data.settings || {};
  S.sync = data.sync || {};
  (data.friends || []).forEach((f) => { if (f.code && (f.world || f.error) && !S.friends[f.code]) S.friends[f.code] = f; });
  S.rules.islands.forEach((isl) => { S.geo[isl.id] = buildGeometry(isl); });
  syncAgents();
  buildTray();
  refreshHUD();
  fitCamera(true);
  requestAnimationFrame(render);
}

start();
})();
