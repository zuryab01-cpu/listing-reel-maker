// Real AI video clips, made on free Hugging Face GPUs. Each visitor uses their own free daily allowance; nothing here can be billed.
const mem = { get: k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }, set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch { } } };

/* ---------- free Hugging Face sign-in (optional, for a bigger daily allowance) ---------- */
const HERE = location.origin + location.pathname.replace(/[^/]*$/, ''), HF = 'https://huggingface.co/oauth/';
const b64 = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const user = () => { const u = mem.get('hf'); return u && u.until > Date.now() + 6e4 ? u : null; };
export const signOut = () => mem.set('hf', null);
export async function signIn() {
  const w = open('', 'hf-signin', 'width=520,height=760'), verifier = b64(crypto.getRandomValues(new Uint8Array(48))), state = b64(crypto.getRandomValues(new Uint8Array(12)));
  mem.set('hf-try', { verifier, state });
  const challenge = b64(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const url = HF + 'authorize?' + new URLSearchParams({ client_id: HERE + 'oauth.json', redirect_uri: HERE, response_type: 'code', scope: 'openid profile', state, code_challenge: challenge, code_challenge_method: 'S256' });
  if (w) w.location = url; else location.href = url;
}
/** Runs when Hugging Face sends the person back here. Returns 'done', an error text, or null if this is a normal visit. */
export async function finishSignIn() {
  const q = new URLSearchParams(location.search), t = mem.get('hf-try'); if (!q.has('state') || !(q.has('code') || q.has('error'))) return null;
  history.replaceState(null, '', HERE); mem.set('hf-try', null);
  if (q.has('error') || !t || t.state !== q.get('state')) return 'Sign-in was cancelled.';
  try {
    const r = await fetch(HF + 'token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: q.get('code'), redirect_uri: HERE, client_id: HERE + 'oauth.json', code_verifier: t.verifier }) });
    const j = await r.json(); if (!j.access_token) throw 0;
    const me = await fetch(HF + 'userinfo', { headers: { Authorization: 'Bearer ' + j.access_token } }).then(r => r.json()).catch(() => ({}));
    mem.set('hf', { token: j.access_token, name: me.preferred_username || me.name || 'your account', until: Date.now() + (j.expires_in || 28800) * 1000 }); return 'done';
  } catch { return 'Hugging Face didn’t complete the sign-in. Please try again.'; }
}

/* ---------- today's allowance, as far as this browser knows ---------- */
const who = () => 'ai-day:' + (user()?.name || 'guest');
export const today = () => { const d = mem.get(who()); return d && Date.now() < d.from + 864e5 ? d : { from: 0, runs: 0, out: 0 }; };
const note = f => { const d = today(); d.from ||= Date.now(); f(d); mem.set(who(), d); };
/** When more free clips become available, or 0 if some are left. */
export const waitUntil = () => { const d = today(); return d.out ? d.until || d.from + 864e5 : 0; };

/* ---------- making a clip ---------- */
export class OutOfTime extends Error { }
class NextSpace extends Error { }
let list;
export const settings = () => list ??= fetch('ai.json?v=11').then(r => r.json());
/** GPU seconds Hugging Face sets aside for a clip of this size (the big card counts double). */
export const cost = (w, h, seconds) => 2 * Math.floor(4 + w * h * (Math.floor(Math.round(seconds * 24) / 8) * 8 + 1) / 4e6 + 8);

function explain(raw, started) {
  const s = String(raw || '').replace(/<[^>]*>/g, ' ');
  if (/quota|runs limit/i.test(s)) {
    const e = new OutOfTime(s), q = s.match(/(\d+)s requested vs\.? (-?\d+)s left/i); const a = s.match(/again in (\d+):(\d+):(\d+)/i); e.left = q ? +q[2] : 0; e.runs = /runs limit/i.test(s); e.until = a ? Date.now() + (+a[1] * 3600 + +a[2] * 60 + +a[3]) * 1000 : 0; return e;
  }
  const e = new NextSpace(s || 'No clip came back'); e.started = started; return e;
}
async function call(sp, job, onState, signal) {
  const u = user(), auth = u ? { Authorization: 'Bearer ' + u.token } : {}, root = sp.url + '/gradio_api';
  const get = async (url, o) => { const r = await fetch(url, { ...o, signal, headers: { ...auth, ...o?.headers } }).catch(e => { throw signal?.aborted ? e : new NextSpace('unreachable'); }); if (!r.ok) throw new NextSpace(sp.id + ' answered ' + r.status); return r; };
  const fn = (await (await get(sp.url + '/config')).json()).dependencies?.find(d => d.api_name === sp.call); if (!fn) throw new NextSpace('changed');
  const fd = new FormData(); fd.append('files', job.image, 'photo.jpg');
  const [path] = await (await get(root + '/upload', { method: 'POST', body: fd })).json();
  const val = { $prompt: job.prompt, $image: { path, orig_name: 'photo.jpg', mime_type: 'image/jpeg', meta: { _type: 'gradio.FileData' } }, $width: job.w, $height: job.h, $seconds: job.seconds, $seed: job.seed };
  const session_hash = Math.random().toString(36).slice(2, 13);
  await get(root + '/queue/join', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data: sp.inputs.map(k => k in val ? val[k] : k), fn_index: fn.id, session_hash, event_data: null, trigger_id: null }) });
  const rd = (await get(`${root}/queue/data?session_hash=${session_hash}`, { headers: { Accept: 'text/event-stream' } })).body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '', started = false;
  for (;;) {
    const { value, done } = await rd.read(); if (done) throw explain('The connection dropped', started);
    buf += value;
    for (let i; (i = buf.indexOf('\n\n')) >= 0;) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 2); if (!line.startsWith('data:')) continue;
      const m = JSON.parse(line.slice(5));
      if (m.msg === 'estimation') onState({ ahead: m.rank || 0 });
      else if (m.msg === 'process_starts') { started = true; onState({ started }); }
      else if (m.msg === 'process_completed') {
        rd.cancel().catch(() => { }); const f = m.output?.data?.[0], v = f?.video || f;
        if (!m.success || !v) throw explain(m.output?.error, started);
        return (await get(v.url || `${root}/file=${v.path}`)).blob();
      }
      else if (m.msg === 'unexpected_error' || m.msg === 'close_stream') throw explain(m.message, started);
    }
  }
}
/** job: { image, prompt, w, h, seconds, seed }. Returns the finished MP4. */
export async function makeClip(job, onState, signal) {
  const { spaces } = await settings(); let last, tries = 0;
  for (const sp of spaces) {
    try { const v = await call(sp, job, onState, signal); note(d => { d.runs++; }); return v; }
    catch (e) {
      if (signal?.aborted) throw e;
      if (e instanceof OutOfTime) { if (e.runs || e.left < cost(job.minW || job.w, job.minH || job.h, job.seconds)) note(d => { d.out = 1; d.until = e.until; }); throw e; }
      last = e; if (e.started) { note(d => { d.runs++; }); if (++tries > 1) break; } // a failed start still uses up a run, so don't keep trying
    }
  }
  throw new Error('The free AI computers aren’t answering right now. Try again in a while.', { cause: last });
}

/* ---------- what to ask for ---------- */
const SCENE = {
  front: ['the front of this exact house', 'toward the front door', 'Leaves and grass stir slightly in a light breeze.'], entry: ['this exact entryway', 'further inside'], living: ['this exact living room', 'into the room'],
  dining: ['this exact dining area', 'toward the table'], kitchen: ['this exact kitchen', 'into the kitchen'], office: ['this exact home office', 'into the room'], bedroom: ['this exact bedroom', 'into the room'], bath: ['this exact bathroom', 'into the bathroom'],
  laundry: ['this exact laundry room', 'into the room'], closet: ['this exact closet', 'inside'], garage: ['this exact garage', 'forward'], back: ['the outside of this exact house', 'toward the house', 'Leaves and grass stir slightly in a light breeze.'],
  pool: ['this exact backyard with its pool', 'toward the pool', 'The water ripples gently.'], aerial: ['this exact property seen from a drone', 'smoothly toward the house'], detail: ['this exact detail of the home', 'very slightly closer'], plan: ['this exact image', 'very slightly closer']
};
const KEEP = 'Everything already in the picture simply gets a little closer. Walls, windows, doors, cabinets, furniture and decor stay solid, still and exactly as they are; nothing is added and nothing disappears.';
const LOOK = 'Natural daylight. Photorealistic real estate walkthrough video, sharp, no people, no text.';
export const promptFor = room => { const [a, b, c = ''] = SCENE[room] || SCENE.living; return `Slow, perfectly steady gimbal shot of ${a}. The camera moves straight forward at a constant slow walking pace ${b} and stays centred: no panning, no tilting, no turning. ${KEEP} ${c} ${LOOK}`.replace(/ {2,}/g, ' '); };
/** One prompt for several rooms filmed side by side. The move is described once, for all of them, so they stay calm and alike. */
export function promptForSet(rooms, across) {
  const n = rooms.length, side = across ? ['On the left', 'in the middle', 'on the right'] : ['At the top', 'in the middle', 'at the bottom'], where = n === 3 ? side : [side[0], side[2]], scene = r => SCENE[r] || SCENE.living, life = [...new Set(rooms.map(r => scene(r)[2]).filter(Boolean))].join(' ');
  return `A real estate video shown as ${n === 3 ? 'a triptych: three' : 'a split screen: two'} ${across ? 'tall panels side by side' : 'wide panels stacked'}, separated by ${n === 3 ? 'two straight black bars that never move' : 'one straight black bar that never moves'}. The camera does exactly the same thing in every panel at the same time: one slow, gentle push-in, gliding straight ahead along the centre line of the panel, like a camera on a slider. Everything in each panel grows a little larger, and whatever is in the centre of a panel stays in its centre. ` +
    rooms.map((r, i) => `${where[i]} is ${scene(r)[0]}`).join(', ') + `. The rooms, furniture and buildings are completely still and solid and stay exactly as they are. ${life} Soft natural daylight, photorealistic, crisp detail, no people, no text.`.replace(/ {2,}/g, ' ');
}
