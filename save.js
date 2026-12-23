// Keeps listings in this browser, so AI clips made today can be added to tomorrow. Photos and clips are written once; edits only touch the small record.
let db; const names = new WeakMap(), kept = new Set();
const open = () => db ??= new Promise((ok, no) => { const r = indexedDB.open('listing-reels', 1); r.onupgradeneeded = () => { r.result.createObjectStore('projects', { keyPath: 'id' }); r.result.createObjectStore('files'); }; r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); }).catch(e => { db = null; throw e; });
const ask = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const work = async mode => { const t = (await open()).transaction(['projects', 'files'], mode); return { P: t.objectStore('projects'), F: t.objectStore('files'), done: new Promise((ok, no) => { t.oncomplete = ok; t.onerror = t.onabort = () => no(t.error); }) }; };
const refs = p => new Set((p?.photos || []).flatMap(x => [x.blob, x.clip?.blob, x.spare?.blob]).filter(Boolean));

export async function put(p) {
  const fresh = new Map(), ref = b => { let k = names.get(b); if (!k) names.set(b, k = crypto.randomUUID()); if (!kept.has(k)) fresh.set(k, b); return k; };
  const rec = { ...p, photos: p.photos.map(x => ({ ...x, blob: ref(x.blob), clip: x.clip && { ...x.clip, blob: ref(x.clip.blob) }, spare: x.spare && { ...x.spare, blob: ref(x.spare.blob) } })) };
  const { P, F, done } = await work('readwrite'), old = refs(await ask(P.get(p.id))), now = refs(rec);
  for (const [k, b] of fresh) F.put(b, k); for (const k of old) if (!now.has(k)) { F.delete(k); kept.delete(k); } P.put(rec);
  await done; for (const k of fresh.keys()) kept.add(k);
}
export async function get(id) {
  const { P, F } = await work('readonly'), p = await ask(P.get(id)); if (!p) return null;
  const files = new Map(await Promise.all([...refs(p)].map(async k => { const b = await ask(F.get(k)); if (b) { names.set(b, k); kept.add(k); } return [k, b]; })));
  for (const x of p.photos) { x.blob = files.get(x.blob); for (const k of ['clip', 'spare']) if (x[k]) x[k] = files.get(x[k].blob) ? { ...x[k], blob: files.get(x[k].blob) } : null; }
  p.photos = p.photos.filter(x => x.blob); return p;
}
export async function remove(id) { const { P, F, done } = await work('readwrite'), p = await ask(P.get(id)); for (const k of refs(p)) { F.delete(k); kept.delete(k); } P.delete(id); await done; }
/** Newest first, for the start page. */
export async function all() {
  try {
    const { P, F } = await work('readonly'), l = (await ask(P.getAll())).sort((a, b) => b.updated - a.updated).slice(0, 12);
    return await Promise.all(l.map(async p => ({ id: p.id, name: p.name, photos: p.photos.length, clips: p.photos.filter(x => x.clip).length, thumb: await ask(F.get((p.photos.find(x => x.on) || p.photos[0])?.blob)) })));
  } catch { return []; }
}
