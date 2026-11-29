// Private Vercel Blob storage: one snapshot from the laptop, plus "drops" (work Muse sends) waiting to be picked up.
import { put, get, list, del } from '@vercel/blob';
import crypto from 'node:crypto';

const PRIVATE = { access: 'private', contentType: 'application/json' };

export async function readJSON(pathname) {
  const r = await get(pathname, { access: 'private', useCache: false }).catch(() => null);
  if (!r || r.statusCode !== 200) return null;
  return JSON.parse(await new Response(r.stream).text());
}

export async function writeJSON(pathname, data) {
  await put(pathname, JSON.stringify(data), { ...PRIVATE, addRandomSuffix: false, allowOverwrite: true, cacheControlMaxAge: 60 });
}

export async function addDrop(drop) {
  const { blobs } = await list({ prefix: 'drops/', limit: 300 });
  if (blobs.length >= 300) throw new Error('Too many unsent items. Turn on the laptop so Flow Studio can collect them.');
  const id = `drops/${Date.now()}-${crypto.randomBytes(4).toString('hex')}.json`;
  await put(id, JSON.stringify({ ...drop, at: new Date().toISOString() }), { ...PRIVATE, addRandomSuffix: false });
  return id;
}

export async function listDrops() {
  const { blobs } = await list({ prefix: 'drops/', limit: 300 });
  const out = [];
  for (const b of blobs.sort((x, y) => x.pathname.localeCompare(y.pathname))) {
    const d = await readJSON(b.pathname);
    if (d) out.push({ id: b.pathname, ...d });
  }
  return out;
}

export async function removeDrops(ids) {
  const ok = ids.filter((x) => typeof x === 'string' && /^drops\/[\w.-]+\.json$/.test(x));
  if (ok.length) await del(ok);
  return ok.length;
}

// Constant-time key check, so the keys can't be guessed by timing.
export function keyOK(given, expected) {
  if (!given || !expected) return false;
  const a = Buffer.from(String(given)), b = Buffer.from(String(expected));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
