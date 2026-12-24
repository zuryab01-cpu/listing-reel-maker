// Turns one photo and its depth map into a small 3D set the camera can really move through.
// Three layers: 0 = everything, with hidden parts filled in; 1 = surfaces that hide something; 2 = object edges, cut out softly.
const CELL = 4;
export function build(px, W, H, d, dw, dh, { far, reach = .45, tau = .07, wide = false } = {}) { // wide: clear a wider rim, worth it when an AI model repaints it
  const N = W * H, sorted = Float32Array.from(d).sort(), lo = sorted[Math.floor(d.length * .004)], hi = sorted[Math.floor(d.length * .996)] - lo || 1;
  const n = new Float32Array(d.length); for (let i = 0; i < n.length; i++) n[i] = Math.min(1.04, Math.max(-.01, (d[i] - lo) / hi));
  const still = calm(calm(n, dw, dh), dw, dh), D = grow(still, dw, dh, W, H); far ??= farthest(still, dw, dh);
  const r = Math.max(3, Math.round(3.1 * Math.max(W / dw, H / dh))), T = tau * .62, half = tau / 2, m = 4 * CELL, z = v => far + (1 - far) * v;
  let mx, mn, top, bot; const spread = () => { mx = slide(D, W, H, r, 1); mn = slide(D, W, H, r, 0); top = slide(mn, W, H, r, 1); };
  spread(); if (rods(D, top, px, W, H, T)) spread(); bot = slide(mx, W, H, r, 0);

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
  const F = D.slice(), fs = new Int32Array(N).fill(-1), V = D.slice(), seeds = [], flatThin = new Uint8Array(N);
  for (const c of parts(thin, W, H)) {
    if (c.length < 24) continue; const p = plane(c, W, i => D[i], i => t[i] > .6 ? t[i] : 0); if (!p) continue;
    let e = 0, k = 0; for (const i of c) if (t[i] > .8) { e += (p(i) - D[i]) ** 2; k++; }
    if (k && Math.sqrt(e / k) < .06) for (const i of c) { V[i] = p(i); fs[i] = i; flatThin[i] = 1; }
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
  const trace = wide ? .06 : .15, back = new Uint8Array(N), ring = new Uint8Array(N); // hidden behind something / just under an edge
  for (let i = 0; i < N; i++) { if (hid[i] && (O[i] - B[i] > half || (E[i] && A[i] > trace))) back[i] = 1; if (E[i] && A[i] > trace) ring[i] = 1; }
  const need = slide(back, W, H, wide ? 3 : 2, 1), under = slide(ring, W, H, 2, 1), wire = new Uint8Array(N); for (let i = 0; i < N; i++) if (thin[i] && ring[i]) wire[i] = 1;
  const rim2 = slide(wire, W, H, 5, 1); for (let i = 0; i < N; i++) if (rim2[i]) under[i] = need[i] = 1; // rods leave a faint outline otherwise
  for (let i = 0; i < N; i++) { if (need[i] && !back[i] && !(E[i] && O[i] - B[i] < half)) need[i] = 0; if (under[i] && !E[i]) under[i] = 0; }
  const fill = mirror(need, B, i => src[i] >= 0 ? src[i] : os[i], 1), low = mirror(under, O, i => os[i], 0);
  // The object in front of each hidden part. The AI painter must not see it, or it would paint more of that object instead of what is behind.
  const veil = new Uint8Array(N); if (wide) { const v = new Int32Array(N).fill(-1), seeds = []; for (let i = 0; i < N; i++) if (need[i]) seeds.push(i); nearest(v, seeds, (j, s) => !need[j] && D[j] - B[s] > half, H * .09, 1); for (let i = 0; i < N; i++) if (v[i] >= 0 && !need[i]) veil[i] = 1; }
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
  const lift = ease(D, E, gw, gh, at, k1), G = [sample(B), sample(O)], one = [], two = [], cut = .045 * k1, fade = new Float32Array(gw * gh).fill(1), torn = new Uint8Array(gw * gh), hides = new Uint8Array(gw * gh), solid = new Uint8Array(gw * gh);
  for (let k = 0; k < hides.length; k++) { hides[k] = G[1][k] - G[0][k] > half * k1 ? 1 : 0; if (lift[k]) { G[1][k] += lift[k]; if (!hid[at(k % gw, Math.floor(k / gw))]) G[0][k] += lift[k]; } }
  const reachy = slide(hides, gw, gh, 3, 1);
  for (let y = 0; y < gh - 1; y++) for (let x = 0; x < gw - 1; x++) {
    const c = y * gw + x, t1 = [c, c + 1, c + gw], t2 = [c + gw, c + 1, c + gw + 1]; let on = 0;
    if (reachy[c] || reachy[c + gw + 1]) for (const q of [t1, t2]) {
      const h = q.map(k => G[1][k]); if ((q.some(k => hides[k]) || q.every(k => !E[at(k % gw, Math.floor(k / gw))])) && Math.max(...h) - Math.min(...h) < cut) { one.push(...q); on++; }
    }
    solid[c] = on; if (on < 2) for (const k of [...t1, c + gw + 1]) torn[k] = 1;
  }
  const soft = slide(torn, gw, gh, 1, 1); for (let k = 0; k < fade.length; k++) fade[k] = torn[k] ? 0 : soft[k] ? .5 : 1; // its rim melts away instead of ending in steps
  for (let y = 0; y < gh - 1; y++) for (let x = 0; x < gw - 1; x++) {
    const c = y * gw + x; if (solid[c] === 2 && fade[c] + fade[c + 1] + fade[c + gw] + fade[c + gw + 1] === 4 || !(reachy[c] || reachy[c + 1] || reachy[c + gw] || reachy[c + gw + 1])) continue;
    cell(x, y, i => { if (!E[i] && F[i] - D[i] < .06) { A[i] = 1; F[i] = D[i]; near[i] = 1; } });
  }
  // Right at its edge the depth of an object already dips towards what is behind. Continue the object's own surface out to the edge instead, or straight lines there would bend.
  const front = sample(F), own = new Uint8Array(N), S = Math.round(2.2 * r) + 4; for (let i = 0; i < N; i++) if (flatThin[i] || (!E[i] && F[i] === D[i] && (!near[i] || A[i] === 1))) own[i] = 1;
  for (let y = 0, k = 0; y < gh; y++) for (let x = 0; x < gw; x++, k++) {
    const i = at(x, y); if (!near[i] || own[i]) continue; const px0 = i % W, py0 = (i - px0) / W, v0 = F[i], q = []; let n = 0, mx = 0, my = 0, mv = 0, lo = 9, hi = -9;
    for (let v = Math.max(0, py0 - S); v <= Math.min(H - 1, py0 + S); v += 2) for (let u = Math.max(0, px0 - S); u <= Math.min(W - 1, px0 + S); u += 2) {
      const j = v * W + u, e = V[j]; if (!own[j] || Math.abs(e - v0) > .1) continue;
      const dx = u - px0, dy = v - py0, g = Math.exp(-(dx * dx + dy * dy) / (S * S * .45)); n += g; mx += g * dx; my += g * dy; mv += g * e; if (e < lo) lo = e; if (e > hi) hi = e; q.push(dx, dy, e, g);
    }
    if (q.length < 32) continue; mx /= n; my /= n; mv /= n; let xx = n * 9, yy = n * 9, xy = 0, xv = 0, yv = 0;
    for (let c = 0; c < q.length; c += 4) { const a = q[c] - mx, b = q[c + 1] - my, e = q[c + 2] - mv, g = q[c + 3]; xx += g * a * a; yy += g * b * b; xy += g * a * b; xv += g * a * e; yv += g * b * e; }
    const det = xx * yy - xy * xy, pad = Math.max(.01, (hi - lo) * .5); front[k] = z(Math.min(hi + pad, Math.max(lo - pad, mv - mx * (xv * yy - yv * xy) / det - my * (yv * xx - xv * xy) / det)));
  }
  G.push(front); for (let k = 0; k < lift.length; k++) if (lift[k]) { const i = at(k % gw, Math.floor(k / gw)); if (!near[i] || F[i] === D[i]) G[2][k] += lift[k]; }
  for (let y = 0; y < gh - 1; y++) for (let x = 0; x < gw - 1; x++) { let a = 0; cell(x, y, i => { if (near[i] && A[i] > .01) a = 1; }); if (a) two.push(y * gw + x); }
  two.sort((a, b) => G[2][a] - G[2][b]);
  const quads = new Uint32Array(two.length * 6); two.forEach((c, k) => quads.set([c, c + 1, c + gw, c + gw, c + 1, c + gw + 1], k * 6));
  const alpha = new Uint8Array(N); for (let i = 0; i < N; i++) alpha[i] = A[i] * 255;
  // Where the room is deepest: the camera walks towards it.
  let fx = 0, fs_ = 0; for (let y = Math.floor(gh * .3); y < gh * .75; y++) for (let x = 0; x < gw; x++) { const q = Math.max(0, 1 - (G[1][y * gw + x] - far) / k1) ** 12; fx += q * x; fs_ += q; }
  const z2 = G.map((g, l) => { const o = new Float32Array(g.length * 2); for (let i = 0; i < g.length; i++) { o[i * 2] = g[i]; o[i * 2 + 1] = l === 1 ? fade[i] : 1; } return o; });
  return { W, H, gw, gh, far, cell: CELL, z: z2, index: [new Uint32Array(one), quads], alpha, fill, low, need, veil, focus: fs_ ? (fx / fs_ / (gw - 1) - .5) * W / H : 0 };
}
/** Small steps are not cut out: the surface bends there. Carry the front surface a little past its outline and spread the bend behind it, or the outline would zigzag. */
function ease(D, E, gw, gh, at, k1) {
  const n = gw * gh, g = new Float32Array(n), shut = new Uint8Array(n), gx = new Float32Array(n), gy = new Float32Array(n), up = new Float32Array(n), on = new Uint8Array(n);
  for (let y = 0, k = 0; y < gh; y++) for (let x = 0; x < gw; x++, k++) { const i = at(x, y); g[k] = D[i]; shut[k] = E[i]; }
  const hi = slide(g, gw, gh, 2, 1), flat = (a, b) => a * b <= 0 ? 0 : Math.abs(a) < Math.abs(b) ? a : b; // slope of the surface itself, not of the step beside it
  for (let y = 2; y < gh - 2; y++) for (let x = 2; x < gw - 2; x++) { const k = y * gw + x; gx[k] = flat(g[k + 2] - g[k], g[k] - g[k - 2]) / 2; gy[k] = flat(g[k + 2 * gw] - g[k], g[k] - g[k - 2 * gw]) / 2; }
  for (let y = 2; y < gh - 2; y++) for (let x = 2; x < gw - 2; x++) {
    const k = y * gw + x; if (shut[k] || hi[k] - g[k] < .012) continue; let top = 0;
    for (let v = -2; v <= 2; v++) for (let u = -2; u <= 2; u++) { const j = k + v * gw + u; if (shut[j] || shut[k + (v >> 1) * gw + (u >> 1)]) continue; const e = g[j] - gx[j] * u - gy[j] * v - g[k]; if (e > top && e < .16) top = e; }
    up[k] = top * ss(.012, .03, top);
  }
  for (let y = 2; y < gh - 2; y++) for (let x = 2; x < gw - 2; x++) { const k = y * gw + x; if (up[k]) for (let v = -2; v <= 2; v++) for (let u = -2; u <= 2; u++) on[k + v * gw + u] = 1; }
  let a = g.map((v, k) => v + up[k]);
  for (let pass = 0; pass < 2; pass++) for (const s of [1, gw]) { const b = a.slice(); for (let y = 1; y < gh - 1; y++) for (let x = 1; x < gw - 1; x++) { const k = y * gw + x; if (on[k] && !shut[k] && !shut[k - s] && !shut[k + s]) b[k] = (a[k - s] + 2 * a[k] + a[k + s]) / 4; } a = b; }
  return a.map((v, k) => shut[k] ? 0 : (v - g[k]) * k1);
}
const ss = (a, b, x) => { x = Math.min(1, Math.max(0, (x - a) / (b - a))); return x * x * (3 - 2 * x); };
/** How deep is this room really? The depth model gives near and far only up to an unknown offset, but every level surface (floor, ceiling, counter) must vanish at eye level,
 *  halfway up a straight photo. Each such spot votes for the offset that makes it so. Returns how near the farthest point is, compared with the nearest: a close-up scores high, a long room low. */
function farthest(n, w, h) {
  const s = 6, bins = new Float32Array(220), at = (x, y) => { let v = 0; for (let b = -2; b <= 2; b += 2) for (let a = -2; a <= 2; a += 2) v += n[(y + b) * w + x + a]; return v / 9; }; let votes = 0, seen = 0;
  for (let y = s + 2; y < h - s - 2; y += 2) {
    const e = y + .5 - h / 2; if (Math.abs(e) < .06 * h) continue;
    for (let x = s + 2; x < w - s - 2; x += 2) {
      seen++; const c = at(x, y), u = at(x, y - s), d = at(x, y + s), gy = (d - u) / (2 * s), g = Math.abs(gy); if (g * h < .12 || gy * e < 0 || Math.abs(d - 2 * c + u) / s > .25 * g + 2e-4) continue;
      const l = at(x - s, y), r = at(x + s, y); if (Math.abs(r - l) / (2 * s) > .35 * g || Math.abs(r - 2 * c + l) / s > .25 * g + 2e-4) continue;
      const k = Math.round((gy * e - c + .4) * 50); if (k >= 0 && k < bins.length) { bins[k]++; votes++; }
    }
  }
  if (votes < .012 * seen) return .36; // no floor or ceiling in view: most likely a close-up
  let best = 0, top = 0; for (let k = 0; k < bins.length; k++) { let v = 0; for (let j = -7; j <= 7; j++) v += (bins[k + j] || 0) * Math.exp(-j * j / 12.5); if (v > top) { top = v; best = k; } }
  const q = Math.max(0, best / 50 - .4); return Math.min(.7, Math.max(.2, q / (1 + q)));
}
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
/** Lamp rods, balusters and table legs: the depth model loses them where they meet a surface. Find each thin upright line, follow it in the photo until it runs into another object, and give it one depth from end to end. */
function rods(D, top, px, W, H, T) {
  const u = W / 1536, m = new Uint8Array(D.length); let found = 0; for (let i = 0; i < m.length; i++) if (D[i] - top[i] > T) m[i] = 1;
  const far = (i, r, g, b) => Math.abs(px[i * 4] - r) + Math.abs(px[i * 4 + 1] - g) + Math.abs(px[i * 4 + 2] - b), mid = a => a.sort((x, y) => x - y)[a.length >> 1];
  for (const c of parts(m, W, H)) {
    let y0 = H, y1 = 0; for (const i of c) { const y = Math.floor(i / W); if (y < y0) y0 = y; if (y > y1) y1 = y; } const n = y1 - y0 + 1; if (n < 44 * u) continue;
    const w = new Float32Array(n), sx = new Float32Array(n), x0 = new Float32Array(n).fill(1e9), x1 = new Float32Array(n), v = new Float32Array(n);
    for (const i of c) { const x = i % W, y = (i - x) / W - y0, k = D[i] - top[i]; w[y] += k; sx[y] += k * x; if (x < x0[y]) x0[y] = x; if (x > x1[y]) x1[y] = x; if (D[i] > v[y]) v[y] = D[i]; }
    const wide = mid([...Array(n).keys()].map(y => x1[y] - x0[y] + 1)); if (wide > 20 * u || n < 3 * wide) continue;
    const side = Math.round(wide / 2 + 6 * u), P = [], C = [], R = [], G = [], B = [];
    const look = (y, x) => { // the pixel near x that stands out most from what is beside it
      const l = y * W + Math.max(0, x - side), q = y * W + Math.min(W - 1, x + side), r = (px[l * 4] + px[q * 4]) / 2, g = (px[l * 4 + 1] + px[q * 4 + 1]) / 2, b = (px[l * 4 + 2] + px[q * 4 + 2]) / 2; let best = -1, at = x;
      for (let k = Math.max(0, x - 5); k <= Math.min(W - 1, x + 5); k++) { const e = far(y * W + k, r, g, b); if (e > best) { best = e; at = k; } } return [at, best, r, g, b];
    };
    for (let y = 0; y < n; y++) { const [x, e] = look(y0 + y, Math.round(sx[y] / w[y])), i = ((y0 + y) * W + x) * 4; P.push([y0 + y, x]); C.push(e); R.push(px[i]); G.push(px[i + 1]); B.push(px[i + 2]); }
    const con = mid([...C]), cr = mid(R), cg = mid(G), cb = mid(B); if (con < 40) continue;
    let a = 0, b = 0; for (let pass = 0, L = P; pass < 2; pass++) { // straight line through them, second time without strays
      let k = 0, my = 0, mx = 0, yy = 0, xy = 0; for (const [y, x] of L) { k++; my += y; mx += x; } my /= k; mx /= k; for (const [y, x] of L) { yy += (y - my) ** 2; xy += (y - my) * (x - mx); } b = xy / yy; a = mx - b * my; if (!pass) L = P.filter(([y, x]) => Math.abs(a + b * y - x) < 5); if (L.length < n * .6) { b = 9; break; } }
    if (Math.abs(b) > .4) continue;
    const depth = mid([...v].slice(Math.floor(n * .55))), same = y => { const x = Math.round(a + b * y); if (x < 6 || x > W - 7) return false; const [k] = look(y, x); return Math.abs(k - x) < 5 && far(y * W + k, cr, cg, cb) < Math.max(36, con * .5); };
    const beside = y => { const x = Math.round(a + b * y), o = Math.min(H - 1, Math.max(0, y)) * W; return Math.min(D[o + Math.max(0, Math.min(W - 1, x - side))], D[o + Math.max(0, Math.min(W - 1, x + side))]); };
    const walk = (y, d) => { let end = y, miss = 0; const q = Math.ceil(n * .25), here = mid([...(d < 0 ? v.slice(0, q) : v.slice(-q))]); for (y += d; y >= 0 && y < H; y += d) if (beside(y) > here - .03 && beside(y) - beside(y - 8 * d) > T) break; else if (same(y)) { end = y; miss = 0; } else if (++miss > 7) break; return end; };
    const ya = walk(y0, -1), yb = walk(y1, 1), hw = Math.max(3, Math.min(6, Math.round(wide / 2))), hold = y => { const e = D[Math.min(H - 1, Math.max(0, y)) * W + Math.round(a + b * y)]; return e > depth - .2 && e < depth + .45 ? e : depth; }, va = hold(ya - 7), vb = hold(yb + 7); // what it hangs from, what it holds
    for (let y = ya; y <= yb; y++) { const x = Math.round(a + b * y), v = va + (vb - va) * (y - ya) / (yb - ya || 1); for (let k = Math.max(0, x - hw); k <= Math.min(W - 1, x + hw); k++) if (D[y * W + k] < v || m[y * W + k]) D[y * W + k] = v; } found++;
  }
  return found;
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
/** Largest (or smallest) value within r, in a square. Three comparisons per pixel, whatever the size. */
function slide(a, W, H, r, max) {
  const C = a.constructor, k = 2 * r + 1, m = new C(a.length), o = new C(a.length), P = W + 2 * r + k, g = new C(P), h = new C(P);
  for (let y = 0; y < H; y++) { // along rows, edges repeated
    const b = y * W, at = i => a[b + (i < r ? 0 : i >= W + r ? W - 1 : i - r)], n = W + 2 * r;
    for (let i = 0; i < n; i++) { const v = at(i), q = i % k ? g[i - 1] : v; g[i] = max ? (v > q ? v : q) : (v < q ? v : q); }
    for (let i = n - 1; i >= 0; i--) { const v = at(i), q = (i + 1) % k && i < n - 1 ? h[i + 1] : v; h[i] = max ? (v > q ? v : q) : (v < q ? v : q); }
    for (let x = 0; x < W; x++) { const p = h[x], q = g[x + 2 * r]; m[b + x] = max ? (p > q ? p : q) : (p < q ? p : q); }
  }
  const n = H + 2 * r, G = new C(n * W), row = i => (i < r ? 0 : i >= H + r ? H - 1 : i - r) * W, L = new C(W); // down columns, a whole row at a time
  for (let i = 0; i < n; i++) { const s = row(i), d = i * W, fresh = i % k === 0; for (let x = 0; x < W; x++) { const v = m[s + x]; if (fresh) G[d + x] = v; else { const q = G[d - W + x]; G[d + x] = max ? (v > q ? v : q) : (v < q ? v : q); } } }
  for (let i = n - 1; i >= 0; i--) {
    const s = row(i), fresh = (i + 1) % k === 0 || i === n - 1; for (let x = 0; x < W; x++) { const v = m[s + x]; if (fresh) L[x] = v; else { const q = L[x]; L[x] = max ? (v > q ? v : q) : (v < q ? v : q); } }
    if (i < H) { const d = i * W, e = (i + 2 * r) * W; for (let x = 0; x < W; x++) { const p = L[x], q = G[e + x]; o[d + x] = max ? (p > q ? p : q) : (p < q ? p : q); } }
  }
  return o;
}
