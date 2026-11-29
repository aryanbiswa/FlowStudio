// Muse sends work here (the forms on its page post to this). Needs MUSE_KEY. Muse can only add, never read keys or delete.
import { addDrop, keyOK } from '../lib/store.js';

const clip = (v, n) => (v == null ? undefined : String(v).slice(0, n));
const TYPES = ['insights', 'video', 'idea', 'note'];

function clean(b) {
  const type = TYPES.includes(b.type) ? b.type : null;
  if (!type) return null;
  if (type === 'video') {
    return { type, projectId: clip(b.projectId, 40), title: clip(b.title, 120), description: clip(b.description, 4800), tags: clip(b.tags, 600), best_time: clip(b.best_time, 20), why: clip(b.why, 300), cover_url: clip(b.cover_url, 2000) };
  }
  if (type === 'idea') return { type, question: clip(b.question, 200), angle: clip(b.angle, 300) };
  if (type === 'note') return { type, text: clip(b.text, 6000) };
  // insights: one set of fields per reel (r0_ref, r0_views, …) and/or pasted STATS lines
  const reels = [];
  for (let i = 0; i < 50; i++) {
    if (!b[`r${i}_ref`]) continue;
    const r = { ref: clip(b[`r${i}_ref`], 300) };
    for (const k of ['views', 'reach', 'likes', 'comments', 'shares', 'saves', 'avg_watch']) if (b[`r${i}_${k}`]) r[k] = clip(b[`r${i}_${k}`], 20);
    if (Object.keys(r).length > 1) reels.push(r);
  }
  return { type, reels, stats_text: clip(b.stats_text, 8000), followers: clip(b.followers, 20), best_time: clip(b.best_time, 20), why: clip(b.why, 300) };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).send('Use the forms on the page.');
  const b = typeof req.body === 'string' ? Object.fromEntries(new URLSearchParams(req.body)) : req.body || {};
  if (!keyOK(b.key, process.env.MUSE_KEY)) return res.status(401).send('Wrong link.');
  const drop = clean(b);
  if (!drop) return res.status(400).send('Unknown form.');
  const empty = Object.entries(drop).filter(([k, v]) => k !== 'type' && v != null && v !== '' && !(Array.isArray(v) && !v.length)).length === 0;
  if (empty) return res.status(400).send('The form was empty.');
  try {
    await addDrop(drop);
  } catch (e) {
    return res.status(503).send(e.message);
  }
  const back = `/m/${encodeURIComponent(b.key)}`;
  if ((req.headers.accept || '').includes('application/json')) return res.json({ ok: true });
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>Received</title><body style="font:16px system-ui;max-width:560px;margin:60px auto;padding:0 16px">
<h1>Received ✓</h1><p>Saved for Flow Studio. It's applied automatically the next time the laptop is on (within about 10 minutes).</p>
<p><a href="${back}">← Back to the page</a></p></body>`);
}
