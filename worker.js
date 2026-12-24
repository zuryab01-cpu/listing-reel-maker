// Runs the AI models on the visitor's own device: room recognition (TinyCLIP), depth (Depth Anything V2 Small, Apache 2.0),
// filling in what objects hide (MI-GAN, MIT) and making small photos crisp (Real-ESRGAN general x4v3, BSD-3).
import { build } from './scene.js?v=14';
const ORT = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';
const BYTES = { vision: 8957217, depth: 27258801, deptha: 27404416, fill: 14067796, crisp: 2395909, crisph: 2392699 }, PART = 3200000, ON_CARD = new Set(['deptha', 'fill', 'crisp', 'crisph']);
let ort, gpu = null, half = false, rooms;
const sessions = {};

/** Use the graphics card when the browser allows it; it is many times faster. */
async function card() {
  if (gpu !== null) return gpu; gpu = false; if (navigator.userAgentData?.mobile ?? /iPhone|iPad|Android/i.test(navigator.userAgent)) return false; // phones: the light version never runs out of memory
  try { const a = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' }); gpu = !!a; half = !!a?.features.has('shader-f16'); } catch { }
  return gpu;
}
async function start() {
  if (ort) return; const quick = await card();
  ort = await import(ORT + (quick ? 'ort.webgpu.min.mjs' : 'ort.wasm.min.mjs')); ort.env.wasm.wasmPaths = ORT; ort.env.wasm.numThreads = 1; ort.env.logLevel = 'error';
}
const files = {}, bytes = name => files[name] ??= (async () => {
  let done = 0; const all = new Uint8Array(BYTES[name]);
  await Promise.all([...Array(Math.ceil(BYTES[name] / PART)).keys()].map(async i => {
    const r = await fetch(`models/${name}.${i}.bin`); if (!r.ok) throw new Error('model download failed');
    const b = new Uint8Array(await r.arrayBuffer()); all.set(b, i * PART); done += b.length; postMessage({ progress: name, value: done / BYTES[name] });
  }));
  return all;
})().catch(e => { delete files[name]; throw e; });
let turn = Promise.resolve(); // models must be opened one at a time
async function load(name) {
  await start(); const all = await bytes(name);
  const s = turn.then(() => ort.InferenceSession.create(all, { executionProviders: [ON_CARD.has(name) ? 'webgpu' : 'wasm'] })); turn = s.catch(() => { });
  try { return await s; } finally { delete files[name]; }
}
const session = n => (sessions[n] ??= load(n).catch(e => { delete sessions[n]; throw e; }));

function tensor(px, w, h, mean, std) {
  const n = w * h, f = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) f[c * n + i] = (px[i * 4 + c] / 255 - mean[c]) / std[c];
  return new ort.Tensor('float32', f, [1, 3, h, w]);
}

async function classify({ px, w, h }) {
  const s = await session('vision');
  rooms ??= await (await fetch('models/rooms.json')).json();
  const out = await s.run({ pixel_values: tensor(px, w, h, [.48145466, .4578275, .40821073], [.26862954, .26130258, .27577711]) });
  const e = Array.from(out.image_embeds.data), len = Math.hypot(...e);
  const emb = e.map(x => x / len), score = {};
  for (const k in rooms) {
    const d = rooms[k].map(t => t.reduce((a, x, i) => a + x * emb[i], 0)).sort((a, b) => b - a);
    score[k] = 100 * (d.length > 1 ? (d[0] + d[1]) / 2 : d[0]);
  }
  const others = Math.max(...Object.keys(score).filter(k => k !== 'kitchen' && k !== 'bath').map(k => score[k]));
  if (score.bath > others) score.kitchen -= 3.6; // white bathroom vanities read as kitchens without this
  return { emb, score };
}

/** Shrink a picture so its long side is about `long`, in steps the depth model accepts. */
function shrink(bmp, long) {
  const k = long / Math.max(bmp.width, bmp.height), w = Math.max(14, Math.round(bmp.width * k / 14) * 14), h = Math.max(14, Math.round(bmp.height * k / 14) * 14);
  return { ...draw(bmp, w, h), w, h };
}
function draw(bmp, w, h) {
  const x = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true }); x.imageSmoothingQuality = 'high'; x.drawImage(bmp, 0, 0, w, h);
  return { px: x.getImageData(0, 0, w, h).data };
}
async function depth(bmp) {
  await start();
  for (;;) {
    const name = gpu ? 'deptha' : 'depth', { px, w, h } = shrink(bmp, gpu ? 770 : 630);
    try { const out = await (await session(name)).run({ pixel_values: tensor(px, w, h, [.485, .456, .406], [.229, .224, .225]) }), d = Object.values(out)[0]; return { d: Float32Array.from(d.data), w: d.dims[2], h: d.dims[1] }; }
    catch (e) { if (!gpu) throw e; console.warn('graphics card not usable', e); gpu = false; }
  }
}

/** Paint what the near objects were hiding, tile by tile, then drop it into the scene. The objects themselves are blanked out first, so only what is behind them guides the painter. */
async function paint(s, px) {
  const S = 512, k = Math.min(1, Math.max(S / Math.min(s.W, s.H), .75)), w = Math.max(S, Math.round(s.W * k)), h = Math.max(S, Math.round(s.H * k)), net = await session('fill');
  const small = draw(await createImageBitmap(new ImageData(new Uint8ClampedArray(px), s.W, s.H)), w, h).px, hole = new Uint8Array(w * h), out = new Uint8Array(w * h), sum = new Float32Array(w * h * 3), wt = new Float32Array(w * h);
  for (let y = 0; y < s.H; y++) for (let x = 0; x < s.W; x++) { const i = y * s.W + x; if (!s.need[i] && !s.veil[i]) continue; const j = Math.min(h - 1, Math.floor(y * h / s.H)) * w + Math.min(w - 1, Math.floor(x * w / s.W)); hole[j] = 1; if (s.need[i]) out[j] = 1; }
  const spots = n => { const c = Math.max(1, Math.ceil((n - 192) / (S - 192))); return [...Array(c).keys()].map(i => c > 1 ? Math.round(i * (n - S) / (c - 1)) : 0); };
  for (const y0 of spots(h)) for (const x0 of spots(w)) {
    const f = new Float32Array(4 * S * S); let any = 0;
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) { const i = (y0 + y) * w + x0 + x, o = y * S + x, m = hole[i]; any += out[i]; f[o] = m ? -.5 : .5; if (!m) for (let c = 0; c < 3; c++) f[(c + 1) * S * S + o] = small[i * 4 + c] / 127.5 - 1; }
    if (!any) continue;
    const y = (await net.run({ x: new ort.Tensor('float32', f, [1, 4, S, S]) })).y.data;
    for (let v = 0; v < S; v++) for (let u = 0; u < S; u++) { const i = (y0 + v) * w + x0 + u; if (!hole[i]) continue; const g = Math.min(u + 1, S - u) * Math.min(v + 1, S - v), o = v * S + u; wt[i] += g; for (let c = 0; c < 3; c++) sum[i * 3 + c] += g * y[c * S * S + o]; }
  }
  const at = (u, v, c) => { const i = v * w + u; return hole[i] && wt[i] ? sum[i * 3 + c] / wt[i] * 127.5 + 127.5 : small[i * 4 + c]; };
  for (let y = 0; y < s.H; y++) for (let x = 0; x < s.W; x++) {
    const i = y * s.W + x; if (s.need[i] !== 1) continue;
    const u = Math.min(w - 1.001, Math.max(0, (x + .5) * w / s.W - .5)), v = Math.min(h - 1.001, Math.max(0, (y + .5) * h / s.H - .5)), a = Math.floor(u), b = Math.floor(v), fx = u - a, fy = v - b;
    for (let c = 0; c < 3; c++) s.fill[i * 4 + c] = (at(a, b, c) * (1 - fx) + at(a + 1, b, c) * fx) * (1 - fy) + (at(a, b + 1, c) * (1 - fx) + at(a + 1, b + 1, c) * fx) * fy;
  }
}
const pack = (rgba, W, H) => { const c = new OffscreenCanvas(W, H); c.getContext('2d').putImageData(new ImageData(rgba, W, H), 0, 0); return c.convertToBlob({ type: 'image/png' }); };

/** Everything the camera needs to move through one photo. */
async function scene({ blob }) {
  await start(); if (gpu && !sessions.fill) bytes('fill').catch(() => { }); // both downloads at once
  let bmp = await createImageBitmap(blob); const k = Math.min(1, 1536 / Math.max(bmp.width, bmp.height)), W = Math.round(bmp.width * k), H = Math.round(bmp.height * k);
  const { px } = draw(bmp, W, H), d = await depth(bmp); bmp.close();
  const s = build(px, W, H, d.d, d.w, d.h, { wide: gpu });
  if (gpu) try { await paint(s, px); } catch (e) { console.warn('kept the simple fill', e); }
  const { need, veil, fill, low, ...rest } = s, [a, b] = await Promise.all([pack(fill, W, H), pack(low, W, H)]);
  return { ...rest, fill: a, low: b };
}

/** Redraw part of a photo (from..to across its width) at twice the size with real detail. Needs a graphics card. */
async function crisp({ blob, from, to }) {
  await start(); if (!gpu) return { none: true };
  const bmp = await createImageBitmap(blob); if (bmp.height * Math.min(1, bmp.width * (to - from) / 700) > 1700) { bmp.close(); return { none: true }; } // big enough already
  const k = Math.max(2, Math.round(bmp.height / 256 - .15)) * 256 / bmp.height; // whole tiles only: no time spent on slivers
  const W = Math.round(bmp.width * k), H = Math.round(bmp.height * k), mid = (from + to) / 2 * W, reach = Math.min(W, Math.max(1, Math.round((to - from) * W / 256)) * 256) / 2, x0 = Math.round(Math.min(W - reach * 2, Math.max(0, mid - reach))), x1 = Math.round(x0 + reach * 2), w = x1 - x0, { px } = draw(bmp, W, H); bmp.close();
  const net = await session(half ? 'crisph' : 'crisp'), T = 272, P = 8, S = T - 2 * P, out = new OffscreenCanvas(w * 2, H * 2), c2 = out.getContext('2d'), f = new Float32Array(3 * T * T);
  for (let y = 0; y < H; y += S) for (let x = 0; x < w; x += S) {
    for (let v = 0, o = 0; v < T; v++) { const r = Math.min(H - 1, Math.max(0, y + v - P)) * W; for (let u = 0; u < T; u++, o++) { const i = (r + Math.min(W - 1, Math.max(0, x0 + x + u - P))) * 4; f[o] = px[i] / 255; f[o + T * T] = px[i + 1] / 255; f[o + 2 * T * T] = px[i + 2] / 255; } }
    const d = (await net.run({ x: new ort.Tensor('float32', f, [1, 3, T, T]) })).y.data, im = new ImageData(S * 2, S * 2), q = im.data, n = T * T;
    for (let v = 0; v < S; v++) for (let u = 0; u < S; u++) { const o = (v + P) * T + u + P; for (let j = 0; j < 4; j++) { const t = ((v * 2 + (j >> 1)) * S * 2 + u * 2 + (j & 1)) * 4; for (let c = 0; c < 3; c++) q[t + c] = (d[(c * 4 + j) * n + o] + f[c * n + o]) * 255; q[t + 3] = 255; } }
    c2.putImageData(im, x * 2, y * 2);
  }
  return { blob: await out.convertToBlob({ type: 'image/jpeg', quality: .95 }), from: x0 / W, to: x1 / W };
}

let queue = Promise.resolve();
onmessage = ({ data }) => {
  queue = queue.then(async () => {
    try { const ok = await ({ scene, classify, crisp })[data.type](data); postMessage({ id: data.id, ok }, ok.z ? [...ok.z.map(a => a.buffer), ...ok.index.map(a => a.buffer), ok.alpha.buffer] : []); }
    catch (e) { postMessage({ id: data.id, error: String(e.message || e) }); }
  });
};
