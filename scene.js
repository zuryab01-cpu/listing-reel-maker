// Turns one photo and its depth map into a small 3D set the camera can really move through.
// Three layers: 0 = everything, with hidden parts filled in; 1 = surfaces that hide something; 2 = object edges, cut out softly.
const CELL = 4;
export function build(px, W, H, d, dw, dh, { far = .22, reach = .4, tau = .07 } = {}) {
  const N = W * H, sorted = Float32Array.from(d).sort(), lo = sorted[Math.floor(d.length * .004)], hi = sorted[Math.floor(d.length * .996)] - lo || 1;
  const n = new Float32Array(d.length); for (let i = 0; i < n.length; i++) n[i] = Math.min(1.04, Math.max(-.01, (d[i] - lo) / hi));
  const D = grow(calm(calm(n, dw, dh), dw, dh), dw, dh, W, H), r = Math.max(3, Math.round(3.1 * Math.max(W / dw, H / dh))), T = tau * .62, half = tau / 2, m = 4 * CELL, z = v => far + (1 - far) * v;
  const mx = slide(D, W, H, r, 1), mn = slide(D, W, H, r, 0), top = slide(mn, W, H, r, 1), bot = slide(mx, W, H, r, 0);

  // Edges. A real edge jumps; a floor or counter seen at a low angle only slopes. Thin things (rods, chair backs) are caught by the two hats.
  const step = new Uint8Array(N), thin = new Uint8Array(N), sure = new Uint8Array(N);
  const jump = (o, a, k, n, st) => { const p = Math.max(0, a - k), q = Math.min(n - 1, a + k), p2 = Math.max(0, p - k), q2 = Math.min(n - 1, q + k), b = o - a * st; return Math.abs(D[b + q * st] - D[b + p * st]) - Math.abs(D[b + q2 * st] - D[b + q * st]) - Math.abs(D[b + p * st] - D[b + p2 * st]); };
  for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i++) {
    if (mx[i] - mn[i] < tau) continue; const up = D[i] - top[i], v = Math.max(up, bot[i] - D[i], jump(i, x, r, W, 1), jump(i, y, r, H, W)); if (v <= T) continue;
    step[i] = 1; if (up > T) thin[i] = 1; if (v > T * 1.7) sure[i] = 1;
  }
  const close = slide(sure, W, H, 2 * r, 1); for (let i = 0; i < N; i++) if (!close[i]) step[i] = thin[i] = 0; // weak edges only count next to strong ones
  const zone = slide(step, W, H, Math.ceil(r / 2), 1), E = new Uint8Array(N), t = new Float32Array(N), rim = [];
  for (let i = 0; i < N; i++) if (zone[i] && mx[i] - mn[i] > tau) E[i] = 1;
  for (const c of parts(E, W, H)) { let top = 0; for (const i of c) top = Math.max(top, mx[i] - mn[i]); if (top < tau * 1.6 || c.length < 90) for (const i of c) E[i] = thin[i] = 0; } // faint or tiny: leave the surface whole
  for (let i = 0; i < N; i++) if (E[i]) { t[i] = (D[i] - mn[i]) / (mx[i] - mn[i]); if (t[i] < .15) rim.push(i); }
  const near = slide(E, W, H, m, 1);

  // Where exactly does the object end? Compare each edge pixel with the colours safely on either side; where both sides look alike, trust the depth.
  const A = new Float32Array(N), R = 7, box = (2 * R + 1) ** 2, cs = new Float32Array(box), ts = new Float32Array(box), gs = new Float32Array(box);
  for (let v = -R, k = 0; v <= R; v++) for (let u = -R; u <= R; u++, k++) gs[k] = Math.exp(-(u * u + v * v) / 40);
  for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i++) {
    if (!E[i]) continue;
    const a = px[i * 4], b = px[i * 4 + 1], c = px[i * 4 + 2], mid = (mx[i] + mn[i]) / 2; let sum = 0, f0 = 0, f1 = 0, f2 = 0, fw = 0, b0 = 0, b1 = 0, b2 = 0, bw = 0;
    for (let v = -R, k = 0; v <= R; v++) { const yy = Math.min(H - 1, Math.max(0, y + v)) * W; for (let u = -R; u <= R; u++, k++) {
      const j = yy + Math.min(W - 1, Math.max(0, x + u)), o = j * 4, r = px[o], g = px[o + 1], l = px[o + 2], e = (r - a) ** 2 + (g - b) ** 2 + (l - c) ** 2, q = E[j] ? t[j] : D[j] > mid ? 1 : 0;
      cs[k] = e; ts[k] = q; sum += e < 6000 ? e : 6000;
      if (q > .85) { const w = gs[k]; f0 += w * r; f1 += w * g; f2 += w * l; fw += w; } else if (q < .15) { const w = gs[k]; b0 += w * r; b1 += w * g; b2 += w * l; bw += w; }
    } }
    const sg = 1 / (2 * Math.min(200, Math.max(10, .12 * sum / box))); let s = 0, w = 0;
    for (let k = 0; k < box; k++) { const g = Math.exp(-cs[k] * sg) * gs[k]; s += g * ts[k]; w += g; }
    s /= w;
    if (fw > .3 && bw > .3) { // position between the two colours
      f0 = f0 / fw - (b0 /= bw); f1 = f1 / fw - (b1 /= bw); f2 = f2 / fw - (b2 /= bw); const l = f0 * f0 + f1 * f1 + f2 * f2, d = Math.sqrt(l), k = Math.min(1, Math.max(0, (d - 14) / 40)) * .75;
      if (k) s += k * (Math.min(1, Math.max(0, ((a - b0) * f0 + (b - b1) * f1 + (c - b2) * f2) / l)) - s);
    }
    A[i] = ss(.3, .7, s);
  }

  /** Spread each seed outwards: every pixel that may be entered learns its nearest seed. */
  const nearest = (src, seeds, enter, far, own) => {
    const dist = new Float32Array(N).fill(1e9); let q = seeds; if (own) for (const i of seeds) dist[i] = 0;
    for (let first = true; q.length; first = false) {
      const next = [];
      for (const i of q) {
        const s = first ? i : src[i], sx = s % W, sy = (s - sx) / W, x = i % W, y = (i - x) / W, lim = typeof far === 'number' ? far * far : far(s);
        for (let v = Math.max(0, y - 1); v <= Math.min(H - 1, y + 1); v++) for (let u = Math.max(0, x - 1); u <= Math.min(W - 1, x + 1); u++) {
          const j = v * W + u, e = (u - sx) ** 2 + (v - sy) ** 2; if (e < dist[j] && e <= lim && enter(j, s, i)) { dist[j] = e; src[j] = s; next.push(j); }
        }
      }
      q = next;
    }
    return dist;
  };

  // Near side of every edge, carried a little past it. Thin things become flat so rods stay straight.
  const F = D.slice(), fs = new Int32Array(N).fill(-1), V = D.slice(), seeds = [];
  for (const c of parts(thin, W, H)) {
    if (c.length < 24) continue; const p = plane(c, W, i => D[i], i => t[i] > .6 ? t[i] : 0); if (!p) continue;
    let e = 0, k = 0; for (const i of c) if (t[i] > .8) { e += (p(i) - D[i]) ** 2; k++; }
    if (k && Math.sqrt(e / k) < .06) for (const i of c) { V[i] = p(i); fs[i] = i; }
  }
  for (let i = 0; i < N; i++) if (E[i] && t[i] > .85) fs[i] = i;
  { const inner = [], g = new Int32Array(N).fill(-1); for (let i = 0; i < N; i++) if (fs[i] === i) { inner.push(i); g[i] = i; } // the object's own surface just inside the edge
    nearest(g, inner, (j, s, i) => (!E[j] || t[j] > .5) && Math.abs(D[j] - D[i]) < .03, m + r, 1); for (let i = 0; i < N; i++) if (g[i] >= 0 && fs[i] < 0 && !E[i]) { fs[i] = i; A[i] = 1; } }
  for (let i = 0; i < N; i++) if (fs[i] === i) seeds.push(i);
  nearest(fs, seeds, j => near[j] && fs[j] !== j, 2.5 * r + m, 1);
  for (let i = 0; i < N; i++) if (near[i]) F[i] = fs[i] >= 0 ? V[fs[i]] : mx[i];
  relax(F, W, H, near, half, 6);

  // Far side of every edge, carried under the object.
  const O = D.slice(), os = new Int32Array(N).fill(-1); for (const i of rim) os[i] = i;
  nearest(os, rim, j => E[j] && t[j] >= .15, 3 * r, 1);
  for (let i = 0; i < N; i++) if (E[i] && t[i] >= .15) O[i] = os[i] >= 0 ? D[os[i]] : mn[i];
  relax(O, W, H, E, half, 6);

  // What lies behind: walk from the far side of each edge in under whatever is in front, as far as the camera could ever reveal.
  const B = O.slice(), src = new Int32Array(N).fill(-1), room = s => { const x = Math.min(Math.abs(s % W - W / 2), W * .36), y = Math.abs(Math.floor(s / W) - H / 2), f = z(mx[s]); return Math.min(H * .11, Math.max(14, 8 + 1.2 * Math.hypot(x, y) * reach * (f - z(D[s])) / (1 - reach * f))) ** 2; };
  const dist = nearest(src, rim, (j, s) => O[j] - D[s] > half || (E[j] && t[j] >= .15 && F[j] - D[s] > half), room);
  const hid = new Uint8Array(N); for (let i = 0; i < N; i++) if (src[i] >= 0) { B[i] = D[src[i]]; hid[i] = 1; }
  relax(B, W, H, hid, tau * .6, 14);

  // Which colours are missing? Keep clear of each object's own blurred outline.
  const back = new Uint8Array(N), ring = new Uint8Array(N); // hidden behind something / just under an edge
  for (let i = 0; i < N; i++) { if (hid[i] && (O[i] - B[i] > half || (E[i] && A[i] > .15))) back[i] = 1; if (E[i] && A[i] > .15) ring[i] = 1; }
  const need = slide(back, W, H, 2, 1), under = slide(ring, W, H, 2, 1);
  for (let i = 0; i < N; i++) { if (need[i] && !back[i] && !(E[i] && O[i] - B[i] < half)) need[i] = 0; if (under[i] && !E[i]) under[i] = 0; }
  const fill = mirror(need, B, i => src[i] >= 0 ? src[i] : os[i], 1), low = mirror(under, O, i => os[i], 0);
  /** Reflect a surface across the edge that hides it. Marks pixels whose surface is itself partly hidden, which the AI fill would get wrong. */
  function mirror(on, L, first, mark) {
    const from = new Int32Array(N).fill(-1), start = [], out = new Uint8ClampedArray(px); for (let i = 3; i < N * 4; i += 4) out[i] = 0;
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) { const i = y * W + x; if (on[i]) continue; for (const j of [i - 1, i + 1, i - W, i + W]) if (on[j] && Math.abs(D[i] - L[j]) < tau * .7) { from[i] = i; start.push(i); break; } }
    nearest(from, start, (j, s, i) => on[j] && Math.abs(L[j] - (on[i] ? L[i] : D[i])) < tau, H * .13, 1);
    for (let i = 0; i < N; i++) {
      if (!on[i]) continue; const s = from[i] >= 0 ? from[i] : first(i); if (s < 0) { on[i] = 0; continue; }
      const sx = s % W, sy = (s - sx) / W, x = i % W, y = (i - x) / W; let best = s;
      for (const f of [1, .7, .45, .2]) { const a = Math.round(sx + (sx - x) * f), b = Math.round(sy + (sy - y) * f); if (a < 0 || b < 0 || a >= W || b >= H) continue; const j = b * W + a; if (!on[j] && Math.abs(D[j] - L[i]) < tau) { best = j; break; } }
      for (let c = 0; c < 3; c++) out[i * 4 + c] = px[best * 4 + c]; out[i * 4 + 3] = 255; if (mark) on[i] = hid[s] && O[s] - B[s] > half ? 2 : 1;
    }
    return out;
  }

  // Meshes. Layer 1 is torn where a surface ends; layer 2 must cover every part of it that is not solid, so nothing shows through.
  const gw = Math.ceil(W / CELL) + 1, gh = Math.ceil(H / CELL) + 1, at = (x, y) => Math.min(H - 1, y * CELL) * W + Math.min(W - 1, x * CELL), k1 = 1 - far;
  const sample = f => { const o = new Float32Array(gw * gh); for (let y = 0, k = 0; y < gh; y++) for (let x = 0; x < gw; x++, k++) o[k] = z(f[at(x, y)]); return o; };
  const cell = (x, y, f) => { for (let v = y * CELL, y1 = Math.min(H - 1, v + CELL); v <= y1; v++) for (let u = x * CELL, x1 = Math.min(W - 1, u + CELL); u <= x1; u++) f(v * W + u); };
  const G = [sample(B), sample(O)], one = [], two = [], cut = .045 * k1, fade = new Float32Array(gw * gh).fill(1), torn = new Uint8Array(gw * gh), hides = new Uint8Array(gw * gh), solid = new Uint8Array(gw * gh);
  for (let k = 0; k < hides.length; k++) hides[k] = G[1][k] - G[0][k] > half * k1 ? 1 : 0;
  const reachy = slide(hides, gw, gh, 3, 1);
  for (let y = 0; y < gh - 1; y++) for (let x = 0; x < gw - 1; x++) {
    const c = y * gw + x, t1 = [c, c + 1, c + gw], t2 = [c + gw, c + 1, c + gw + 1]; let on = 0;
    if (reachy[c] || reachy[c + gw + 1]) for (const q of [t1, t2]) {
      const h = q.map(k => G[1][k]); if ((q.some(k => hides[k]) || q.every(k => !E[at(k % gw, Math.floor(k / gw))])) && Math.max(...h) - Math.min(...h) < cut) { one.push(...q); on++; }
    }
    solid[c] = on; if (on < 2) for (const k of [...t1, c + gw + 1]) torn[k] = 1;
  }
  const wide = slide(torn, gw, gh, 1, 1); for (let k = 0; k < fade.length; k++) fade[k] = torn[k] ? 0 : wide[k] ? .5 : 1; // its rim melts away instead of ending in steps
  for (let y = 0; y < gh - 1; y++) for (let x = 0; x < gw - 1; x++) {
    const c = y * gw + x; if (solid[c] === 2 && fade[c] + fade[c + 1] + fade[c + gw] + fade[c + gw + 1] === 4 || !(reachy[c] || reachy[c + 1] || reachy[c + gw] || reachy[c + gw + 1])) continue;
    cell(x, y, i => { if (!E[i] && F[i] - D[i] < .06) { A[i] = 1; F[i] = D[i]; near[i] = 1; } });
  }
  G.push(sample(F));
  for (let y = 0; y < gh - 1; y++) for (let x = 0; x < gw - 1; x++) { let a = 0; cell(x, y, i => { if (near[i] && A[i] > .01) a = 1; }); if (a) two.push(y * gw + x); }
  two.sort((a, b) => G[2][a] - G[2][b]);
  const quads = new Uint32Array(two.length * 6); two.forEach((c, k) => quads.set([c, c + 1, c + gw, c + gw, c + 1, c + gw + 1], k * 6));
  const alpha = new Uint8Array(N); for (let i = 0; i < N; i++) alpha[i] = A[i] * 255;
  // Where the room is deepest: the camera walks towards it.
  let fx = 0, fs_ = 0; for (let y = Math.floor(gh * .3); y < gh * .75; y++) for (let x = 0; x < gw; x++) { const q = Math.max(0, 1 - (G[1][y * gw + x] - far) / k1) ** 12; fx += q * x; fs_ += q; }
  const z2 = G.map((g, l) => { const o = new Float32Array(g.length * 2); for (let i = 0; i < g.length; i++) { o[i * 2] = g[i]; o[i * 2 + 1] = l === 1 ? fade[i] : 1; } return o; });
  return { W, H, gw, gh, cell: CELL, z: z2, index: [new Uint32Array(one), quads], alpha, fill, low, need, focus: fs_ ? (fx / fs_ / (gw - 1) - .5) * W / H : 0 };
}
const ss = (a, b, x) => { x = Math.min(1, Math.max(0, (x - a) / (b - a))); return x * x * (3 - 2 * x); };
/** Connected pieces of a mask. */
function parts(m, W, H) {
  const seen = new Uint8Array(m.length), out = [];
  for (let i = 0; i < m.length; i++) {
    if (!m[i] || seen[i]) continue; const c = [i]; seen[i] = 1;
    for (let k = 0; k < c.length; k++) { const x = c[k] % W, y = (c[k] - x) / W; for (let v = Math.max(0, y - 1); v <= Math.min(H - 1, y + 1); v++) for (let u = Math.max(0, x - 1); u <= Math.min(W - 1, x + 1); u++) { const j = v * W + u; if (m[j] && !seen[j]) { seen[j] = 1; c.push(j); } } }
    out.push(c);
  }
  return out;
}
/** Weighted least-squares plane through z(i) at the listed pixels, gently pulled towards flat. */
function plane(ids, W, z, w) {
  let s = 0, mx = 0, my = 0, mz = 0; for (const i of ids) { const k = w(i), x = i % W; s += k; mx += k * x; my += k * (i - x) / W; mz += k * z(i); } if (s < 6) return null; mx /= s; my /= s; mz /= s;
  let xx = s * 40, yy = s * 40, xy = 0, xz = 0, yz = 0; for (const i of ids) { const k = w(i), x = i % W - mx, y = Math.floor(i / W) - my, v = z(i) - mz; xx += k * x * x; yy += k * y * y; xy += k * x * y; xz += k * x * v; yz += k * y * v; }
  const g = xx * yy - xy * xy, a = (xz * yy - yz * xy) / g, b = (yz * xx - xz * xy) / g; return i => mz + a * (i % W - mx) + b * (Math.floor(i / W) - my);
}
function relax(f, W, H, on, lim, n) {
  const ids = []; for (let i = 0; i < f.length; i++) if (on[i]) ids.push(i);
  for (let k = 0; k < n; k++) for (const i of ids) {
    const x = i % W, y = (i - x) / W, c = f[i]; let s = c, w = 1, j;
    if (x && on[j = i - 1] && Math.abs(f[j] - c) < lim) { s += f[j]; w++; } if (x < W - 1 && on[j = i + 1] && Math.abs(f[j] - c) < lim) { s += f[j]; w++; }
    if (y && on[j = i - W] && Math.abs(f[j] - c) < lim) { s += f[j]; w++; } if (y < H - 1 && on[j = i + W] && Math.abs(f[j] - c) < lim) { s += f[j]; w++; }
    f[i] = s / w;
  }
}
/** Smooth out the depth model's grain without blurring real edges. */
function calm(a, w, h) {
  const o = new Float32Array(a.length), R = 2;
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    const c = a[i]; let s = 0, n = 0;
    for (let v = Math.max(0, y - R); v <= Math.min(h - 1, y + R); v++) for (let u = Math.max(0, x - R); u <= Math.min(w - 1, x + R); u++) { const q = a[v * w + u], e = (q - c) / .03, k = 1 / (1 + e * e * e * e); s += k * q; n += k; }
    o[i] = s / n;
  }
  return o;
}
function grow(a, w, h, W, H) {
  const o = new Float32Array(W * H);
  for (let y = 0; y < H; y++) { const v = Math.min(h - 1, Math.max(0, (y + .5) * h / H - .5)), y0 = Math.floor(v), y1 = Math.min(h - 1, y0 + 1), fy = v - y0;
    for (let x = 0; x < W; x++) { const u = Math.min(w - 1, Math.max(0, (x + .5) * w / W - .5)), x0 = Math.floor(u), x1 = Math.min(w - 1, x0 + 1), fx = u - x0;
      o[y * W + x] = (a[y0 * w + x0] * (1 - fx) + a[y0 * w + x1] * fx) * (1 - fy) + (a[y1 * w + x0] * (1 - fx) + a[y1 * w + x1] * fx) * fy; } }
  return o;
}
/** Largest (or smallest) value within r, in a square. */
function slide(a, W, H, r, max) {
  const C = a.constructor, m = new C(a.length), o = new C(a.length);
  const go = (s, d, n, len, st, ln) => { for (let l = 0; l < ln; l++) { const b = l * len; for (let x = 0; x < n; x++) { let v = s[b + x * st]; for (let k = Math.max(0, x - r), e = Math.min(n - 1, x + r); k <= e; k++) { const c = s[b + k * st]; if (max ? c > v : c < v) v = c; } d[b + x * st] = v; } } };
  go(a, m, W, W, 1, H); go(m, o, H, 1, W, W); return o;
}
