// Keeps AI clips honest. The AI only saw the photo, so whatever slides in from the edges is invented.
// This lines every moment of a clip up with its first frame (the real photo), then shows only the part that is really in the photo.
const N = 12, MAXZOOM = 1.8;
function grey(ctx, w, h) {
  const d = ctx.getImageData(0, 0, w, h).data, g = new Float32Array(w * h); for (let i = 0; i < g.length; i++) g[i] = .3 * d[i * 4] + .59 * d[i * 4 + 1] + .11 * d[i * 4 + 2];
  const line = (a, r, n, m, dx, dy) => { const o = new Float32Array(a.length); for (let j = 0; j < m; j++) { let s = 0, c = 0; const at = i => a[j * dy + i * dx]; for (let i = 0; i < Math.min(r, n); i++) { s += at(i); c++; } for (let i = 0; i < n; i++) { if (i + r < n) { s += at(i + r); c++; } if (i - r - 1 >= 0) { s -= at(i - r - 1); c--; } o[j * dy + i * dx] = s / c; } } return o; };
  const blur = (a, r) => line(line(a, r, w, h, 1, w), r, h, w, w, 1), a = blur(g, 1), b = blur(g, 9); return a.map((v, i) => v - .75 * b[i]);
}
/** How well frame F matches the window (cx, cy, 1/z wide) of the first frame S. Only the overlap counts. */
function match(S, F, w, h, cx, cy, z, step) {
  let n = 0, all = 0, a = 0, b = 0, aa = 0, bb = 0, ab = 0;
  for (let y = step >> 1; y < h; y += step) for (let x = step >> 1; x < w; x += step) {
    all++; const u = (cx + ((x + .5) / w - .5) / z) * w - .5, v = (cy + ((y + .5) / h - .5) / z) * h - .5; if (u < 0 || v < 0 || u >= w - 1 || v >= h - 1) continue;
    const i = u | 0, j = v | 0, f = u - i, g = v - j, k = j * w + i, s = (S[k] * (1 - f) + S[k + 1] * f) * (1 - g) + (S[k + w] * (1 - f) + S[k + w + 1] * f) * g, t = F[y * w + x];
    n++; a += s; b += t; aa += s * s; bb += t * t; ab += s * t;
  }
  if (n < all * .45) return -1; const va = aa - a * a / n, vb = bb - b * b / n; return va > 0 && vb > 0 ? (ab - a * b / n) / Math.sqrt(va * vb) : -1;
}
function follow(frames, w, h) {
  const S = frames[0], out = [{ x: .5, y: .5, z: 1, q: 1 }]; let p = out[0], v = { x: 0, y: 0, z: 1 };
  for (const F of frames.slice(1)) {
    const from = { x: p.x + v.x, y: p.y + v.y, z: p.z * v.z }, score = (x, y, z, step) => match(S, F, w, h, x, y, z, step) - .02 * Math.hypot(x - from.x, y - from.y); let best = { q: -2, ...from };
    const look = (c, rx, rz, st, step) => { for (let k = -rz; k <= rz; k++) for (let j = -rx; j <= rx; j++) for (let l = -rx; l <= rx; l++) { const x = c.x + l * st, y = c.y + j * st, z = c.z * 1.035 ** (k * st / .03); if (z < .9) continue; const q = score(x, y, z, step); if (q > best.q) best = { x, y, z, q }; } };
    look(from, 5, 4, .03, 3); look({ ...best }, 2, 2, .012, 2); look({ ...best }, 2, 2, .005, 1);
    const top = (a, b, c) => a + c - 2 * b < -1e-6 ? Math.max(-.5, Math.min(.5, .5 * (a - c) / (a - 2 * b + c))) : 0, e = .005; // finer than one step
    best.x += e * top(score(best.x - e, best.y, best.z, 1), best.q, score(best.x + e, best.y, best.z, 1)); best.y += e * top(score(best.x, best.y - e, best.z, 1), best.q, score(best.x, best.y + e, best.z, 1));
    v = { x: (best.x - p.x) * .7, y: (best.y - p.y) * .7, z: (best.z / p.z) ** .7 }; out.push(p = best);
  }
  return out.map((c, i) => { const a = out[i - 1], b = out[i + 1]; return a && b ? { q: c.q, x: (a.x + 2 * c.x + b.x) / 4, y: (a.y + 2 * c.y + b.y) / 4, z: (a.z + 2 * c.z + b.z) / 4 } : c; });
}
/** sink: a small CanvasSink of one shot, d seconds long. `until` is how long the clip stays true to the photo. */
export async function steady(sink, t0, d, w, h, { least = .74, slip = .035 } = {}) {
  const frames = [], keys = []; for (let i = 0; i < N; i++) { const c = (await sink.getCanvas(t0 + i / (N - 1) * (d - .05)))?.canvas; if (!c) break; frames.push(grey(c.getContext('2d', { willReadFrequently: true }), w, h)); }
  const path = follow(frames, w, h); let r = 1;
  for (let i = 0; i < path.length; i++) {
    const { x, y, z, q } = path[i], edge = c => [Math.max(0, .5 - c * z - slip), Math.min(1, .5 + (1 - c) * z + slip)], [x0, x1] = edge(x), [y0, y1] = edge(y), fit = Math.min(1, x1 - x0, y1 - y0);
    if (i && (fit < least || q < .35 || z > MAXZOOM)) break;
    r = Math.min(r, fit); keys.push({ t: i / (N - 1) * (d - .05), r, l: Math.min(x1 - r / 2, Math.max(x0 + r / 2, .5)), m: Math.min(y1 - r / 2, Math.max(y0 + r / 2, .5)), x, y, z });
  }
  return { keys, until: keys.length === path.length ? d : keys.at(-1).t };
}
function at(k, t) {
  let i = 0; while (i < k.length - 2 && t > k[i + 1].t) i++; const a = k[i], b = k[i + 1], f = Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t))), p = k[Math.max(0, i - 1)], n = k[Math.min(k.length - 1, i + 2)], g = f * f, e = g * f;
  return q => (2 * e - 3 * g + 1) * a[q] + (e - 2 * g + f) * (b[q] - p[q]) / 2 + (3 * g - 2 * e) * b[q] + (e - g) * (n[q] - a[q]) / 2;
}
/** Which part of the stored frame (filmed at time f) to show at time t. Moving that window between frames keeps slowed-down clips smooth. */
export function lens(s, t, f) {
  const k = s?.keys; if (!k || k.length < 2) return { x: .5, y: .5, r: 1 };
  const n = at(k, t), a = at(k, f), z = a('z') / n('z'), r = Math.min(1, n('r')) * .985; return { r: r * z, x: .5 + (n('x') - a('x')) * a('z') + (n('l') - .5) * z, y: .5 + (n('y') - a('y')) * a('z') + (n('m') - .5) * z };
}
