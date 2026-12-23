// Runs both AI models on the visitor's own device: room recognition (TinyCLIP) and depth (Depth Anything V2 Small).
const ORT = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';
const PARTS = { vision: 3, depth: 9 };
const BYTES = { vision: 8957217, depth: 27258801 };
let ort, rooms;
const sessions = {};

async function load(name) {
  if (!ort) {
    ort = await import(ORT + 'ort.wasm.min.mjs');
    ort.env.wasm.wasmPaths = ORT;
    ort.env.wasm.numThreads = 1;
  }
  let done = 0;
  const parts = await Promise.all([...Array(PARTS[name]).keys()].map(async i => {
    const r = await fetch(`models/${name}.${i}.bin`);
    if (!r.ok) throw new Error('model download failed');
    const b = new Uint8Array(await r.arrayBuffer());
    done += b.length;
    postMessage({ progress: name, value: done / BYTES[name] });
    return b;
  }));
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { all.set(p, o); o += p.length; }
  return ort.InferenceSession.create(all, { executionProviders: ['wasm'] });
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

async function depth({ px, w, h }) {
  const s = await session('depth');
  const out = await s.run({ pixel_values: tensor(px, w, h, [.485, .456, .406], [.229, .224, .225]) });
  const q = Float32Array.from(out.predicted_depth.data);
  const sorted = Float32Array.from(q).sort();
  const lo = sorted[Math.floor(q.length * .01)], hi = sorted[Math.floor(q.length * .995)] - lo || 1;
  for (let i = 0; i < q.length; i++) q[i] = Math.min(1, Math.max(0, (q[i] - lo) / hi));
  return { depth: soften(widen(q, w, h, 3), w, h), w, h };
}
/** Grow near objects a few pixels so edges stretch the background, never the object. */
function pass(q, w, h, r, f) {
  const row = new Float32Array(q.length), out = new Float32Array(q.length), v = new Float32Array(2 * r + 1);
  const go = (a, b, dx, dy) => { for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { for (let k = -r; k <= r; k++) v[k + r] = a[Math.min(h - 1, Math.max(0, y + k * dy)) * w + Math.min(w - 1, Math.max(0, x + k * dx))]; b[y * w + x] = f(v); } };
  go(q, row, 1, 0); go(row, out, 0, 1); return out;
}
const widen = (q, w, h, r) => pass(q, w, h, r, v => Math.max(...v));
const soften = (q, w, h) => pass(q, w, h, 2, v => (v[0] + 4 * v[1] + 6 * v[2] + 4 * v[3] + v[4]) / 16);

let queue = Promise.resolve();
onmessage = ({ data }) => {
  queue = queue.then(async () => {
    try { postMessage({ id: data.id, ok: await (data.type === 'depth' ? depth : classify)(data) }); }
    catch (e) { postMessage({ id: data.id, error: String(e.message || e) }); }
  });
};
