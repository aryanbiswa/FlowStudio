// Laptop ↔ bridge. Flow Studio sends its latest snapshot and collects what Muse dropped off. Needs FLOW_KEY.
import { writeJSON, listDrops, removeDrops, keyOK } from '../lib/store.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!keyOK(req.headers['x-flow-key'], process.env.FLOW_KEY)) return res.status(401).json({ error: 'Wrong key' });
  try {
    if (req.method === 'POST') {
      const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
      if (body.snapshot) await writeJSON('snapshot.json', { ...body.snapshot, receivedAt: new Date().toISOString() });
      if (Array.isArray(body.ack)) await removeDrops(body.ack);
      return res.json({ ok: true, drops: await listDrops() });
    }
    if (req.method === 'GET') return res.json({ ok: true, drops: await listDrops() });
    res.status(405).json({ error: 'Use POST' });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}
