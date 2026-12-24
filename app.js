import { Engine, TRANSITION, seen } from './engine.js?v=14';
import * as AI from './ai.js?v=14';
import * as Save from './save.js?v=14';
import { steady } from './steady.js?v=14';
const $ = id => document.getElementById(id);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

const ROOMS = { front: 'Front', entry: 'Entry', living: 'Living room', dining: 'Dining', kitchen: 'Kitchen', office: 'Office', bedroom: 'Bedroom', bath: 'Bathroom', laundry: 'Laundry', closet: 'Closet', garage: 'Garage', back: 'Backyard', pool: 'Pool', aerial: 'From above', detail: 'Detail', plan: 'Floor plan' };
const ORDER = Object.keys(ROOMS);
const WORTH = { front: 1.2, entry: .8, living: 1.1, dining: .8, kitchen: 1.15, office: .6, bedroom: .9, bath: .85, laundry: .3, closet: .25, garage: .35, back: .8, pool: 1.1, aerial: .7, detail: .3, plan: 0 };
const OUTSIDE = new Set(['front', 'back', 'pool', 'aerial', 'garage']);
const MUSIC = { 'open-house': { bpm: 120, loop: 48, from: 4 }, 'golden-hour': { bpm: 92, loop: 41.73913832, from: 0 }, 'estate': { bpm: 76, loop: 37.89473923, from: 0 } };

let project = null, photos = [], sel = null, manual = false, tl = { shots: [], total: 0 }, engine, song = null, playing = false, pos = 0, exporting = false, batch = 0;

/* ---------- AI worker ---------- */
let worker, seq = 0; const waits = new Map(), dl = {};
function ask(type, d) {
  if (!worker) {
    worker = new Worker('worker.js?v=14', { type: 'module' });
    worker.onmessage = ({ data }) => {
      if (data.progress) { dl[data.progress] = data.value; status(); return; }
      const w = waits.get(data.id); waits.delete(data.id); data.error ? w[1](new Error(data.error)) : w[0](data.ok);
    };
    worker.onerror = () => { for (const w of waits.values()) w[1](new Error('AI could not start')); waits.clear(); };
  }
  return new Promise((ok, no) => { const id = ++seq; waits.set(id, [ok, no]); worker.postMessage({ id, type, ...d }, d.px ? [d.px.buffer] : []); });
}
function pixels(img, w, h) {
  const c = new OffscreenCanvas(w, h), x = c.getContext('2d', { willReadFrequently: true });
  x.imageSmoothingQuality = 'high'; x.drawImage(img, 0, 0, w, h); return x.getImageData(0, 0, w, h).data;
}

/* ---------- photos in ---------- */
let sorting = 0, sorted = 0, deepNeed = 0, deepDone = 0, aiFail = false;
const loaded3D = () => dl.deptha != null ? (dl.deptha * 27 + (dl.fill ?? 0) * 14) / 41 : dl.depth ?? 0;
function status() {
  let t = '', v = 1;
  if (sorted < sorting) { t = (dl.vision ?? 0) < 1 ? 'Loading room recognition (9 MB, first time only)' : `Recognizing rooms: ${sorted} of ${sorting}`; v = (dl.vision ?? 0) < 1 ? dl.vision ?? 0 : sorted / sorting; }
  else if (deepDone < deepNeed) { const got = loaded3D(); t = got < 1 ? 'Loading the 3D camera, first time only' : `Building rooms in 3D: ${deepDone} of ${deepNeed}`; v = got < 1 ? got : deepDone / deepNeed; }
  else if (polish && photos.some(dull)) { const [a, b] = sharp(); t = `Sharpening photos: ${a} of ${b}`; v = a / b; }
  else if (aiFail) t = 'Room recognition couldn’t load, so sort the photos yourself. The video will use simpler movement.';
  $('status').hidden = !t; $('stext').textContent = t; $('sbar').style.width = v * 100 + '%';
}
function grade(px) {
  const n = px.length / 4, l = new Float32Array(n), w = [0, 0, 0]; let sum = 0, all = 0;
  for (let i = 0; i < n; i++) all += l[i] = (.2126 * px[i * 4] + .7152 * px[i * 4 + 1] + .0722 * px[i * 4 + 2]) / 255;
  const mean = all / n, o = l.slice().sort(), at = q => o[Math.floor(n * q)], lo = clamp(at(.005) * .85, 0, .07), hi = clamp(at(.995), .8, 1), bright = Math.max(.5, at(.65));
  for (let i = 0; i < n; i++) { // white balance by the parts that should be white (ceiling, trim, cabinets), so beige walls don't turn everything blue
    const c = [px[i * 4], px[i * 4 + 1], px[i * 4 + 2]], top = Math.max(...c), s = 1 - Math.min(...c) / top; if (l[i] < bright || top > 250 || s > .3) continue;
    const k = Math.exp(-((s / .07) ** 2)) + .002; sum += k; for (let j = 0; j < 3; j++) w[j] += k * c[j];
  }
  const avg = (w[0] + w[1] + w[2]) / 3, wb = sum > n * .0005 ? w.map(x => clamp(1 + (avg / x - 1) * .7, .94, 1.06)) : [1, 1, 1];
  return { lo, hi, gamma: clamp(Math.log(.54) / Math.log(clamp((mean - lo) / (hi - lo), .05, .95)), .82, 1.06), wb, gain: [1, 1, 1] };
}
async function addPhotos(blobs, saved) {
  const mine = batch, fresh = []; let bad = 0;
  for (const [i, b] of blobs.entries()) {
    try {
      const img = await createImageBitmap(b); if (Math.min(img.width, img.height) < 200) { img.close(); bad++; continue; }
      const w = 360, h = Math.round(360 * img.height / img.width), c = new OffscreenCanvas(w, h);
      const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(img, 0, 0, w, h);
      const p = { id: crypto.randomUUID(), blob: b, w: img.width, h: img.height, idx: photos.length + fresh.length, on: true, room: 'living', move: 'auto', nudge: 0, star: 0, ...saved?.[i], clip: null, thumb: URL.createObjectURL(await c.convertToBlob({ type: 'image/jpeg', quality: .82 })), grade: grade(pixels(img, 160, 110)) };
      p.small = pixels(img, 224, 224);
      img.close(); for (const k of ['clip', 'spare']) { const c = saved?.[i][k]; p[k] = c ? await openClip(c.blob, c.crop, c.ai, c.true).catch(() => null) : null; if (p[k]) p[k].off = c.off; }
      if (OUTSIDE.has(p.room) === false && p.score) p.grade.gain = p.grade.wb;
      fresh.push(p);
    } catch { bad++; }
    if (mine !== batch) return;
  }
  if (!fresh.length) throw new Error(bad ? 'Those files couldn’t be opened. Please use JPG, PNG or WebP photos.' : 'No photos found.');
  photos.push(...fresh);
  $('start').hidden = true; $('edit').hidden = false; $('restart').hidden = false;
  try { engine ??= new Engine($('cv')); } catch (e) { fail(e.message); $('make').disabled = true; return; }
  const todo = fresh.filter(p => !p.score);
  if (!saved) { if (photos.length > fresh.length) manual = true; else autoPick(); }
  sorting += todo.length; status(); layout();
  if (!todo.length) return;
  await Promise.all(todo.map(async p => {
    try { const r = await ask('classify', { px: p.small, w: 224, h: 224 }); p.small = null; p.emb = r.emb; p.score = r.score; } catch { aiFail = true; }
    if (mine === batch) { sorted++; status(); }
  }));
  if (mine !== batch) return;
  label(todo); if (!manual) autoPick(); layout();
}
/** Turn raw scores into rooms; neighbours in the listing order usually show the same room. */
function label(list) {
  const prob = p => { const k = Object.keys(p.score), m = Math.max(...Object.values(p.score)), e = k.map(x => Math.exp(p.score[x] - m)), s = e.reduce((a, b) => a + b); return Object.fromEntries(k.map((x, i) => [x, Math.log(e[i] / s + 1e-4)])); };
  const L = list.filter(p => p.score), P = L.map(prob);
  L.forEach((p, i) => {
    let best = -1e9;
    for (const k in P[i]) { const v = P[i][k] + .12 * ((P[i - 1]?.[k] ?? -4) + (P[i + 1]?.[k] ?? -4)); if (v > best) { best = v; p.room = k; } }
    p.grade.gain = OUTSIDE.has(p.room) ? [1, 1, 1] : p.grade.wb;
  });
}
const beatLen = () => { const m = $('music').value; return m === 'own' ? song?.beat : MUSIC[m] ? 60 / MUSIC[m].bpm : 0; };
function shotLen() { const w = +$('per').value + .001, b = beatLen(); if (!b) return +$('per').value; const step = b < .55 ? b : b * 2; return Math.max(1, Math.round(w / step)) * step; }
const hasEnd = () => ['t-agent', 't-broker', 't-phone'].some(i => $(i).value.trim());
const END = 3.5;

function autoPick() {
  const want = Math.max(4, Math.round((+$('len').value - (hasEnd() ? END : 0)) / shotLen()));
  const sim = (a, b) => a.emb && b.emb ? a.emb.reduce((s, x, i) => s + x * b.emb[i], 0) : 0;
  const left = photos.filter(p => p.room !== 'plan'), got = [], n = {};
  const first = left.filter(p => p.room === 'front').sort((a, b) => a.idx - b.idx)[0];
  if (first) { got.push(first); left.splice(left.indexOf(first), 1); n.front = 1; }
  while (got.length < want && left.length) {
    let best = -1, bi = 0;
    left.forEach((p, i) => {
      const twin = Math.max(0, ...got.map(g => sim(p, g)));
      const v = WORTH[p.room] * .62 ** (n[p.room] || 0) * (1 - .8 * clamp((twin - .8) / .18, 0, 1)) * (1 - .15 * p.idx / photos.length);
      if (v > best) { best = v; bi = i; }
    });
    const p = left.splice(bi, 1)[0]; got.push(p); n[p.room] = (n[p.room] || 0) + 1;
  }
  for (const p of photos) { const i = got.indexOf(p); p.on = i >= 0; p.star = i < 0 ? 0 : 100 - i; }
  tidy(first); manual = false;
}
function tidy(first) {
  if (!photos.some(p => p.score)) return;
  first ??= photos.find(p => p.on && p.room === 'front');
  const air = photos.filter(p => p.room === 'aerial').sort((a, b) => a.idx - b.idx)[0];
  const rank = p => p === first ? -2 : p === air && first ? -1 : ORDER.indexOf(p.room);
  photos.sort((a, b) => rank(a) - rank(b) || a.idx - b.idx);
}

/* ---------- timeline ---------- */
const inUse = () => { const on = photos.filter(p => p.on); return $('only').checked && on.some(p => p.clip) ? on.filter(p => p.clip) : on; };
function build() {
  const on = inUse(), d = shotLen(), shots = []; let t = 0, side = 1, inside = 0;
  on.forEach((p, i) => {
    let mv = p.move;
    if (mv === 'auto') {
      if (p.w < p.h * 1.1) mv = 'push';
      else if (p.room === 'front') mv = i ? 'push' : 'rise';
      else if (p.room === 'aerial') mv = 'pull';
      else if (p.room === 'entry' || p.room === 'bath' || p.room === 'closet') mv = 'push';
      else { inside++; mv = inside % 2 ? 'push' : (side = -side) > 0 ? 'left' : 'right'; }
    }
    const prev = shots[i - 1], mode = $('trans').value === 'fade' ? 2 : prev && prev.photo.room === p.room ? 1 : 0;
    shots.push({ photo: p, move: mv, seed: i, start: t, dur: d, span: d + (i ? TRANSITION : 0), mode, dir: mv === 'left' ? -1 : 1 }); t += d;
  });
  if (on.length && hasEnd()) { const p = on.find(p => p.room === 'front') || on[0]; shots.push({ photo: p, end: true, move: 'push', start: t, dur: END, span: END + TRANSITION, mode: 2, dir: 1 }); t += END; }
  tl = { shots, total: t };
}
const fmt = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
function layout() {
  build(); audioKey = null; if (playing) stop();
  const n = inUse().length;
  $('count').textContent = `${n} of ${photos.length} photos · ${fmt(tl.total)}`;
  let k = 0; const g = $('grid'), use = new Set(inUse());
  g.replaceChildren(...photos.map(p => {
    const b = document.createElement('button'); b.className = 'ph' + (use.has(p) ? '' : ' off') + (p.busy ? ' busy' : '') + (p === sel ? ' sel' : ''); b.draggable = true;
    b.setAttribute('aria-label', `${ROOMS[p.room]}, ${p.on ? 'in the video' : 'not used'}`);
    const im = new Image(); im.src = p.thumb; im.alt = ''; im.draggable = false; b.append(im);
    if (use.has(p)) { const i = document.createElement('i'); i.textContent = ++k; b.append(i); }
    if (p.clip || p.busy) { const e = document.createElement('em'); e.textContent = p.busy ? 'Making…' : p.clip.ai ? 'AI' : 'Clip'; b.append(e); }
    const s = document.createElement('span'); s.textContent = ROOMS[p.room]; b.append(s);
    b.onclick = () => { sel = sel === p ? null : p; if (sel?.on) pos = (tl.shots.find(s => s.photo === p)?.start ?? 0) + 1; layout(); if (sel) $('one').scrollIntoView({ block: 'nearest', behavior: 'smooth' }); };
    b.ondragstart = e => { drag = p; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', ''); };
    b.ondragover = e => { if (drag) { e.preventDefault(); b.classList.add('into'); } };
    b.ondragleave = () => b.classList.remove('into');
    b.ondrop = e => { if (!drag) return; e.preventDefault(); e.stopPropagation(); if (drag !== p) { photos.splice(photos.indexOf(drag), 1); photos.splice(photos.indexOf(p), 0, drag); manual = true; } drag = null; layout(); };
    b.ondragend = () => { drag = null; };
    return b;
  }));
  $('one').hidden = !sel;
  if (sel) {
    const c = sel.clip;
    $('room').value = sel.room; $('move').value = sel.move; $('move').disabled = $('nudge').disabled = !!c; $('nudge').value = sel.nudge * 100; $('tog').textContent = sel.on ? 'Remove' : 'Use it';
    $('cliptext').textContent = !c ? 'This shot is your photo, filmed with a 3D camera. You can also swap in a clip you made somewhere else, like Google Flow, or try a free AI clip.' : c.ai ? 'This shot is AI video. Compare it with the photo: AI can change small details.' : 'This shot uses the clip you added.';
    $('ai1').textContent = c?.ai || sel.spare ? 'Make it again' : 'Make AI clip'; $('ai1').hidden = !!c && !c.ai; $('ai1').disabled = exporting;
    if (sel.spare && !c) $('cliptext').textContent = sel.spare.off ? 'The AI wandered away from this photo, so the video uses the photo. You can make it again, or use the AI clip anyway.' : 'This shot is back to the photo. Its AI clip is still here if you change your mind.';
    $('useclip').hidden = !sel.spare || !!c; $('useclip').textContent = sel.spare?.off ? 'Use the AI clip anyway' : 'Use the AI clip'; $('usephoto').hidden = !c; $('cliplab').hidden = $('prompt').hidden = $('savep').hidden = !!c;
  }
  showAI(); saveSoon();
  pos = clamp(pos, 0, Math.max(0, tl.total - .05)); draw(); deepen(); $('make').disabled = !n || exporting;
}
let drag = null;

/* ---------- 3D ---------- */
let deep = false; const flatNow = p => p.on && (!p.clip || p.busy) && !p.scene && !p.flat;
async function deepen() {
  deepNeed = photos.filter(p => p.on && !p.clip).length; deepDone = photos.filter(p => p.on && !p.clip && (p.scene || p.flat)).length; status();
  if (deep || sorted < sorting) return; deep = true;
  const mine = batch;
  for (let p; mine === batch && (p = photos.filter(flatNow).sort((a, b) => !!b.busy - !!a.busy || b.star - a.star)[0]);) {
    try {
      const d = await ask('scene', { blob: p.blob }); p.focus = d.focus; p.scene = d;
      if (tl.shots.some(s => s.photo === p && pos >= s.start - TRANSITION && pos < s.start + s.dur) && !playing) draw();
    } catch (e) { console.warn('no 3D for this photo', e); p.flat = true; }
    deepNeed = photos.filter(p => p.on && !p.clip).length; deepDone = photos.filter(p => p.on && !p.clip && (p.scene || p.flat)).length; status();
  }
  deep = false; if (mine !== batch) deepen(); else crispen();
}

/* ---------- sharpening ---------- */
let polish = false, tooSlow = false; const asp = () => { const [w, h] = size(); return w / h; };
/** Small listing photos get real detail added, but only the part the camera sees. Runs after the 3D is ready. */
const dull = p => { if (!p.on || (p.clip && !p.busy) || p.crisp === false || tooSlow || $('look').value === 'off' || !(p.scene || p.flat)) return false; const [a, b] = seen(p, asp()); return !p.crisp || a < p.crisp.want[0] - .02 || b > p.crisp.want[1] + .02; };
const sharp = () => { const l = photos.filter(p => p.on && !p.clip); return [l.filter(p => !dull(p)).length, l.length]; };
async function crispen() {
  if (polish || deep) return; polish = true; const mine = batch;
  for (let p; mine === batch && !photos.some(flatNow) && (p = photos.filter(dull).sort((a, b) => b.star - a.star)[0]);) {
    status(); const [from, to] = seen(p, asp()), t = performance.now();
    try { const c = await ask('crisp', { blob: p.blob, from, to }); p.crisp = c.none ? false : { ...c, want: [from, to] }; } catch (e) { console.warn('not sharpened', e); p.crisp = false; }
    if (p.crisp && performance.now() - t > 15000) tooSlow = true;
    if (tl.shots.some(s => s.photo === p && pos >= s.start - TRANSITION && pos < s.start + s.dur) && !playing) draw();
  }
  polish = false; status(); if (mine !== batch) deepen();
}

/* ---------- text overlay ---------- */
const txt = i => $(i).value.trim(), NOTE = 'Some shots are AI-generated from the listing photos';
const aiNote = () => $('t-ai').checked && tl.shots.some(s => s.photo.clip?.ai && !s.end);
const overlay = {
  c: document.createElement('canvas'),
  state(t) {
    const S = tl.shots, end = S.at(-1)?.end ? S.at(-1) : null, first = S[0]; if (!first) return null;
    if (end && t > end.start - .1) return { k: 'end', a: clamp((t - end.start + .1) / .5, 0, 1) };
    const until = first.dur >= 2.4 ? first.dur - .3 : Math.min(first.dur * 2 - .3, tl.total);
    if (t < until && ['t-addr', 't-city', 't-price', 't-facts'].some(txt)) return { k: 'intro', a: Math.min(clamp((t - .15) / .5, 0, 1), clamp((until - t) / .35, 0, 1)) };
    if (!end && aiNote() && t > tl.total - 2.6) return { k: 'note', a: clamp((t - tl.total + 2.6) / .4, 0, 1) };
    if ($('t-rooms').checked) { const s = S.find(s => t < s.start + s.dur); if (s && !s.end) return { k: 'room:' + ROOMS[s.photo.room], a: Math.min(clamp((t - s.start) / .3, 0, 1), clamp((s.start + s.dur - TRANSITION - t) / .25, 0, 1)) }; }
    return null;
  },
  key(t) { const s = this.state(t); return s && s.a > 0 ? `${s.k}|${s.a.toFixed(3)}|${engine.w}` : ''; },
  draw(t, w, h) {
    const { k, a } = this.state(t), c = this.c, e = 1 - (1 - a) ** 3; if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    const x = c.getContext('2d'), u = Math.min(w, h * .8) / 1080; x.clearRect(0, 0, w, h); x.globalAlpha = e; x.fillStyle = '#fff'; x.textBaseline = 'alphabetic';
    x.shadowColor = 'rgba(0,0,0,.6)'; x.shadowBlur = 28 * u; x.shadowOffsetY = 3 * u;
    const line = (s, size, weight, y, align = 'left', max = w * .84) => {
      if (!s) return 0; x.textAlign = align; let z = size * u; x.font = `${weight} ${z}px Manrope, sans-serif`;
      const m = x.measureText(s).width; if (m > max) { z *= max / m; x.font = `${weight} ${z}px Manrope, sans-serif`; }
      const X = align === 'center' ? w / 2 : w * .08; x.fillText(s, X, y); x.fillText(s, X, y); return z;
    };
    const slide = (1 - e) * 34 * u;
    if (k === 'intro') {
      let y = h * (h > w ? .70 : .84) + slide; const facts = [txt('t-price'), txt('t-facts')].filter(Boolean).join('   ');
      if (facts) { line(facts, 56, 700, y); y -= 84 * u; }
      if (txt('t-city')) { line(txt('t-city'), 54, 600, y); y -= 76 * u; }
      line(txt('t-addr'), 100, 800, y);
    } else if (k === 'end') {
      const y = h * .48 + slide; line(txt('t-agent') || txt('t-broker'), 88, 800, y, 'center');
      if (txt('t-agent')) line(txt('t-broker'), 56, 600, y + 86 * u, 'center');
      line(txt('t-phone'), 66, 700, y + 196 * u, 'center'); if (aiNote()) line(NOTE, 34, 600, h * .9, 'center');
    } else if (k === 'note') line(NOTE, 34, 600, h * (h > w ? .80 : .92), 'center');
    else line(k.slice(5), 58, 700, h * (h > w ? .74 : .88) + slide);
    return c;
  }
};

/* ---------- preview ---------- */
const opts = () => ({ look: $('look').value, motion: +$('motion').value });
const size = () => $('shape').value.split('x').map(Number);
let busy = false, again = false;
async function draw() {
  if (!engine || exporting) return; if (busy) { again = true; return; } busy = true;
  try { do { again = false; if (exporting) break; const [w, h] = size(); engine.resize(w / 2, h / 2); await engine.frame(pos, tl, opts(), overlay); } while (again); } finally { busy = false; }
  $('time').textContent = `${fmt(pos)} / ${fmt(tl.total)}`; if (document.activeElement !== $('seek') || playing) $('seek').value = tl.total ? pos / tl.total * 1000 : 0;
}
let actx, node, audioKey = null, mixed = null;
const ac = () => actx ??= new AudioContext({ sampleRate: 48000 });
const tracks = {};
async function mixdown() {
  const m = $('music').value, key = m + '|' + tl.total + '|' + (song?.name || ''); if (key === audioKey) return mixed;
  if (m === 'none' || (m === 'own' && !song) || !tl.total) { audioKey = key; return mixed = null; }
  let buf, loop, from = 0;
  if (m === 'own') { buf = song.buf; loop = buf.duration; from = song.first; }
  else { buf = await (tracks[m] ??= fetch(`music/${m}.mp3`).then(r => r.arrayBuffer()).then(b => ac().decodeAudioData(b))); ({ loop, from } = MUSIC[m]); }
  const o = new OfflineAudioContext(2, Math.ceil(tl.total * 48000), 48000), g = o.createGain(); g.connect(o.destination);
  const v = m === 'own' ? .85 : .62; g.gain.setValueAtTime(0, 0); g.gain.linearRampToValueAtTime(v, .08); g.gain.setValueAtTime(v, Math.max(.1, tl.total - 1.8)); g.gain.linearRampToValueAtTime(0, tl.total);
  for (let t = -from; t < tl.total; t += loop) { const s = o.createBufferSource(); s.buffer = buf; s.connect(g); if (t < 0) s.start(0, -t, loop + t); else s.start(t, 0, loop); }
  mixed = await o.startRendering(); audioKey = key; return mixed;
}
async function play() {
  if (!tl.total) return; if (pos > tl.total - .2) pos = 0; playing = true; $('pi').setAttribute('d', 'M4 2h4v14H4zM11 2h4v14h-4z'); $('pp').setAttribute('aria-label', 'Pause');
  const c = ac(); await c.resume(); const b = await mixdown().catch(() => null); if (!playing) return;
  if (b) { node = c.createBufferSource(); node.buffer = b; node.connect(c.destination); node.start(0, pos); }
  const t0 = c.currentTime - pos;
  (async function tick() { if (!playing) return; pos = c.currentTime - t0; if (pos >= tl.total) { pos = tl.total - .01; stop(); return; } await draw(); requestAnimationFrame(tick); })();
}
function stop() { playing = false; try { node?.stop(); } catch { } node = null; $('pi').setAttribute('d', 'M4 2v14l12-7z'); $('pp').setAttribute('aria-label', 'Play preview'); }

/** Find the beat of an uploaded song so shot changes land on it. */
function beatOf(buf) {
  const x = buf.getChannelData(0), sr = buf.sampleRate, hop = 512, n = Math.min(Math.floor(x.length / hop), Math.floor(75 * sr / hop)), e = new Float32Array(n); let pr = 0, lp = 0;
  for (let i = 0; i < n; i++) { let s = 0; for (let j = 0; j < hop; j++) { lp += .03 * (x[i * hop + j] - lp); s += lp * lp; } s = Math.log(1e-6 + s); e[i] = Math.max(0, s - pr); pr = s; }
  const m = e.reduce((a, b) => a + b, 0) / n; let best = 0, lag = 0;
  for (let L = Math.floor(60 / 165 * sr / hop); L <= 60 / 72 * sr / hop; L++) for (const f of [0, .25, .5, .75]) { const l = L + f; let s = 0, c = 0; for (let i = 0; i + 4 * l < n; i++) { s += (e[i] - m) * ((e[Math.round(i + l)] - m) + (e[Math.round(i + 2 * l)] - m) + (e[Math.round(i + 4 * l)] - m)); c++; } s /= c || 1; if (s > best) { best = s; lag = l; } }
  if (!lag) return { beat: 0, first: 0 };
  let bo = 0, bs = -1; for (let o = 0; o < lag; o++) { let s = 0; for (let k = o; k < n; k += lag) s += e[Math.round(k)] || 0; if (s > bs) { bs = s; bo = o; } }
  return { beat: lag * hop / sr, first: bo * hop / sr };
}

/* ---------- video clips ---------- */
const live = [];
/** Open an MP4 as a shot. `crop` picks one room out of a clip that holds several. */
async function openClip(blob, crop, ai, known) {
  const M = await import('mediabunny'), inp = new M.Input({ source: new M.BlobSource(blob), formats: M.ALL_FORMATS }), tr = await inp.getPrimaryVideoTrack();
  if (!tr || !await tr.canDecode()) throw new Error('This browser can’t open that clip.');
  const t0 = await tr.getFirstTimestamp(), d = await tr.computeDuration() - t0, sink = new M.CanvasSink(tr, { poolSize: 4, ...(crop && { crop }) });
  let it = null, cur, nxt, at = 0, lock = Promise.resolve();
  const W = crop?.width ?? tr.displayWidth, H = crop?.height ?? tr.displayHeight, me = { blob, crop, ai, d, ar: W / H, close: () => { const x = it; it = null; return x?.return(); } };
  const read = async t => {
    t = clamp(t, 0, d - .005);
    if (!it || t < at - .002 || t > at + 1) { await me.close(); it = sink.canvases(t0 + t); cur = (await it.next()).value; nxt = (await it.next()).value; }
    const i = live.indexOf(me); if (i >= 0) live.splice(i, 1); live.push(me); while (live.length > 3) live.shift().close();
    at = t; while (nxt && nxt.timestamp - t0 <= t + .002) { cur = nxt; nxt = (await it.next()).value; }
    return cur && { canvas: cur.canvas, t: Math.max(0, cur.timestamp - t0) };
  };
  me.frame = t => lock = lock.then(() => read(t), () => read(t));
  if (ai) { const k = 128 / Math.max(W, H), w = Math.round(W * k), h = Math.round(H * k); me.true = known || await steady(new M.CanvasSink(tr, { width: w, height: h, fit: 'fill', poolSize: 2, ...(crop && { crop }) }), t0, d, w, h); me.until = me.true.until; }
  return me;
}
const BAR = 16, CELL = { '1080x1920': [576, 1024], '1080x1350': [704, 896], '1920x1080': [1024, 576] };
/** A shared clip is only usable if the black lines between the rooms never moved. */
async function barsHeld(blob, n, across) {
  const M = await import('mediabunny'), inp = new M.Input({ source: new M.BlobSource(blob), formats: M.ALL_FORMATS }), tr = await inp.getPrimaryVideoTrack(), t0 = await tr.getFirstTimestamp(), d = await tr.computeDuration() - t0;
  const k = 4, w = Math.round(tr.displayWidth / k), h = Math.round(tr.displayHeight / k), sink = new M.CanvasSink(tr, { width: w, height: h, fit: 'fill', poolSize: 2 });
  for (const q of [0, .25, .5, .75, .97]) {
    const c = (await sink.getCanvas(t0 + d * q))?.canvas; if (!c) return false; const x = c.getContext('2d');
    for (let i = 1; i < n; i++) {
      const at = Math.round((across ? w : h) * i / n) - 1, px = (across ? x.getImageData(at, 0, 2, h) : x.getImageData(0, at, w, 2)).data;
      let s = 0; for (let j = 0; j < px.length; j += 4) s += px[j] + px[j + 1] + px[j + 2]; if (s / (px.length / 4 * 3) > 46) return false;
    }
  }
  return true;
}

let stopAI = null, share = true;
const aiOn = () => document.querySelector('[name=ai]:checked').value === '1';
/** "3D camera" sets AI clips aside without losing them; "AI clips" brings them back. */
function useMode() { for (const p of photos) if (!aiOn() && p.clip?.ai) { p.clip.close(); p.spare = p.clip; p.clip = null; } else if (aiOn() && !p.clip && p.spare && !p.spare.off) { p.clip = p.spare; p.spare = null; } }
const clock = t => { const d = new Date(t), h = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); return d.toDateString() === new Date().toDateString() ? h : h + ' tomorrow'; };
/** Turn photos into AI clips, best rooms first, until they're done or today's free time is gone. Returns a sentence about what happened. */
async function makeClips(list, prog, seed = 7) {
  const [cw, ch] = CELL[$('shape').value], across = cw < ch, seconds = clamp(Math.ceil((shotLen() + TRANSITION - .1) * 2) / 2, 2.5, 5), span = shotLen() + TRANSITION, goal = list.length, mine = batch; let done = 0, missed = 0, size = (await AI.settings())[AI.user() ? 'perRun' : 'perRunGuest'];
  list = [...list].sort((a, b) => b.star - a.star);
  stopAI = new AbortController(); const { signal } = stopAI;
  try {
    while (list.length && !abort && !signal.aborted) {
      if (!share) size = 1; const set = list.slice(0, size), n = set.length, names = set.map(p => ROOMS[p.room]).join(', ');
      const say = (t, k = .1) => prog(`${done ? `${done} AI clip${done > 1 ? 's' : ''} ready. ` : ''}${t}`, (done + missed + k * n) / goal);
      set.forEach(p => { p.busy = true; }); layout(); say(`Getting ready: ${names}`);
      while (!signal.aborted && set.some(p => !p.scene && !p.flat)) { deepen(); await wait(150); }
      if (signal.aborted) break;
      const W = across ? cw * n : cw, H = across ? ch : ch * n, c = new OffscreenCanvas(W, H), x = c.getContext('2d');
      for (const [i, p] of set.entries()) { const b = await engine.still(p, cw, ch, $('look').value); x.drawImage(b, across ? i * cw : 0, across ? 0 : i * ch); b.close(); }
      for (let i = 1; i < n; i++) across ? x.fillRect(i * cw - BAR / 2, 0, BAR, H) : x.fillRect(0, i * ch - BAR / 2, W, BAR);
      const rooms = set.map(p => p.room), job = { image: await c.convertToBlob({ type: 'image/jpeg', quality: .95 }), prompt: n > 1 ? AI.promptForSet(rooms, across) : AI.promptFor(rooms[0]), w: W, h: H, minW: cw, minH: ch, seconds, seed };
      try {
        const v = await AI.makeClip(job, s => say(s.ahead ? `Waiting in line, ${s.ahead} ahead: ${names}` : `Filming ${names}. This takes about a minute.`, .5), signal);
        if (mine !== batch) return '';
        if (n > 1 && !await barsHeld(v, n, across)) { share = false; continue; }
        const cut = i => { const a = i ? BAR / 2 + 4 : 0, b = i < n - 1 ? BAR / 2 + 4 : 0; return across ? { left: i * cw + a, top: 0, width: cw - a - b, height: ch } : { left: 0, top: i * ch + a, width: cw, height: ch - a - b }; };
        for (const [i, p] of set.entries()) {
          const c = await openClip(v, n > 1 ? cut(i) : null, true); if (c.until < span * .5) { c.off = true; p.spare = c; missed++; continue; } // wandered off the photo: keep the photo unless told otherwise
          p.clip = c; p.spare = null; p.on = true; done++;
        }
        list = list.slice(n); await save();
      } catch (e) {
        if (signal.aborted) break;
        if (e instanceof AI.OutOfTime) { let m = n; while (m > 1 && AI.cost(across ? cw * m : cw, across ? ch : ch * m, seconds) > e.left) m--; if (!e.runs && m < n && AI.cost(across ? cw * m : cw, across ? ch : ch * m, seconds) <= e.left) { size = m; continue; } return ''; }
        console.error(e); return e.message;
      } finally { set.forEach(p => { p.busy = false; }); layout(); }
    }
    return '';
  } finally { stopAI = null; photos.forEach(p => { p.busy = false; }); }
}
function showAI() {
  const on = aiOn(), u = AI.user(), till = AI.waitUntil(), left = inUse().filter(p => !p.clip).length, any = photos.some(p => p.on && p.clip);
  $('ainote').textContent = !on ? 'Rebuilds each room in 3D from its photo and walks a camera through it. Sharp, true to the photo, and no daily limit.' : till > Date.now() ? (u || AI.today().runs ? `Today’s free AI clips are used. More from ${clock(till)}.` : `Someone on your internet connection already used today’s free AI clips. Sign in to get your own, or try again from ${clock(till)}.`) + ' Your listing is saved in this browser.' : u ? `Signed in as ${u.name}. Your best rooms become real video first, up to about 9 a day.` : 'Your best rooms become real video first. Free for about 3 rooms a day, or up to about 9 with a free Hugging Face account (email only, no card).';
  $('signin').hidden = !on; $('signin').textContent = u ? 'Sign out' : 'Get more free clips'; $('onlylab').hidden = !any; if (!any) $('only').checked = false;
  $('make').textContent = on && left && !(till > Date.now()) && !$('only').checked ? 'Make AI video' : 'Make video';
}

/* ---------- saving in this browser ---------- */
let saveT; const saveSoon = () => { clearTimeout(saveT); if (photos.length) saveT = setTimeout(save, 1500); }, KEPT = ['len', 'per', 'shape', 'look', 'motion', 'trans', 't-addr', 't-city', 't-price', 't-facts', 't-agent', 't-broker', 't-phone'];
async function save() {
  clearTimeout(saveT); if (!photos.length || sorted < sorting) return; project ??= crypto.randomUUID();
  const id = project, pack = c => c && { blob: c.blob, crop: c.crop, ai: !!c.ai, off: !!c.off, true: c.true }, name = txt('t-addr') || 'Listing from ' + new Date().toLocaleDateString([], { month: 'short', day: 'numeric' });
  try { await Save.put({ id, name, updated: Date.now(), manual, fields: { ...Object.fromEntries(KEPT.map(k => [k, $(k).value])), mode: aiOn() ? '1' : '0' }, photos: photos.map(({ id, blob, idx, on, room, move, nudge, star, emb, score, clip, spare }) => ({ id, blob, idx, on, room, move, nudge, star, emb, score, clip: pack(clip), spare: pack(spare) })) }); } catch (e) { console.warn('not saved', e); }
}
async function openSaved(id) {
  const s = await Save.get(id); if (!s) return; for (const k of KEPT) if (s.fields[k] != null) $(k).value = s.fields[k];
  document.querySelector(`[name=ai][value="${s.fields.mode ?? 0}"]`).checked = true;
  project = s.id; manual = true; await addPhotos(s.photos.map(p => p.blob), s.photos); manual = s.manual; if (!s.fields.mode) { useMode(); layout(); } // listings saved before the 3D camera
}
async function showSaved() {
  const l = await Save.all(); $('saved').hidden = !l.length;
  $('savedlist').replaceChildren(...l.map(p => {
    const row = document.createElement('div'), b = document.createElement('button'), x = document.createElement('button'), im = new Image(), t = document.createElement('span'), n = document.createElement('b'), m = document.createElement('small');
    row.className = 'proj'; b.className = 'open'; x.className = 'btn sm'; if (p.thumb) { im.src = URL.createObjectURL(p.thumb); im.onload = () => URL.revokeObjectURL(im.src); } im.alt = '';
    n.textContent = p.name; m.textContent = `${p.photos} photos` + (p.clips ? `, ${p.clips} AI clip${p.clips > 1 ? 's' : ''}` : ''); t.append(n, m); b.append(im, t); x.textContent = 'Delete';
    b.onclick = () => openSaved(p.id); x.onclick = async () => { if (x.dataset.sure) { await Save.remove(p.id); showSaved(); } else { x.dataset.sure = 1; x.textContent = 'Sure?'; setTimeout(() => { delete x.dataset.sure; x.textContent = 'Delete'; }, 3000); } };
    row.append(b, x); return row;
  }));
}

/* ---------- export ---------- */
let abort = false, lastUrl;
function fail(m) { $('mmsg').textContent = m; $('mmsg').hidden = !m; }
const wait = ms => new Promise(r => setTimeout(r, ms));
async function make() {
  stop(); fail(''); abort = false; exporting = true; $('make').disabled = true; $('work').hidden = false; $('make').hidden = $('aibox').hidden = true; $('play').hidden = true;
  const prog = (t, v) => { $('wtext').textContent = t; $('wbar').style.width = v * 100 + '%'; };
  let out, trouble = '';
  try {
    while (!abort && sorted < sorting) { prog(`Recognizing rooms: ${sorted} of ${sorting}`, sorted / (sorting || 1)); await wait(200); }
    const want = inUse().filter(p => !p.clip);
    if (aiOn() && want.length && !$('only').checked && !(AI.waitUntil() > Date.now())) { $('skip').hidden = false; trouble = await makeClips(want, prog); $('skip').hidden = true; }
    if (abort) throw 0;
    while (!abort && inUse().some(p => !p.clip && !p.scene && !p.flat)) { deepen(); { const got = loaded3D(); prog(got < 1 ? 'Loading the 3D camera, first time only' : `Building rooms in 3D: ${deepDone} of ${deepNeed}`, got < 1 ? got : deepDone / (deepNeed || 1)); } await wait(250); }
    while (!abort && inUse().some(dull)) { deepen(); const [a, b] = sharp(); prog(`Sharpening photos: ${a} of ${b}`, a / (b || 1)); await wait(250); }
    while (busy) await wait(10); build(); audioKey = null;
    const M = await import('mediabunny'), [w, h] = size(), fps = tl.shots.some(s => s.photo.clip && !s.end) ? 24 : 30, N = Math.round(tl.total * fps);
    if (!window.VideoEncoder || !await M.canEncodeVideo('avc', { width: w, height: h, bitrate: 10e6 })) throw new Error('This browser can’t save MP4 video. Please open this page in Chrome, Edge or Safari.');
    prog('Mixing the music', 0); const audio = await mixdown();
    await document.fonts.load('800 40px Manrope').catch(() => { });
    engine.resize(w, h);
    out = new M.Output({ format: new M.Mp4OutputFormat({ fastStart: 'in-memory' }), target: new M.BufferTarget() });
    const vs = new M.CanvasSource($('cv'), { codec: 'avc', bitrate: 10e6, keyFrameInterval: 2 }); out.addVideoTrack(vs, { frameRate: fps });
    let as; if (audio) { if (!await M.canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: 48000, bitrate: 192e3 })) (await import('./vendor/mediabunny-aac-encoder.min.mjs')).registerAacEncoder(); as = new M.AudioBufferSource({ codec: 'aac', bitrate: 192e3 }); out.addAudioTrack(as); }
    await out.start(); if (as) { await as.add(audio); as.close(); }
    const t0 = performance.now(), o = opts();
    for (let i = 0; i < N; i++) {
      if (abort) throw 0;
      await engine.frame(i / fps, tl, o, overlay); await vs.add(i / fps, 1 / fps);
      if (i % 6 === 0) { const s = (performance.now() - t0) / (i + 1) * (N - i) / 1000; prog(`Making your video: ${Math.round(i / N * 100)}%` + (i > 45 ? `, about ${s > 90 ? Math.round(s / 60) + ' min' : Math.ceil(s) + ' s'} left` : ''), i / N); await wait(0); }
    }
    vs.close(); await out.finalize();
    const file = new Blob([out.target.buffer], { type: 'video/mp4' }); if (lastUrl) URL.revokeObjectURL(lastUrl); lastUrl = URL.createObjectURL(file);
    $('done').src = lastUrl; $('done').hidden = false; $('cv').hidden = true; $('dl').href = lastUrl;
    $('dl').download = (txt('t-addr') || 'listing').replace(/[^\p{L}\d]+/gu, '-').replace(/^-|-$/g, '') + '-reel.mp4'; $('dl').hidden = $('back').hidden = false; window.lastVideo = file;
    const ai = tl.shots.filter(s => s.photo.clip?.ai && !s.end).length, all = tl.shots.filter(s => !s.end).length, till = AI.waitUntil();
    $('result').hidden = !aiOn(); $('result').textContent = trouble ? trouble + (ai ? '' : ' This video uses the 3D camera instead.') : `${ai} of ${all} shots are AI video.` + (ai ? ' Check them before you post: AI can change small details. To swap one, go back and tap its photo.' : '') + (ai < all && till > Date.now() ? ` You can add more from ${clock(till)}; this listing is saved in your browser.` : '');
    $('short').hidden = !(ai >= 3 && ai < all); $('short').textContent = `${Math.round(ai * shotLen() + (hasEnd() ? END : 0))}-second version, AI shots only`;
  } catch (e) { if (e !== 0) { console.error(e); fail(e.message || 'Something went wrong while making the video. Please try again.'); } try { await out?.cancel(); } catch { } backToEdit(); }
  finally { exporting = false; $('work').hidden = $('skip').hidden = true; $('make').disabled = false; engine.textKey = null; if (!$('cv').hidden) { $('aibox').hidden = false; layout(); } }
}
function backToEdit() { $('done').pause(); $('done').hidden = true; $('cv').hidden = $('play').hidden = $('make').hidden = false; $('dl').hidden = $('back').hidden = $('result').hidden = $('short').hidden = true; $('aibox').hidden = false; exporting = false; layout(); }

/* ---------- address lookup (the visitor's own free Apify token) ---------- */
const store = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { } } };
function photoUrls(it) {
  const big = p => (p.mixedSources?.jpeg || []).filter(x => x.url).sort((a, b) => (b.width || 0) - (a.width || 0))[0]?.url;
  for (const k of ['listingPhotos', 'responsivePhotos', 'originalPhotos', 'photos']) { const u = (it[k] || []).map(p => typeof p === 'string' ? p : k === 'listingPhotos' ? p.url || big(p) : big(p) || p.url).filter(u => /^https:\/\//.test(u || '')); if (u.length) return [...new Set(u)]; }
  return [];
}
async function lookup(q, token) {
  const link = /^https?:\/\//i.test(q); if (link && !/^https?:\/\/([\w-]+\.)*zillow\.com\//i.test(q)) throw new Error('That link isn’t from Zillow. Paste a Zillow link or type the address.');
  const r = await fetch('https://api.apify.com/v2/acts/maxcopell~zillow-detail-scraper/run-sync-get-dataset-items?maxItems=1&timeout=180', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ ...(link ? { startUrls: [{ url: q.split('?')[0] }] } : { addresses: [q] }), propertyStatus: 'FOR_SALE' }) }).catch(() => { throw new Error('Couldn’t reach Apify. Check your connection and try again.'); });
  if (r.status === 401) { const e = new Error('Apify didn’t accept that token. Copy it again and paste it here.'); e.key = 1; throw e; }
  if (r.status === 402) throw new Error('This Apify account has used its free credit for the month. Add the photos yourself instead.');
  if (!r.ok) throw new Error('The lookup didn’t work this time. Try the Zillow link, or add the photos yourself.');
  const it = (await r.json())[0], urls = it ? photoUrls(it) : [];
  if (!it || it.isValid === false || !urls.length) throw new Error('No photos found for that address. Try the Zillow link, or add the photos yourself.');
  return { it, urls };
}
$('find').onsubmit = async e => {
  e.preventDefault(); const q = $('q').value.trim(), msg = (t, bad) => { $('findmsg').hidden = !t; $('findmsg').textContent = t; $('findmsg').className = 'small' + (bad ? ' err' : ''); };
  if (!q) return msg('Type an address or paste a Zillow link.', 1);
  const key = $('key').value.trim() || store.get('apify'); if (!key) { $('keybox').hidden = false; $('key').focus(); return msg(''); }
  $('findb').disabled = true; msg('Finding the listing. This takes up to a minute.');
  try {
    const { it, urls } = await lookup(q, key); store.set('apify', $('keep').checked ? key : null);
    const use = urls.slice(0, 60), blobs = []; let done = 0, next = 0;
    await Promise.all(Array(6).fill().map(async () => { while (next < use.length) { const i = next++; try { const r = await fetch(use[i], { referrerPolicy: 'no-referrer' }); if (r.ok) blobs[i] = await r.blob(); } catch { } msg(`Getting photos: ${++done} of ${use.length}`); } }));
    const a = it.listingAddress || it.address || {}, set = (i, v) => { $(i).value = v || ''; };
    set('t-addr', a.street || a.streetAddress); set('t-city', [a.city, a.state].filter(Boolean).join(', ')); set('t-price', it.listingPrice?.formatted || (it.price ? '$' + Number(it.price).toLocaleString('en-US') : ''));
    set('t-facts', [it.bedrooms && it.bedrooms + ' bed', it.bathrooms && it.bathrooms + ' bath', it.livingArea && Number(it.livingArea).toLocaleString('en-US') + ' sq ft'].filter(Boolean).join(' · '));
    set('t-agent', it.agent?.name); set('t-broker', it.broker?.name); set('t-phone', it.agent?.phoneNumber);
    msg('Opening the photos'); const got = blobs.filter(Boolean); if (!got.length) throw new Error('The photos couldn’t be downloaded. Save them from the listing and add them here.');
    await start(got); msg('');
  } catch (x) { if (x.key) { store.set('apify', null); $('keybox').hidden = false; } msg(x.message, 1); }
  finally { $('findb').disabled = false; }
};

/* ---------- wiring ---------- */
async function start(files) { try { await addPhotos(files); } catch (e) { if ($('edit').hidden) { $('findmsg').hidden = false; $('findmsg').className = 'small err'; $('findmsg').textContent = e.message; } else fail(e.message); } }
const imgs = l => [...l].filter(f => f.type.startsWith('image/'));
for (const i of ['files', 'more']) $(i).onchange = e => { const f = imgs(e.target.files); e.target.value = ''; if (f.length) start(f); };
addEventListener('dragover', e => { if (!drag) { e.preventDefault(); document.body.classList.add('over'); } });
addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('over'); });
addEventListener('drop', e => { if (drag) return; e.preventDefault(); document.body.classList.remove('over'); const f = imgs(e.dataTransfer.files); if (f.length && !exporting) start(f); });
$('room').replaceChildren(...ORDER.map(k => new Option(ROOMS[k], k)));
$('room').onchange = e => { sel.room = e.target.value; sel.grade.gain = OUTSIDE.has(sel.room) ? [1, 1, 1] : sel.grade.wb; if (!manual) tidy(); layout(); };
$('move').onchange = e => { sel.move = e.target.value; layout(); };
$('tog').onclick = () => { sel.on = !sel.on; manual = true; layout(); };
for (const [i, d] of [['prev', -1], ['next', 1]]) $(i).onclick = () => { const a = photos.indexOf(sel), b = a + d; if (b < 0 || b >= photos.length) return; [photos[a], photos[b]] = [photos[b], photos[a]]; manual = true; layout(); };
$('auto').onclick = () => { autoPick(); layout(); };
$('all').onclick = () => { for (const p of photos) p.on = p.room !== 'plan'; tidy(); manual = true; layout(); };
$('len').onchange = $('per').onchange = () => { if (!manual) autoPick(); layout(); };
for (const i of ['shape', 'look', 'motion', 'trans', 't-rooms']) $(i).onchange = layout;
$('music').onchange = () => { if ($('music').value === 'own' && !song) { $('song').click(); return; } if (!manual) autoPick(); layout(); };
$('song').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; fail(''); try { const buf = await ac().decodeAudioData(await f.arrayBuffer()); song = { buf, name: f.name, ...beatOf(buf) }; [...$('music').options].find(o => o.value === 'own').text = 'My song: ' + f.name.slice(0, 28); } catch { fail('That song couldn’t be opened. Try an MP3 file.'); $('music').value = 'none'; } if (!manual) autoPick(); layout(); };
$('song').addEventListener('cancel', () => { if (!song) { $('music').value = 'none'; layout(); } });
$('prompt').onclick = async () => {
  const t = AI.promptFor(sel.room); try { await navigator.clipboard.writeText(t); $('prompt').textContent = 'Copied'; } catch { $('cliptext').textContent = t; } setTimeout(() => { $('prompt').textContent = 'Copy AI prompt'; }, 1800);
};
$('savep').onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(sel.blob); a.download = ROOMS[sel.room].toLowerCase().replace(/ /g, '-') + '.jpg'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); };
$('clip').onchange = async e => {
  const f = e.target.files[0], p = sel; e.target.value = ''; if (!f) return; fail('');
  try { p.clip = await openClip(f); p.on = true; layout(); } catch { fail('That clip couldn’t be opened. Use an MP4 video.'); }
};
$('usephoto').onclick = () => { sel.clip.close(); if (sel.clip.ai) sel.spare = sel.clip; sel.clip = null; layout(); };
$('useclip').onclick = () => { sel.clip = sel.spare; sel.clip.until = Math.max(sel.clip.until, Math.min(sel.clip.d, 2.6)); sel.spare = null; sel.on = true; layout(); };
$('ai1').onclick = async () => {
  const p = sel, old = p.clip; if (exporting) return; stop(); fail(''); abort = false; exporting = true; $('work').hidden = false; $('make').hidden = $('aibox').hidden = true;
  const why = await makeClips([p], (t, v) => { $('wtext').textContent = t; $('wbar').style.width = v * 100 + '%'; }, old ? Math.floor(Math.random() * 1e6) : 7).catch(e => e.message);
  exporting = false; $('work').hidden = true; $('make').hidden = $('aibox').hidden = false; if (p.clip === old && !abort) fail(why || (p.spare ? '' : $('ainote').textContent)); pos = (tl.shots.find(s => s.photo === p)?.start ?? 0) + .5; layout();
};
$('nudge').oninput = e => { sel.nudge = e.target.value / 100; if (Math.abs(sel.nudge) < .06) sel.nudge = 0; draw(); saveSoon(); };
document.querySelectorAll('[name=ai]').forEach(r => { r.onchange = () => { store.set('ai', r.value); useMode(); photos.length ? layout() : showAI(); }; });
$('only').onchange = layout; $('t-ai').onchange = () => { engine && (engine.textKey = null); draw(); };
$('skip').onclick = () => stopAI?.abort();
$('short').onclick = () => { backToEdit(); $('only').checked = true; layout(); make(); };
$('signin').onclick = async () => { if (AI.user()) { AI.signOut(); showAI(); } else { save(); AI.signIn(); } };
addEventListener('storage', e => { if (e.key === 'hf') showAI(); });
$('sample').onclick = async () => {
  $('sample').disabled = true; $('sample').textContent = 'Opening the sample home';
  try { const b = await Promise.all([...Array(12).keys()].map(async i => { const r = await fetch(`sample/${String(i + 1).padStart(2, '0')}.jpg`); if (!r.ok) throw 0; return r.blob(); })); await start(b); } catch { $('findmsg').hidden = false; $('findmsg').textContent = 'The sample home couldn’t be loaded. Check your connection.'; }
  $('sample').disabled = false; $('sample').textContent = 'Try it with a sample home';
};
$('pp').onclick = () => playing ? stop() : play();
$('seek').oninput = e => { if (playing) stop(); pos = e.target.value / 1000 * tl.total; draw(); };
$('make').onclick = make; $('cancel').onclick = () => { abort = true; stopAI?.abort(); }; $('back').onclick = backToEdit;
document.querySelectorAll('[data-save]').forEach(i => { if (['t-agent', 't-broker', 't-phone'].includes(i.id)) i.value = store.get(i.id) || ''; i.oninput = () => { if (['t-agent', 't-broker', 't-phone'].includes(i.id)) store.set(i.id, i.value); engine && (engine.textKey = null); build(); audioKey = null; pos = clamp(pos, 0, Math.max(0, tl.total - .05)); draw(); $('count').textContent = `${photos.filter(p => p.on).length} of ${photos.length} photos · ${fmt(tl.total)}`; }; });
$('restart').onclick = async () => { if (exporting) return; stop(); await save(); batch++; project = null; photos.forEach(p => { URL.revokeObjectURL(p.thumb); p.clip?.close(); p.spare?.close(); }); photos = []; sel = null; manual = false; sorting = sorted = deepNeed = deepDone = 0; aiFail = false; pos = 0; for (const i of ['t-addr', 't-city', 't-price', 't-facts']) $(i).value = ''; $('only').checked = false; backToEdit(); fail(''); showSaved(); $('edit').hidden = $('restart').hidden = true; $('start').hidden = false; $('q').value = ''; };
if (store.get('ai') === '0') document.querySelector('[name=ai][value="0"]').checked = true;
AI.finishSignIn().then(async r => {
  if (r && window.name === 'hf-signin') { document.body.textContent = r === 'done' ? 'You’re signed in. Close this window and go back to your video.' : r; document.body.style.cssText = 'padding:32px;font-size:18px'; setTimeout(() => window.close(), 300); return; }
  await showSaved(); if (r === 'done') { const [p] = await Save.all(); if (p) openSaved(p.id); } else if (r) { $('findmsg').hidden = false; $('findmsg').textContent = r; }
});
if (store.get('apify')) $('q').placeholder = 'Paste a Zillow link or type an address';
document.fonts.ready.then(() => { if (engine) { engine.textKey = null; draw(); } });
