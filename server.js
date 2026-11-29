require('dotenv').config();
const fs = require('fs');
const path = require('path');
const express = require('express');
const multer = require('multer');
const db = require('./lib/db');
const video = require('./lib/video');
const youtube = require('./lib/youtube');
const instagram = require('./lib/instagram');
const cta = require('./lib/cta');
const captions = require('./lib/captions');
const browserPost = require('./lib/browser-post');
const ideas = require('./lib/ideas');
const ytInsights = require('./lib/yt-insights');
const timing = require('./lib/timing');

const PORT = process.env.PORT || 4000;
const UPLOADS = path.join(db.DATA_DIR, 'uploads');
const RENDERS = path.join(db.DATA_DIR, 'renders');
const BRAND_DIR = path.join(db.DATA_DIR, 'brand');
[UPLOADS, RENDERS, BRAND_DIR].forEach((d) => fs.mkdirSync(d, { recursive: true }));

const DEFAULT_WATERMARK = { method: 'delogo', x: 78.5, y: 87.5, w: 14.4, h: 9.5 }; // where the Flow watermark sits
const DEFAULT_CTA = { enabled: true, when: 'end', endCard: false, position: 'auto' };
const DEFAULT_CAPTIONS = { enabled: false, mode: 'auto', style: 'pop', size: 'm', position: 'lower', uppercase: true, items: [], script: '' };
const PLATFORMS = { youtube, instagram };
const renderDir = (pid) => path.join(RENDERS, pid);

function brand() {
  const b = db.get().settings.brand || {};
  return {
    name: b.name || '',
    handle: b.handle || '',
    color: b.color || '#2a78d6',
    avatar: b.avatar ? `/media/brand/${b.avatar}?v=${b.avatarV || 0}` : null,
    avatarFile: b.avatar ? path.join(BRAND_DIR, b.avatar) : null,
  };
}

// Anything that was mid-job when the server died can't resume.
for (const p of db.get().projects) {
  if (!p.cta) p.cta = { ...DEFAULT_CTA };
  if (!p.captions) p.captions = { ...DEFAULT_CAPTIONS };
  if (p.captionJob?.state === 'running') p.captionJob = { state: 'error', error: 'Caption job interrupted by a restart' };
  // v0.1 kept one render at renders/<id>.mp4. Move it to renders/<id>/base.mp4 so it stays viewable.
  if (p.output && !p.outputs) {
    const old = path.join(RENDERS, p.id + '.mp4');
    if (fs.existsSync(old)) {
      fs.mkdirSync(renderDir(p.id), { recursive: true });
      fs.renameSync(old, path.join(renderDir(p.id), 'base.mp4'));
      const { url, size, ...meta } = p.output;
      p.base = { ...meta, bounds: [], file: 'base.mp4' };
      const out = { ...p.base, url: `/media/renders/${p.id}/base.mp4?v=${Date.now()}`, size, placements: [], endCard: false };
      p.outputs = { youtube: out, instagram: out };
      p.baseStale = true; // re-merge on next render so the cut points are known
    }
    delete p.output;
  }
  if (p.status === 'rendering') Object.assign(p, { status: 'draft', error: 'Render interrupted by a restart' });
  if (p.status === 'publishing') Object.assign(p, { status: 'review', error: 'Publish interrupted by a restart' });
}
db.save();
setTimeout(async () => {
  let changed = false;
  for (const p of db.get().projects) {
    for (const c of p.slots || []) {
      if (c && !c.duration) {
        try { c.duration = +(await video.probe(path.join(UPLOADS, p.id, c.file))).duration.toFixed(3); changed = true; } catch {}
      }
    }
  }
  if (changed) db.save();
}, 500);

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public'), { setHeaders: (res) => res.set('Cache-Control', 'no-cache') }));
app.use('/media', express.static(db.DATA_DIR, { acceptRanges: true }));

// Still frames for the clip boxes and the Studio list. A <video> per box made the page heavy
// (every one holds a hardware decoder), so boxes show a cached JPG and only play on hover.
const THUMBS = path.join(db.DATA_DIR, 'thumbs');
fs.mkdirSync(THUMBS, { recursive: true });
const thumbJobs = new Map();
app.get('/api/thumb', async (req, res) => {
  const rel = String(req.query.f || '').replace(/^\/media\//, '').split(/[?#]/)[0];
  const file = path.resolve(db.DATA_DIR, rel);
  if (!/^(uploads|renders)[\\/]/.test(rel) || !file.startsWith(path.resolve(db.DATA_DIR)) || !fs.existsSync(file)) return res.status(404).end();
  const t = Math.max(0, +req.query.t || 0);
  const st = fs.statSync(file);
  const key = require('crypto').createHash('md5').update(`${file}|${st.mtimeMs}|${t.toFixed(2)}`).digest('hex');
  const out = path.join(THUMBS, key + '.jpg');
  try {
    if (!fs.existsSync(out)) {
      if (!thumbJobs.has(key)) thumbJobs.set(key, video.frame(file, t, out).finally(() => thumbJobs.delete(key)));
      await thumbJobs.get(key);
    }
    res.set('Cache-Control', 'public, max-age=31536000, immutable').sendFile(out);
  } catch (e) { res.status(500).end(); }
});

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const dir = path.join(UPLOADS, req.params.id);
    fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (req, file, cb) => cb(null, db.id() + (path.extname(file.originalname) || '.mp4')),
});
const upload = multer({
  storage,
  limits: { fileSize: 2 * 1024 ** 3 },
  fileFilter: (req, file, cb) => cb(null, /^video\//.test(file.mimetype) || /\.(mp4|mov|webm|mkv)$/i.test(file.originalname)),
});

// Only the parts of captions that change the picture (not the script draft) need a re-render.
function captionsChanged(before = {}, after) {
  if (!after) return false;
  const pick = (c) => JSON.stringify([c.enabled, c.style, c.size, c.position, c.uppercase, c.items]);
  return pick({ ...DEFAULT_CAPTIONS, ...before }) !== pick({ ...DEFAULT_CAPTIONS, ...after });
}

const need = (req, res) => {
  const p = db.project(req.params.id);
  if (!p) res.status(404).json({ error: 'Project not found' });
  return p;
};

// Clip length is needed to show it without loading the video.
async function withDuration(pid, clip) {
  try { clip.duration = +(await video.probe(path.join(UPLOADS, pid, clip.file))).duration.toFixed(3); } catch {}
  return clip;
}

const clipFromFile = (pid, f) => ({
  id: path.parse(f.filename).name,
  name: f.originalname,
  file: f.filename,
  url: `/media/uploads/${pid}/${f.filename}`,
  size: f.size,
});

function removeClipFile(pid, clip) {
  fs.rm(path.join(UPLOADS, pid, clip.file), { force: true }, () => {});
}

const ytAuto = () => Boolean(db.get().settings.ytAudited);
// Each platform posts either through its official API or through the logged-in Chrome window.
// Logging in on the Login page switches that platform to browser posting.
const viaBrowser = (k) => browserPost.loggedIn(k) && db.get().settings.browserPost?.[k] !== false;
const poster = (k) => (viaBrowser(k) ? browserPost[k] : PLATFORMS[k]);
// API uploads to YouTube are locked private until Google's audit; the browser route has no such limit.
const autoOK = (k) => k !== 'youtube' || ytAuto() || viaBrowser('youtube');

function connections() {
  const ch = db.get().channel;
  return {
    youtube: { configured: youtube.configured(), connected: youtube.connected(), stats: youtube.statsReady(), statsKey: Boolean(youtube.apiKey()), name: ch.youtube?.title },
    instagram: { configured: true, connected: instagram.connected(), stats: instagram.connected() || browserPost.loggedIn('instagram'), statsAt: db.get().igBrowserStatsAt || null, name: ch.instagram?.title },
    groq: { connected: Boolean(captions.groqKey()) },
    ytAudited: ytAuto(),
    ytAuto: autoOK('youtube'),
    canPost: { youtube: poster('youtube').connected(), instagram: poster('instagram').connected() },
    browser: {
      available: browserPost.available,
      loginOpen: browserPost.loginOpen(),
      login: { youtube: browserPost.loggedIn('youtube'), instagram: browserPost.loggedIn('instagram') },
      background: db.get().settings.browserBackground !== false,
    },
  };
}

// ---------- state ----------
app.get('/api/state', (req, res) => {
  const s = db.get();
  res.json({
    projects: [...s.projects].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    connections: connections(),
    followers: s.followers || {},
    statsUpdatedAt: s.statsUpdatedAt || null,
    brand: (({ avatarFile, ...b }) => b)(brand()),
  });
});

// ---------- projects ----------
function makeProject(fields = {}) {
  const now = new Date().toISOString();
  const p = {
    id: db.id(),
    title: 'Untitled video',
    description: '',
    tags: [],
    platforms: { youtube: true, instagram: true },
    privacy: 'public',
    watermark: { ...DEFAULT_WATERMARK },
    cta: { ...DEFAULT_CTA },
    captions: { ...DEFAULT_CAPTIONS },
    slots: [null, null, null],
    status: 'draft',
    renderProgress: 0,
    publishProgress: {},
    results: {},
    errors: {},
    stats: {},
    createdAt: now,
    updatedAt: now,
    ...fields,
  };
  db.get().projects.push(p);
  db.save();
  return p;
}

app.post('/api/projects', (req, res) => {
  res.json(makeProject({ title: req.body.title || 'Untitled video' }));
});

app.get('/api/projects/:id', (req, res) => {
  const p = need(req, res);
  if (p) res.json(p);
});

app.patch('/api/projects/:id', (req, res) => {
  const p = need(req, res);
  if (!p) return;
  if (['rendering', 'publishing'].includes(p.status)) return res.status(409).json({ error: 'Busy — wait for the current job' });
  const patch = {};
  for (const k of ['title', 'description', 'tags', 'platforms', 'privacy', 'watermark', 'cta', 'captions']) {
    if (k in req.body) patch[k] = req.body[k];
  }
  // slots: array of clip ids / null. Lets the UI add, remove and reorder boxes in one call.
  if (Array.isArray(req.body.slots)) {
    const byId = Object.fromEntries(p.slots.filter(Boolean).map((c) => [c.id, c]));
    const next = req.body.slots.map((cid) => (cid && byId[cid]) || null);
    const kept = new Set(next.filter(Boolean).map((c) => c.id));
    Object.values(byId).forEach((c) => !kept.has(c.id) && removeClipFile(p.id, c));
    patch.slots = next.length ? next : [null];
  }
  // Clips/watermark → the merge must be redone. Buttons → only the final pass.
  if (patch.slots || patch.watermark) patch.baseStale = true;
  if (patch.slots && p.captions?.items?.length && JSON.stringify(patch.slots.map((c) => c?.id || null).filter(Boolean)) !== JSON.stringify(p.slots.filter(Boolean).map((c) => c.id))) patch.captionsOutdated = true;
  const needsRender =
    patch.slots || patch.watermark || patch.cta || captionsChanged(p.captions, patch.captions) ||
    (patch.platforms && Object.keys(PLATFORMS).some((k) => patch.platforms[k] && !p.outputs?.[k] && !p.results?.[k]));
  if (needsRender && p.status === 'review') patch.status = 'draft';
  res.json(db.update(p.id, patch));
});

// Deleting moves the video to a recycle bin (data/trash) for 14 days instead of erasing it.
const TRASH = path.join(db.DATA_DIR, 'trash');
const moveDir = (from, to) => { if (fs.existsSync(from)) { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.renameSync(from, to); } };

app.delete('/api/projects/:id', (req, res) => {
  const p = need(req, res);
  if (!p) return;
  backup('before-delete');
  const dir = path.join(TRASH, p.id);
  try {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify({ ...p, deletedAt: new Date().toISOString() }, null, 2));
    moveDir(path.join(UPLOADS, p.id), path.join(dir, 'uploads'));
    moveDir(renderDir(p.id), path.join(dir, 'renders'));
  } catch (e) { return res.status(500).json({ error: 'Couldn’t move it to the recycle bin: ' + e.message }); }
  const s = db.get();
  s.projects = s.projects.filter((x) => x.id !== p.id);
  db.save();
  console.log('moved to recycle bin:', p.title);
  res.json({ ok: true });
});

function trashList() {
  if (!fs.existsSync(TRASH)) return [];
  return fs.readdirSync(TRASH).map((id) => {
    try { const p = JSON.parse(fs.readFileSync(path.join(TRASH, id, 'project.json'), 'utf8')); return { id: p.id, title: p.title, deletedAt: p.deletedAt, clips: (p.slots || []).filter(Boolean).length }; }
    catch { return null; }
  }).filter(Boolean).sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
}
// Empty the bin after 14 days.
for (const t of trashList()) if (Date.now() - new Date(t.deletedAt) > 14 * 86400e3) fs.rmSync(path.join(TRASH, t.id), { recursive: true, force: true });

app.get('/api/trash', (req, res) => res.json(trashList()));
app.post('/api/trash/:id/restore', (req, res) => {
  const dir = path.join(TRASH, path.basename(req.params.id));
  if (!fs.existsSync(path.join(dir, 'project.json'))) return res.status(404).json({ error: 'Not in the recycle bin' });
  if (db.project(req.params.id)) return res.status(409).json({ error: 'That video already exists' });
  const { deletedAt, ...p } = JSON.parse(fs.readFileSync(path.join(dir, 'project.json'), 'utf8'));
  moveDir(path.join(dir, 'uploads'), path.join(UPLOADS, p.id));
  moveDir(path.join(dir, 'renders'), renderDir(p.id));
  if (['rendering', 'publishing'].includes(p.status)) p.status = p.outputs ? 'review' : 'draft';
  db.get().projects.push({ ...p, schedule: null, updatedAt: new Date().toISOString() });
  db.save();
  fs.rmSync(dir, { recursive: true, force: true });
  res.json({ ok: true, id: p.id });
});

// Drop one file into a specific box.
app.post('/api/projects/:id/slots/:index', upload.single('clip'), async (req, res) => {
  const p = need(req, res);
  if (!p) return;
  if (!req.file) return res.status(400).json({ error: 'Not a video file' });
  const i = +req.params.index;
  const slots = [...p.slots];
  while (slots.length <= i) slots.push(null);
  if (slots[i]) removeClipFile(p.id, slots[i]);
  slots[i] = await withDuration(p.id, clipFromFile(p.id, req.file));
  res.json(db.update(p.id, { slots, baseStale: true, captionsOutdated: Boolean(p.captions?.items?.length) || Boolean(p.captionsOutdated), status: p.status === 'review' ? 'draft' : p.status }));
});

// Cut a clip: keep only start → end (seconds). null / reset → the whole clip again.
app.put('/api/projects/:id/clips/:cid/trim', async (req, res) => {
  const p = need(req, res);
  if (!p) return;
  if (['rendering', 'publishing'].includes(p.status)) return res.status(409).json({ error: 'Busy — wait for the current job' });
  const i = p.slots.findIndex((c) => c?.id === req.params.cid);
  if (i === -1) return res.status(404).json({ error: 'Clip not found' });
  const clip = { ...p.slots[i] };
  try {
    if (!clip.duration) clip.duration = +(await video.probe(path.join(UPLOADS, p.id, clip.file))).duration.toFixed(3);
  } catch (e) { return res.status(400).json({ error: e.message }); }
  const full = clip.duration;
  let { start, end, reset, hide } = req.body || {};
  start = Math.max(0, +start || 0);
  end = end == null ? full : Math.min(full, +end);
  if (reset || (start < 0.05 && end > full - 0.05)) delete clip.trim;
  else if (!(end - start >= 0.3)) return res.status(400).json({ error: 'Keep at least 0.3 seconds of the clip' });
  else clip.trim = { start: +start.toFixed(3), end: +end.toFixed(3) };
  // Boxes over text Flow burned into the clip. % of the frame; times in seconds of the original clip.
  if (Array.isArray(hide)) {
    const pct = (n) => Math.max(0, Math.min(100, +n || 0));
    const boxes = hide.slice(0, 4).map((b) => ({
      x: +pct(b.x).toFixed(2), y: +pct(b.y).toFixed(2), w: +pct(b.w).toFixed(2), h: +pct(b.h).toFixed(2),
      start: +Math.max(0, +b.start || 0).toFixed(2), end: +Math.min(full, b.end == null ? full : +b.end).toFixed(2),
    })).filter((b) => b.w > 0.5 && b.h > 0.5 && b.end > b.start);
    if (boxes.length) clip.hide = boxes;
    else delete clip.hide;
  }
  const before = p.slots[i];
  if (JSON.stringify([clip.trim, clip.hide]) === JSON.stringify([before.trim, before.hide]) && before.duration) return res.json(p);
  const timingSame = JSON.stringify(clip.trim) === JSON.stringify(before.trim);
  const slots = [...p.slots];
  slots[i] = clip;
  res.json(db.update(p.id, {
    slots, baseStale: true,
    // Hiding text doesn't move anything in time; only a new cut shifts the captions.
    captionsOutdated: (!timingSame && Boolean(p.captions?.items?.length)) || p.captionsOutdated || false,
    status: p.status === 'review' ? 'draft' : p.status,
  }));
});

// Drop many files at once: fill empty boxes in order, then grow.
app.post('/api/projects/:id/clips', upload.array('clips', 50), async (req, res) => {
  const p = need(req, res);
  if (!p) return;
  const files = [...(req.files || [])].sort((a, b) =>
    a.originalname.localeCompare(b.originalname, undefined, { numeric: true })
  );
  const slots = [...p.slots];
  // ?at=N: start at box N and keep the picked clips together (an occupied box gets a new box in front of it).
  let pos = req.query.at != null ? Math.max(0, Math.min(+req.query.at || 0, slots.length)) : null;
  for (const f of files) {
    const clip = await withDuration(p.id, clipFromFile(p.id, f));
    if (pos != null) {
      if (pos < slots.length && !slots[pos]) slots[pos] = clip;
      else slots.splice(pos, 0, clip);
      pos++;
      continue;
    }
    const empty = slots.indexOf(null);
    if (empty === -1) slots.push(clip);
    else slots[empty] = clip;
  }
  res.json(db.update(p.id, { slots, baseStale: true, captionsOutdated: Boolean(p.captions?.items?.length) || Boolean(p.captionsOutdated), status: p.status === 'review' ? 'draft' : p.status }));
});

// ---------- cover image (e.g. made with Muse), used by both upload flows ----------
const coverUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => { const d = path.join(UPLOADS, req.params.id); fs.mkdirSync(d, { recursive: true }); cb(null, d); },
    filename: (req, file, cb) => cb(null, `cover-${db.id()}${/png$/i.test(file.mimetype) ? '.png' : '.jpg'}`),
  }),
  limits: { fileSize: 2 * 1024 ** 2 }, // YouTube's thumbnail limit
  fileFilter: (req, file, cb) => cb(null, /^image\/(jpeg|png)$/.test(file.mimetype)),
});

app.post('/api/projects/:id/cover', (req, res, next) => coverUpload.single('cover')(req, res, (err) => {
  if (err) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'The cover must be under 2 MB (YouTube’s limit). Save it as JPG.' : err.message });
  next();
}), (req, res) => {
  const p = need(req, res);
  if (!p) return;
  if (!req.file) return res.status(400).json({ error: 'Pick a JPG or PNG image' });
  if (p.cover) fs.rm(path.join(UPLOADS, p.id, p.cover.file), { force: true }, () => {});
  res.json(db.update(p.id, { cover: { file: req.file.filename, url: `/media/uploads/${p.id}/${req.file.filename}`, size: req.file.size, at: new Date().toISOString() } }));
});

app.delete('/api/projects/:id/cover', (req, res) => {
  const p = need(req, res);
  if (!p) return;
  if (p.cover) fs.rm(path.join(UPLOADS, p.id, p.cover.file), { force: true }, () => {});
  res.json(db.update(p.id, { cover: null }));
});

// ---------- Muse replies pasted back in ----------
// Muse can't call Flow Studio, so its answers come back by copy-paste in a fixed format we can read.
const toHHMM = (t = '') => {
  const m = String(t).trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
  if (!m) return null;
  let h = +m[1]; const min = +(m[2] || 0); const ap = (m[3] || '').toLowerCase();
  if (ap === 'pm' && h < 12) h += 12;
  if (ap === 'am' && h === 12) h = 0;
  return h < 24 && min < 60 ? `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}` : null;
};
const museField = (text, key) => {
  const m = text.match(new RegExp(`^[\\s>*_#-]*${key}[\\s*_]*:[\\s*_]*(.+?)[\\s*_]*$`, 'im'));
  return m ? m[1].replace(/^["“]|["”]$/g, '').trim() : null;
};

function applyMuseText(p, text) {
  const title = museField(text, 'TITLE');
  const d = text.match(/DESCRIPTION[\s*_]*:[\s*_]*\n?([\s\S]*?)\n[\s>*_#-]*END[_ ]DESCRIPTION/i);
  const tags = museField(text, 'TAGS');
  const best = toHHMM(museField(text, 'BEST_TIME') || '');
  const why = museField(text, 'WHY');
  if (!title && !d && !tags && !best) return { error: 'Couldn’t find TITLE / DESCRIPTION / TAGS / BEST_TIME in that reply. Ask Muse to answer in the exact format from the prompt.' };
  const patch = { muse: { at: new Date().toISOString(), bestTime: best, why: why || null } };
  if (title) patch.title = title.slice(0, 100);
  if (d) patch.description = d[1].trim().slice(0, 4800);
  if (tags) patch.tags = tags.split(/[,#]/).map((t) => t.trim().replace(/^#/, '')).filter(Boolean).slice(0, 20);
  return { project: db.update(p.id, patch), applied: Object.keys(patch).filter((k) => k !== 'muse').concat(best ? ['best time'] : []) };
}

app.post('/api/projects/:id/muse', (req, res) => {
  const p = need(req, res);
  if (!p) return;
  const r = applyMuseText(p, String(req.body.text || ''));
  if (r.error) return res.status(400).json(r);
  res.json(r);
});

// Insights Muse fetched: lines like "STATS | <reel link or code> | views=1200 | reach=800 | likes=50 ..."
function importMuseInsights(text) {
  const s = db.get();
  let updated = 0;
  for (const line of text.split('\n')) {
    if (!/STATS[\s*_]*\|/i.test(line)) continue; // Muse often bolds it: **STATS** |
    const parts = line.split('|').map((x) => x.trim().replace(/^\*+|\*+$/g, ''));
    const ref = parts[1] || '';
    const code = (ref.match(/reel\/([\w-]+)/) || ref.match(/shorts\/([\w-]+)/) || ref.match(/v=([\w-]+)/) || [null, ref.replace(/\W/g, '')])[1];
    const p = s.projects.find((x) => (x.results?.instagram?.url || '').includes(code) || x.results?.youtube?.id === code);
    if (!p) continue;
    const kv = Object.fromEntries(parts.slice(2).map((x) => x.split('=').map((y) => y.trim())).filter((x) => x.length === 2));
    const n = (k) => (kv[k] != null && /^[\d.,]+\s*[kKmM]?$/.test(kv[k]) ? Math.round(parseFloat(kv[k].replace(/,/g, '')) * (/k/i.test(kv[k]) ? 1e3 : /m/i.test(kv[k]) ? 1e6 : 1)) : undefined);
    const k = p.results?.youtube?.id === code ? 'youtube' : 'instagram';
    const old = p.stats?.[k] || {};
    const fresh = { views: n('views'), reach: n('reach'), likes: n('likes'), comments: n('comments'), shares: n('shares'), saves: n('saves'), avgWatch: kv.avg_watch || undefined };
    p.stats = { ...p.stats, [k]: { ...old, ...Object.fromEntries(Object.entries(fresh).filter(([, v]) => v != null)), via: 'muse', at: new Date().toISOString() } };
    if (fresh.views != null) logViews(p, k, fresh.views);
    updated++;
  }
  const f = museField(text, 'FOLLOWERS');
  if (f && /^[\d,]+$/.test(f)) { s.followers = s.followers || {}; s.followers.instagram = +f.replace(/,/g, ''); }
  const best = toHHMM(museField(text, 'BEST_TIME') || '');
  if (best) s.settings.queue = { ...(s.settings.queue || {}), muse: { time: best, why: museField(text, 'WHY'), at: new Date().toISOString() } };
  s.museInsightsAt = new Date().toISOString();
  db.save();
  if (!updated && !best && !f) return { error: 'No STATS lines found. Ask Muse to answer in the exact format from the prompt.' };
  return { updated, best, followers: f || null };
}

app.post('/api/muse/insights', (req, res) => {
  const r = importMuseInsights(String(req.body.text || ''));
  if (r.error) return res.status(400).json(r);
  res.json(r);
});

// "Use Muse's time": make it the daily time (smart timing off), or queue one video at it.
app.post('/api/muse/use-time', (req, res) => {
  const q = db.get().settings.queue || {};
  const t = toHHMM(req.body.time || q.muse?.time || '');
  if (!t) return res.status(400).json({ error: 'No time from Muse yet' });
  db.get().settings.queue = { ...q, time: t, smart: false };
  db.save();
  res.json({ ok: true, time: t });
});


// ---------- render ----------
// Step 1 (only when clips/watermark changed): merge + remove watermark → base.mp4
// Step 2 (per platform): captions, Subscribe/Follow pop-ups and end screen on top of the base

const baseFresh = (p) => p.base && !p.baseStale && fs.existsSync(path.join(renderDir(p.id), 'base.mp4'));

async function ensureBase(p, onProgress) {
  if (baseFresh(p)) return db.project(p.id).base;
  const clips = p.slots.filter(Boolean);
  const dir = renderDir(p.id);
  fs.mkdirSync(dir, { recursive: true });
  const parts = clips.map((x) => ({ file: path.join(UPLOADS, p.id, x.file), start: x.trim?.start, end: x.trim?.end, hide: x.hide }));
  const meta = await video.render(parts, path.join(dir, 'base.mp4'), p.watermark, onProgress, { canvas: p.canvas });
  const base = { ...meta, file: 'base.mp4' };
  db.update(p.id, { base, baseStale: false });
  return base;
}

const captionsOn = (p) => Boolean(p.captions?.enabled && p.captions.items?.length);

app.post('/api/projects/:id/render', async (req, res) => {
  const p = need(req, res);
  if (!p) return;
  const clips = p.slots.filter(Boolean);
  if (!clips.length) return res.status(400).json({ error: 'Add at least one clip first' });
  if (['rendering', 'publishing'].includes(p.status) || p.captionJob?.state === 'running') return res.status(409).json({ error: 'Already busy' });

  db.update(p.id, { status: 'rendering', renderProgress: 0, renderPhase: 'Starting…', error: null });
  res.json(db.project(p.id));

  const dir = renderDir(p.id);
  const baseFile = path.join(dir, 'base.mp4');
  const needMerge = !baseFresh(p);
  const targets = Object.keys(PLATFORMS).filter((k) => p.platforms[k]);
  if (!targets.length) targets.push('youtube');
  const c = { ...DEFAULT_CTA, ...p.cta };
  const ctaOn = c.enabled && (c.when !== 'off' || c.endCard);
  const capOn = captionsOn(p);
  const finishing = ctaOn || capOn;

  const mergeW = needMerge ? (finishing ? 45 : 100) : 0;
  const stepW = finishing ? (100 - mergeW) / targets.length : 0;
  let last = -1;
  const progress = (from, weight) => (pct) => {
    const v = Math.round(from + (weight * pct) / 100);
    if (v - last >= 2 || v === 100) {
      last = v;
      db.update(p.id, { renderProgress: v });
    }
  };

  try {
    if (needMerge) db.update(p.id, { renderPhase: `Merging ${clips.length} clips & removing watermark` });
    const base = await ensureBase(p, progress(0, mergeW));
    const size = (f) => fs.statSync(path.join(dir, f)).size;
    const v = Date.now();
    const outputs = {};
    const ass = capOn ? captions.buildAss(p.captions.items, base.width, base.height, p.captions) : null;
    if (capOn) captions.ensureFonts();
    for (const [i, k] of targets.entries()) {
      if (!finishing) {
        outputs[k] = { ...base, url: `/media/renders/${p.id}/base.mp4?v=${v}`, size: size('base.mp4'), placements: [], endCard: false };
        continue;
      }
      const name = k === 'youtube' ? 'YouTube' : 'Instagram';
      const what = [capOn && 'captions', ctaOn && (k === 'youtube' ? 'the Subscribe button' : 'the Follow button')].filter(Boolean).join(' & ');
      db.update(p.id, { renderPhase: `Adding ${what} (${name})` });
      const file = `${k}.mp4`;
      const r = await cta.compose({ ...base, file: baseFile }, path.join(dir, file), {
        platform: k,
        brand: brand(),
        cta: ctaOn ? c : { ...c, when: 'off', endCard: false },
        workDir: path.join(dir, 'work'),
        captionsAss: ass,
        dataDir: db.DATA_DIR,
      }, progress(mergeW + i * stepW, stepW));
      outputs[k] = { width: base.width, height: base.height, duration: r.duration, file, url: `/media/renders/${p.id}/${file}?v=${v}`, size: size(file), placements: r.placements, endCard: r.endCard, captions: capOn ? p.captions.items.length : 0 };
    }
    fs.rm(path.join(dir, 'work'), { recursive: true, force: true }, () => {});
    db.update(p.id, { status: 'review', outputs, renderPhase: null, renderProgress: 100 });
  } catch (e) {
    console.error(e);
    db.update(p.id, { status: 'draft', error: e.message, renderPhase: null });
  }
});

// ---------- captions ----------
// mode "auto": transcribe and write the captions. mode "script": time the user's own script to the speech.
app.post('/api/projects/:id/captions/generate', async (req, res) => {
  const p = need(req, res);
  if (!p) return;
  const mode = req.body.mode === 'script' ? 'script' : 'auto';
  const script = String(req.body.script || '');
  if (!p.slots.some(Boolean)) return res.status(400).json({ error: 'Add your clips first' });
  if (mode === 'script' && !script.trim()) return res.status(400).json({ error: 'Paste your script first' });
  if (['rendering', 'publishing'].includes(p.status) || p.captionJob?.state === 'running') return res.status(409).json({ error: 'Busy, wait for the current job' });

  const setJob = (job) => db.update(p.id, { captionJob: { ...db.project(p.id).captionJob, ...job } });
  db.update(p.id, { captions: { ...DEFAULT_CAPTIONS, ...p.captions, mode, script }, captionJob: { state: 'running', phase: 'Starting…', error: null } });
  res.json(db.project(p.id));

  try {
    if (!baseFresh(p)) setJob({ phase: 'Merging the clips first so the timing matches the final video…' });
    const base = await ensureBase(db.project(p.id));
    const result = await captions.generate({
      mode,
      script,
      videoFile: path.join(renderDir(p.id), 'base.mp4'),
      workDir: path.join(renderDir(p.id), 'work-captions'),
      duration: base.duration,
      bounds: base.bounds || [],
      vertical: base.width < base.height,
    }, (phase) => setJob({ phase }));
    const cur = db.project(p.id);
    db.update(p.id, {
      captions: { ...DEFAULT_CAPTIONS, ...cur.captions, enabled: true, items: result.captions, engine: result.engine, generatedAt: new Date().toISOString() },
      captionJob: { state: 'done', phase: null, error: null, engine: result.engine, count: result.captions.length },
      captionsOutdated: false,
      status: cur.status === 'review' ? 'draft' : cur.status,
    });
  } catch (e) {
    console.error(e);
    setJob({ state: 'error', phase: null, error: e.message });
  }
  fs.rm(path.join(renderDir(p.id), 'work-captions'), { recursive: true, force: true }, () => {});
});

// ---------- approve + publish ----------
// Checks everything, then posts in the background. Returns { error } when it can't start.
function publishProject(pid, { dry = false } = {}) {
  const p = db.project(pid);
  if (!p) return { error: 'Project not found' };
  if (!p.outputs) return { error: 'Render the video first' };
  if (!['review', 'published'].includes(p.status)) return { error: `Can't publish while ${p.status}` };
  // Skip platforms that already have this video, so "Retry" only redoes the failures.
  // YouTube locks API uploads to private until Google audits the project, so it stays manual until then.
  const targets = Object.keys(PLATFORMS).filter((k) => p.platforms[k] && !p.results[k] && autoOK(k));
  if (!targets.length) {
    return { error: p.platforms.youtube && !p.results.youtube && !autoOK('youtube')
      ? 'Upload the YouTube version yourself and paste its link (auto-upload unlocks after Google’s audit)'
      : 'Nothing left to publish — pick a platform' };
  }
  const missing = targets.filter((k) => !poster(k).connected());
  if (missing.length) return { error: `Connect ${missing.join(' & ')} on the Login page first` };
  const unrendered = targets.filter((k) => !p.outputs[k]);
  if (unrendered.length) return { error: `Render again — there's no ${unrendered.join(' & ')} version yet` };
  if (db.get().projects.some((x) => x.id !== pid && x.status === 'publishing')) return { error: 'Another video is posting right now, try again in a minute' };
  if (dry) return { ok: true, targets };

  db.update(p.id, { status: 'publishing', approvedAt: new Date().toISOString(), error: null, errors: {}, errorShots: {}, needsLogin: {}, publishStep: {}, publishProgress: {}, schedule: null, scheduleError: null });
  (async () => {
    const meta = { title: p.title, description: p.description, tags: p.tags, privacy: p.privacy, cover: p.cover ? path.join(UPLOADS, p.id, p.cover.file) : null };
    for (const k of targets) {
      try {
        const result = await poster(k).upload(path.join(renderDir(p.id), p.outputs[k].file), meta, (pct, step) => {
          const cur = db.project(p.id);
          db.update(p.id, {
            publishProgress: { ...cur.publishProgress, [k]: pct },
            publishStep: { ...cur.publishStep, [k]: step || cur.publishStep?.[k] || '' },
          });
        });
        const cur = db.project(p.id);
        db.update(p.id, { results: { ...cur.results, [k]: { ...result, at: new Date().toISOString() } } });
      } catch (e) {
        console.error(k, e);
        const cur = db.project(p.id);
        db.update(p.id, {
          errors: { ...cur.errors, [k]: e.message },
          errorShots: { ...cur.errorShots, [k]: e.shot || null },
          needsLogin: { ...cur.needsLogin, [k]: Boolean(e.loggedOut) },
        });
      }
    }
    const done = db.project(p.id);
    db.update(p.id, { status: Object.keys(done.results).length ? 'published' : 'review' });
    refreshStats().catch(() => {});
  })();
  return { ok: true, targets };
}

app.post('/api/projects/:id/approve', (req, res) => {
  const p = need(req, res);
  if (!p) return;
  const r = publishProject(p.id);
  if (r.error) return res.status(r.error.startsWith("Can't publish") ? 409 : 400).json({ error: r.error });
  res.json(db.project(p.id));
});

// Delete the video from every platform it was posted to (through the logged-in Chrome window).
app.post('/api/projects/:id/unpublish', async (req, res) => {
  const p = need(req, res);
  if (!p) return;
  const targets = Object.keys(p.results || {}).filter((k) => PLATFORMS[k]);
  if (!targets.length) return res.status(400).json({ error: 'This video isn’t posted anywhere' });
  if (p.status === 'publishing' || p.unpublish?.state === 'running') return res.status(409).json({ error: 'Busy, wait for the current job' });
  const notIn = targets.filter((k) => !browserPost.loggedIn(k));
  if (notIn.length) return res.status(400).json({ error: `Log in to ${notIn.join(' & ')} on the Login page first` });

  db.update(p.id, { unpublish: { state: 'running', step: {}, errors: {} } });
  res.json(db.project(p.id));

  for (const k of targets) {
    const setStep = (pct, step) => {
      const u = db.project(p.id).unpublish;
      db.update(p.id, { unpublish: { ...u, step: { ...u.step, [k]: step } } });
    };
    try {
      await browserPost[k].remove(db.project(p.id).results[k], setStep);
      const cur = db.project(p.id);
      const results = { ...cur.results };
      const stats = { ...cur.stats };
      delete results[k];
      delete stats[k];
      db.update(p.id, { results, stats });
    } catch (e) {
      console.error('delete', k, e);
      const u = db.project(p.id).unpublish;
      db.update(p.id, { unpublish: { ...u, errors: { ...u.errors, [k]: e.message } } });
    }
  }
  const cur = db.project(p.id);
  const left = Object.keys(cur.results || {}).length;
  db.update(p.id, {
    status: left ? 'published' : cur.outputs ? 'review' : 'draft',
    unpublish: { ...cur.unpublish, state: Object.keys(cur.unpublish.errors).length ? 'error' : 'done' },
  });
});

// Posted by hand? Save the link so the dashboard can track it. An empty url removes it.
app.post('/api/projects/:id/link', async (req, res) => {
  const p = need(req, res);
  if (!p) return;
  const k = req.body.platform;
  const url = String(req.body.url || '').trim();
  if (!PLATFORMS[k]) return res.status(400).json({ error: 'Unknown platform' });
  const results = { ...p.results };
  if (!url) {
    delete results[k];
  } else if (k === 'youtube') {
    const id = (url.match(/(?:v=|youtu\.be\/|shorts\/|embed\/|live\/)([\w-]{11})/) || [])[1];
    if (!id) return res.status(400).json({ error: 'That doesn’t look like a YouTube video link' });
    results.youtube = { id, url: `https://www.youtube.com/watch?v=${id}`, at: new Date().toISOString(), manual: req.body.manual !== false };
  } else {
    const code = (url.match(/instagram\.com\/(?:[\w.]+\/)?(?:reel|reels|p|tv)\/([\w-]+)/) || [])[1];
    if (!code) return res.status(400).json({ error: 'That doesn’t look like an Instagram Reel link' });
    try {
      // With the API connected we can look up the media ID (needed for stats); otherwise just keep the link.
      const found = instagram.connected() ? await instagram.findByLink(url) : { id: 'web:' + code, url };
      results.instagram = { ...found, at: new Date().toISOString(), manual: req.body.manual !== false };
    } catch (e) {
      return res.status(400).json({ error: e.message });
    }
  }
  const errors = { ...p.errors };
  delete errors[k];
  res.json(db.update(p.id, { results, errors, status: Object.keys(results).length ? 'published' : p.outputs ? 'review' : 'draft' }));
  refreshStats().catch(() => {});
});

// ---------- stats ----------
// Snapshot of views over time (dense in the first 3 days, then every 6 h) for the smart-timing analysis.
function logViews(p, k, views) {
  p.statsLog = p.statsLog || {};
  const log = (p.statsLog[k] = p.statsLog[k] || []);
  const now = Date.now();
  const last = log[log.length - 1];
  const age = now - new Date(p.results?.[k]?.at || now).getTime();
  const gap = age < 72 * 3600e3 ? 25 * 60e3 : 6 * 3600e3;
  if (!last || now - new Date(last.t).getTime() >= gap) log.push({ t: new Date(now).toISOString(), v: views });
  else last.v = Math.max(last.v, views);
  if (log.length > 400) log.splice(0, log.length - 400);
}

// Instagram numbers without the Meta API: the logged-in Chrome reads each Reel's "View insights" page.
// At most every 6 h on its own (every 30 min when you click Refresh), never while posting or logging in.
async function refreshInstagramBrowser(force = false) {
  const s = db.get();
  if (instagram.connected() || !browserPost.loggedIn('instagram') || browserPost.loginOpen()) return;
  if (s.projects.some((p) => p.status === 'publishing')) return;
  const since = s.igBrowserStatsAt ? Date.now() - new Date(s.igBrowserStatsAt).getTime() : Infinity;
  if (since < (force ? 30 * 60e3 : 6 * 3600e3)) return;
  const items = s.projects
    .filter((p) => p.results?.instagram?.url && Date.now() - new Date(p.results.instagram.at || 0).getTime() < 60 * 86400e3)
    .map((p) => ({ key: p.id, url: p.results.instagram.url }));
  if (!items.length) return;
  s.igBrowserStatsAt = new Date().toISOString();
  db.save();
  const { videos, followers } = await browserPost.instagram.stats(items);
  for (const p of s.projects) {
    const v = videos[p.id];
    if (!v || v.gone) continue;
    const old = p.stats?.instagram || {};
    const pick = (k) => (v[k] != null ? v[k] : old[k] ?? 0);
    p.stats = { ...p.stats, instagram: { views: pick('views'), reach: pick('reach'), likes: pick('likes'), comments: pick('comments'), saves: pick('saves'), shares: pick('shares'), follows: pick('follows'), via: 'browser', at: new Date().toISOString() } };
    if (v.views != null) logViews(p, 'instagram', v.views);
  }
  if (followers != null) s.followers.instagram = followers;
  db.save();
}

async function refreshStats({ force = false } = {}) {
  const s = db.get();
  s.followers = s.followers || {};
  for (const [k, mod] of Object.entries(PLATFORMS)) {
    if (!(mod.statsReady ? mod.statsReady() : mod.connected())) continue;
    // Links saved from browser posting look like "web:<code>"; only real API ids can be looked up.
    const ids = s.projects.map((p) => p.results?.[k]?.id).filter((id) => id && !String(id).startsWith('web:'));
    try {
      const { videos, followers } = await mod.stats(ids);
      if (followers != null) s.followers[k] = followers;
      for (const p of s.projects) {
        const vid = p.results?.[k]?.id;
        if (vid && videos[vid]) {
          p.stats = { ...p.stats, [k]: videos[vid] };
          logViews(p, k, videos[vid].views);
        }
      }
    } catch (e) {
      console.warn(`${k} stats refresh failed:`, e.message);
    }
  }
  try { await refreshInstagramBrowser(force); } catch (e) { console.warn('instagram (browser) stats failed:', e.message); }
  try { await refreshInbox(); } catch (e) { console.warn('comments refresh failed:', e.message); }
  try { await refreshInsights(); } catch (e) { console.warn('analytics refresh failed:', e.message); }
  s.statsUpdatedAt = new Date().toISOString();
  db.save();
}

app.post('/api/stats/refresh', async (req, res) => {
  await refreshStats({ force: true });
  res.json({ ok: true });
});
setInterval(refreshStats, 30 * 60 * 1000);

app.post('/api/settings/youtube-key', async (req, res) => {
  const key = String(req.body.key || '').trim();
  if (!key) return res.status(400).json({ error: 'Paste your API key first' });
  try {
    await youtube.verifyKey(key);
  } catch (e) {
    const msg = e.errors?.[0]?.reason === 'accessNotConfigured' || /has not been used|disabled/i.test(e.message)
      ? 'This key works, but "YouTube Data API v3" is not turned on for its project yet. Enable it (step 3) and try again in a minute.'
      : `Google says: ${e.errors?.[0]?.message || e.message}`;
    return res.status(400).json({ error: msg });
  }
  db.get().settings.ytApiKey = key;
  db.save();
  await refreshStats().catch(() => {});
  res.json({ ok: true, followers: db.get().followers?.youtube ?? null });
});

app.post('/api/settings/groq', async (req, res) => {
  const s = db.get();
  s.settings.groqKey = String(req.body.key || '').trim();
  try {
    await captions.verifyGroq();
    db.save();
    res.json({ ok: true });
  } catch (e) {
    delete s.settings.groqKey;
    res.status(400).json({ error: e.message });
  }
});

// ---------- brand (used by the Subscribe/Follow buttons) ----------
app.post('/api/settings/brand', (req, res) => {
  const s = db.get();
  const b = (s.settings.brand = s.settings.brand || {});
  if ('name' in req.body) b.name = String(req.body.name).slice(0, 60);
  if ('handle' in req.body) b.handle = String(req.body.handle).replace(/^@/, '').slice(0, 30);
  if ('color' in req.body && /^#[0-9a-f]{6}$/i.test(req.body.color)) b.color = req.body.color;
  db.save();
  res.json(brand());
});

const avatarUpload = multer({
  storage: multer.diskStorage({
    destination: BRAND_DIR,
    filename: (req, file, cb) => cb(null, 'avatar' + (path.extname(file.originalname).toLowerCase() || '.png')),
  }),
  limits: { fileSize: 10 * 1024 ** 2 },
  fileFilter: (req, file, cb) => cb(null, /^image\/(png|jpe?g|webp)$/.test(file.mimetype)),
});
app.post('/api/settings/brand/avatar', avatarUpload.single('avatar'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Use a PNG, JPG or WebP image' });
  const b = (db.get().settings.brand = db.get().settings.brand || {});
  b.avatar = req.file.filename;
  b.avatarV = Date.now();
  db.save();
  res.json(brand());
});

app.get('/api/cta/preview', async (req, res) => {
  try {
    const W = +req.query.w || 1280, H = +req.query.h || 720;
    const png = await cta.preview(req.query.kind === 'end' ? 'end' : 'popup', req.query.platform === 'instagram' ? 'instagram' : 'youtube', W, H, brand());
    res.set('Content-Type', 'image/png').set('Cache-Control', 'no-cache').send(png);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ---------- connections ----------
app.get('/auth/youtube', (req, res) => {
  if (!youtube.configured()) return res.redirect('/#settings?err=Add YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET to .env');
  res.redirect(youtube.authUrl());
});

app.get('/auth/youtube/callback', async (req, res) => {
  try {
    if (req.query.error) throw new Error(req.query.error);
    await youtube.handleCallback(req.query.code);
    res.redirect('/#settings?ok=YouTube connected');
  } catch (e) {
    res.redirect('/#settings?err=' + encodeURIComponent('YouTube: ' + e.message));
  }
});

app.get('/auth/yt-analytics', (req, res) => {
  if (!ytInsights.configured()) return res.redirect('/#settings?err=' + encodeURIComponent('Paste your Google client ID and secret first'));
  res.redirect(ytInsights.authUrl());
});
app.get('/auth/yt-analytics/callback', async (req, res) => {
  try {
    if (req.query.error) throw new Error(req.query.error);
    await ytInsights.handleCallback(req.query.code);
    refreshInsights().catch(() => {});
    res.redirect('/#plan/hooks?ok=' + encodeURIComponent('YouTube Analytics connected'));
  } catch (e) {
    res.redirect('/#settings?err=' + encodeURIComponent('YouTube Analytics: ' + e.message));
  }
});

app.post('/api/settings/instagram', async (req, res) => {
  const s = db.get();
  s.settings.igToken = (req.body.token || '').trim();
  s.settings.igUserId = (req.body.userId || '').trim();
  db.save();
  try {
    const me = await instagram.verify();
    res.json({ ok: true, username: me.username });
  } catch (e) {
    delete s.settings.igToken;
    delete s.settings.igUserId;
    db.save();
    res.status(400).json({ error: e.message });
  }
});

// ---------- posting through the browser ----------
app.post('/api/browser/login', (req, res) => {
  try {
    browserPost.openLogin(req.body.platform);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/api/browser/check', async (req, res) => {
  try {
    res.json(await browserPost.checkLogin());
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// Safe check that login works and the upload window opens (nothing is created).
app.post('/api/browser/test', async (req, res) => {
  try {
    res.json(await browserPost.test(req.body.platform));
  } catch (e) {
    res.status(400).json({ error: e.message, shot: e.shot || null, loggedOut: Boolean(e.loggedOut) });
  }
});

app.post('/api/settings/browser-background', (req, res) => {
  db.get().settings.browserBackground = Boolean(req.body.on);
  db.save();
  res.json({ ok: true });
});

app.post('/api/browser/logout', async (req, res) => {
  try {
    await browserPost.logout(req.body.platform);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// Goes through every step but stops right before the final Publish/Share click.
app.post('/api/projects/:id/dryrun', async (req, res) => {
  const p = need(req, res);
  if (!p) return;
  const k = req.body.platform;
  if (!browserPost[k] || !p.outputs?.[k]) return res.status(400).json({ error: 'Render the video first' });
  try {
    res.json(await browserPost[k].upload(path.join(renderDir(p.id), p.outputs[k].file), { title: p.title, description: p.description, tags: p.tags, privacy: 'private' }, () => {}, { dryRun: true }));
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/api/settings/youtube-audit', (req, res) => {
  db.get().settings.ytAudited = Boolean(req.body.audited);
  db.save();
  res.json({ ok: true });
});

app.post('/api/settings/disconnect/:platform', (req, res) => {
  if (req.params.platform === 'yt-analytics') {
    delete db.get().tokens.ytAnalytics;
    db.save();
    return res.json({ ok: true });
  }
  if (req.params.platform === 'youtube-key') {
    delete db.get().settings.ytApiKey;
    db.save();
    return res.json({ ok: true });
  }
  const s = db.get();
  if (req.params.platform === 'youtube') delete s.tokens.youtube;
  if (req.params.platform === 'groq') delete s.settings.groqKey;
  if (req.params.platform === 'instagram') {
    delete s.settings.igToken;
    delete s.settings.igUserId;
  }
  delete s.channel[req.params.platform];
  db.save();
  res.json({ ok: true });
});

// ---------- planner: ideas → scripts → projects, posting queue, comments, hook report ----------
const plan = () => {
  const s = db.get();
  s.ideas = s.ideas || [];
  s.inbox = s.inbox || { comments: [], dismissed: [], fetchedAt: null };
  s.settings.queue = { time: '19:30', ...(s.settings.queue || {}) };
  return s;
};
const cleanTitle = (t = '') => t.split('|')[0].trim();

app.get('/api/plan', (req, res) => {
  const s = plan();
  const dismissed = new Set(s.inbox.dismissed);
  const turned = new Set(s.ideas.map((i) => i.commentId).filter(Boolean));
  res.json({
    ideas: [...s.ideas].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    look: s.settings.look || ideas.DEFAULT_LOOK,
    defaultLook: ideas.DEFAULT_LOOK,
    queue: s.settings.queue,
    nextSlot: nextSlot().toISOString(),
    timing: timing.analyse(s.projects),
    museInsightsAt: s.museInsightsAt || null,
    inbox: { fetchedAt: s.inbox.fetchedAt, comments: s.inbox.comments.filter((c) => !dismissed.has(c.id)).map((c) => ({ ...c, isIdea: turned.has(c.id) })) },
    insights: insightsRows(),
    analytics: { configured: ytInsights.configured(), connected: ytInsights.connected(), redirect: ytInsights.redirect(), fetchedAt: s.insightsAt || null },
    hasKey: { groq: Boolean(captions.groqKey()), youtube: Boolean(youtube.apiKey()) },
  });
});

app.post('/api/plan/look', (req, res) => {
  const look = String(req.body.look || '').trim();
  db.get().settings.look = look && look !== ideas.DEFAULT_LOOK ? look.slice(0, 1200) : undefined;
  db.save();
  res.json({ ok: true });
});

app.post('/api/ideas', (req, res) => {
  const question = String(req.body.question || '').trim();
  if (!question) return res.status(400).json({ error: 'Type the question first' });
  const idea = {
    id: db.id(), question: question.slice(0, 200), angle: String(req.body.angle || '').slice(0, 300),
    source: ['comment', 'ai'].includes(req.body.source) ? req.body.source : 'manual',
    commentId: req.body.commentId || undefined, commentBy: req.body.commentBy || undefined,
    status: 'new', createdAt: new Date().toISOString(),
  };
  plan().ideas.push(idea);
  db.save();
  res.json(idea);
});

app.post('/api/ideas/suggest', async (req, res) => {
  const s = plan();
  const existing = [...s.projects.map((p) => cleanTitle(p.title)), ...s.ideas.map((i) => i.question)];
  try {
    const got = await ideas.suggestIdeas(existing, 10);
    const now = Date.now();
    const added = got.map((g, k) => ({ id: db.id(), ...g, source: 'ai', status: 'new', createdAt: new Date(now + k).toISOString() }));
    s.ideas.push(...added);
    db.save();
    res.json({ added: added.length });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

const findIdea = (req, res) => {
  const i = plan().ideas.find((x) => x.id === req.params.id);
  if (!i) res.status(404).json({ error: 'Idea not found' });
  return i;
};

app.patch('/api/ideas/:id', (req, res) => {
  const i = findIdea(req, res);
  if (!i) return;
  for (const k of ['question', 'angle', 'notes']) if (k in req.body) i[k] = String(req.body[k]).slice(0, 1000);
  if (req.body.status && ['new', 'scripted', 'made', 'done', 'skip'].includes(req.body.status)) i.status = req.body.status;
  // Hand edits to the script lines or prompts.
  if (i.script && Array.isArray(req.body.clips)) {
    i.script.clips = req.body.clips.slice(0, 8).map((c, k) => ({ ...i.script.clips[k], line: String(c.line ?? i.script.clips[k]?.line ?? ''), prompt: String(c.prompt ?? i.script.clips[k]?.prompt ?? '') }));
  }
  db.save();
  res.json(i);
});

app.delete('/api/ideas/:id', (req, res) => {
  const s = plan();
  s.ideas = s.ideas.filter((x) => x.id !== req.params.id);
  db.save();
  res.json({ ok: true });
});

app.post('/api/ideas/:id/script', async (req, res) => {
  const i = findIdea(req, res);
  if (!i) return;
  try {
    const topic = i.angle ? `${i.question} (the answer: ${i.angle})` : i.question;
    i.script = await ideas.writeScript(topic, { look: db.get().settings.look || ideas.DEFAULT_LOOK, notes: String(req.body.notes || i.notes || '') });
    if (i.status === 'new') i.status = 'scripted';
    db.save();
    res.json(i);
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// Turn a script into a ready project: title, description, tags, one empty box per clip, and the script for captions.
app.post('/api/ideas/:id/project', (req, res) => {
  const i = findIdea(req, res);
  if (!i) return;
  if (!i.script) return res.status(400).json({ error: 'Write the script first' });
  if (i.projectId && db.project(i.projectId)) return res.json(db.project(i.projectId));
  const sc = i.script;
  const p = makeProject({
    title: sc.title,
    description: sc.description,
    tags: sc.tags,
    slots: sc.clips.map(() => null),
    captions: { ...DEFAULT_CAPTIONS, enabled: true, mode: 'script', script: sc.clips.map((c) => c.line).join('\n') },
    plan: { ideaId: i.id, question: i.question, hook: sc.hook, onScreenHook: sc.onScreenHook, clips: sc.clips, factCheck: sc.factCheck },
  });
  i.projectId = p.id;
  i.status = 'made';
  db.save();
  res.json(p);
});

// ---- posting queue ----
function nextSlot(skipId) { return nextSlotInfo(skipId).at; }

function nextSlotInfo(skipId) {
  const s = db.get();
  let time = s.settings.queue?.time || '19:30', why = null;
  if (s.settings.queue?.smart) {
    const queued = s.projects.filter((p) => p.id !== skipId && p.schedule?.at).map((p) => p.schedule.at);
    ({ time, why } = timing.pickTime(s.projects, queued));
  }
  const [hh, mm] = String(time).split(':').map(Number);
  const busy = new Set();
  for (const p of s.projects) {
    if (p.id !== skipId && p.schedule?.at) busy.add(new Date(p.schedule.at).toDateString());
    const at = p.results?.youtube?.at || p.results?.instagram?.at;
    if (at) busy.add(new Date(at).toDateString());
  }
  const d = new Date();
  d.setHours(hh || 0, mm || 0, 0, 0);
  if (d.getTime() < Date.now() + 10 * 60000) d.setDate(d.getDate() + 1);
  for (let k = 0; k < 366 && busy.has(d.toDateString()); k++) d.setDate(d.getDate() + 1);
  return { at: d, why };
}

app.post('/api/settings/queue', (req, res) => {
  const q = db.get().settings.queue || {};
  const t = String(req.body.time ?? q.time ?? '19:30');
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) return res.status(400).json({ error: 'Pick a time like 19:30' });
  db.get().settings.queue = { ...q, time: t, ...('smart' in req.body ? { smart: Boolean(req.body.smart) } : {}) };
  db.save();
  res.json({ ok: true, nextSlot: nextSlot().toISOString() });
});

app.post('/api/projects/:id/schedule', (req, res) => {
  const p = need(req, res);
  if (!p) return;
  const check = publishProject(p.id, { dry: true });
  if (check.error && !/Another video is posting/.test(check.error)) return res.status(400).json({ error: check.error });
  const auto = req.body.at === 'next' || !req.body.at;
  const info = auto ? nextSlotInfo(p.id) : { at: new Date(req.body.at), why: 'Picked by you' };
  const at = info.at;
  if (isNaN(at)) return res.status(400).json({ error: 'That date doesn’t look right' });
  if (at.getTime() < Date.now() - 60000) return res.status(400).json({ error: 'Pick a time in the future' });
  res.json(db.update(p.id, { schedule: { at: at.toISOString(), setAt: new Date().toISOString(), why: info.why || null }, scheduleError: null }));
});

app.delete('/api/projects/:id/schedule', (req, res) => {
  const p = need(req, res);
  if (p) res.json(db.update(p.id, { schedule: null, scheduleError: null }));
});

// Every 30 s: post whatever is due, one video at a time. If the PC was off, overdue posts go out on start.
function schedulerTick() {
  const s = db.get();
  if (s.projects.some((p) => p.status === 'publishing' || p.status === 'rendering')) return;
  const due = s.projects.filter((p) => p.schedule?.at && new Date(p.schedule.at).getTime() <= Date.now())
    .sort((a, b) => a.schedule.at.localeCompare(b.schedule.at))[0];
  if (!due) return;
  const when = new Date(due.schedule.at).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const r = publishProject(due.id);
  if (r.error) {
    console.warn('scheduled post skipped:', due.title, r.error);
    db.update(due.id, { schedule: null, scheduleError: `The post planned for ${when} didn’t go out: ${r.error}` });
  } else {
    db.update(due.id, { scheduledFor: due.schedule.at });
    console.log('scheduled post started:', due.title);
  }
}
setInterval(schedulerTick, 30 * 1000);
setTimeout(schedulerTick, 20 * 1000);

// ---- comments inbox ----
const ytVideos = () => db.get().projects.filter((p) => p.results?.youtube?.id && !String(p.results.youtube.id).startsWith('web:'))
  .map((p) => ({ id: p.results.youtube.id, title: cleanTitle(p.title), projectId: p.id, at: p.results.youtube.at }));

async function refreshInbox() {
  if (!youtube.apiKey()) return;
  const s = plan();
  const vids = ytVideos();
  if (!vids.length) return;
  s.inbox.comments = (await ytInsights.comments(vids)).slice(0, 500);
  s.inbox.fetchedAt = new Date().toISOString();
  db.save();
}

app.post('/api/inbox/refresh', async (req, res) => {
  if (!youtube.apiKey()) return res.status(400).json({ error: 'Add your YouTube API key on the Login page first' });
  try { await refreshInbox(); res.json({ ok: true }); } catch (e) { res.status(400).json({ error: e.message }); }
});

app.post('/api/inbox/:cid/dismiss', (req, res) => {
  const s = plan();
  if (!s.inbox.dismissed.includes(req.params.cid)) s.inbox.dismissed.push(req.params.cid);
  s.inbox.dismissed = s.inbox.dismissed.slice(-2000);
  db.save();
  res.json({ ok: true });
});

// ---- hook report ----
function hookOf(p) {
  if (p.plan?.hook) return p.plan.hook;
  const items = p.captions?.items || [];
  return items.filter((c) => c.start < 3.2).map((c) => c.text.replace(/\*/g, '')).join(' ') || '';
}

function insightsRows() {
  return db.get().projects.filter((p) => p.results?.youtube || p.results?.instagram).map((p) => ({
    id: p.id, title: p.title, hook: hookOf(p), kind: p.kind || 'short',
    postedAt: p.results?.youtube?.at || p.results?.instagram?.at,
    url: p.results?.youtube?.url, stats: p.stats?.youtube || null, analytics: p.analytics?.youtube || null,
    length: p.outputs?.youtube?.duration || p.base?.duration || null,
  })).sort((a, b) => String(b.postedAt).localeCompare(String(a.postedAt)));
}

async function refreshInsights() {
  if (!ytInsights.connected()) return;
  const vids = ytVideos();
  const rep = await ytInsights.report(vids);
  for (const v of vids) if (rep[v.id]) db.update(v.projectId, { analytics: { ...(db.project(v.projectId).analytics || {}), youtube: rep[v.id] } });
  db.get().insightsAt = new Date().toISOString();
  db.save();
}

app.post('/api/insights/refresh', async (req, res) => {
  try { await refreshStats(); res.json({ ok: true }); } catch (e) { res.status(400).json({ error: e.message }); }
});

app.post('/api/settings/yt-oauth', (req, res) => {
  const clientId = String(req.body.clientId || '').trim(), clientSecret = String(req.body.clientSecret || '').trim();
  if (!/\.apps\.googleusercontent\.com$/.test(clientId)) return res.status(400).json({ error: 'The client ID should end with .apps.googleusercontent.com' });
  if (clientSecret.length < 10) return res.status(400).json({ error: 'Paste the client secret too' });
  db.get().settings.ytOAuth = { clientId, clientSecret };
  db.save();
  res.json({ ok: true });
});

// ---- compilations: several Shorts → one long landscape video with chapters ----
app.post('/api/compilations', async (req, res) => {
  const ids = Array.isArray(req.body.projectIds) ? req.body.projectIds : [];
  const src = ids.map((id) => db.project(id)).filter((p) => p && p.base && fs.existsSync(path.join(renderDir(p.id), 'base.mp4')));
  if (src.length < 2) return res.status(400).json({ error: 'Pick at least 2 videos that have been rendered' });
  const pid = db.id();
  const dir = path.join(UPLOADS, pid);
  fs.mkdirSync(dir, { recursive: true });
  const slots = [], items = [], chapters = [];
  let t = 0;
  for (const p of src) {
    const cid = db.id();
    fs.copyFileSync(path.join(renderDir(p.id), 'base.mp4'), path.join(dir, cid + '.mp4'));
    slots.push({ id: cid, name: cleanTitle(p.title) + '.mp4', file: cid + '.mp4', url: `/media/uploads/${pid}/${cid}.mp4`, size: fs.statSync(path.join(dir, cid + '.mp4')).size, duration: p.base.duration, from: p.id });
    if (p.captions?.enabled) {
      for (const c of p.captions.items || []) {
        items.push({ ...c, start: +(c.start + t).toFixed(2), end: +(c.end + t).toFixed(2), wt: c.wt?.map(([a, b]) => [+(a + t).toFixed(2), +(b + t).toFixed(2)]) });
      }
    }
    chapters.push(`${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')} ${cleanTitle(p.title)}`);
    t += p.base.duration;
  }
  const n = src.length;
  const p = makeProject({
    id: pid,
    kind: 'compilation',
    canvas: 'landscape',
    title: String(req.body.title || `${n} Everyday “Kyun” Questions Explained 🤯 | Bhai, Ye Kyun Hota Hai?`).slice(0, 100),
    description: `${n} sawaal jo tumne kabhi na kabhi zaroor soche honge, ek hi video mein. 🧠\n\n${chapters.join('\n')}\n\nAgla "kyun" comment karo!`,
    tags: [...new Set(src.flatMap((x) => x.tags || []))].slice(0, 15),
    platforms: { youtube: true, instagram: false },
    watermark: { ...DEFAULT_WATERMARK, method: 'none' },
    captions: { ...DEFAULT_CAPTIONS, ...(src[0].captions || {}), enabled: items.length > 0, mode: 'script', script: '', items, engine: 'compiled' },
    slots,
    baseStale: true,
  });
  res.json(p);
});

// ---- daily backup of everything Flow Studio knows (projects, captions, settings) ----
const BACKUPS = path.join(db.DATA_DIR, 'backups');
// Every copy gets its own timestamped name, so a restart can never overwrite an older, good backup.
function backup(reason = 'auto') {
  try {
    fs.mkdirSync(BACKUPS, { recursive: true });
    const d = new Date(), pad = (n) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    fs.copyFileSync(path.join(db.DATA_DIR, 'db.json'), path.join(BACKUPS, `db-${stamp}-${reason}.json`));
    // Keep the newest 40 copies, plus the newest one of each of the last 30 days.
    const all = fs.readdirSync(BACKUPS).filter((f) => /^db-.*\.json$/.test(f)).sort().reverse();
    const keep = new Set(all.slice(0, 40));
    const days = new Set();
    for (const f of all) { const day = f.slice(3, 13); if (!days.has(day) && days.size < 30) { days.add(day); keep.add(f); } }
    all.filter((f) => !keep.has(f)).forEach((f) => fs.rmSync(path.join(BACKUPS, f), { force: true }));
    db.get().settings.lastBackup = new Date().toISOString();
    db.save();
  } catch (e) { console.warn('backup failed:', e.message); }
}
setTimeout(() => backup('start'), 5000);
setInterval(() => backup('auto'), 6 * 3600 * 1000);

// ---- start with Windows (hidden, no console window) ----
const STARTUP = path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'Flow Studio.vbs');
const LAUNCHER = path.join(__dirname, 'flowstudio-background.cmd');
const autostartOn = () => fs.existsSync(STARTUP);

app.get('/api/settings/autostart', (req, res) => res.json({ on: autostartOn(), lastBackup: db.get().settings.lastBackup || null }));
app.post('/api/settings/autostart', (req, res) => {
  try {
    if (req.body.on) {
      fs.writeFileSync(LAUNCHER, `@echo off\r\ncd /d "%~dp0"\r\n"${process.execPath}" server.js >> "data\\server.log" 2>&1\r\n`);
      fs.writeFileSync(STARTUP, `' Starts Flow Studio in the background when you log in to Windows. Delete this file to stop that.\r\nSet sh = CreateObject("WScript.Shell")\r\nsh.Run """${LAUNCHER}""", 0, False\r\n`);
    } else {
      fs.rmSync(STARTUP, { force: true });
    }
    res.json({ on: autostartOn() });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// ---------- Muse bridge (a small private site on Vercel) ----------
// Every 10 minutes while the laptop is on: send a snapshot up (stats, videos, brief) and collect what Muse dropped off.
// The bridge never sees your videos, passwords or API keys.
const bridgeCfg = () => db.get().settings.bridge || null;

function museBriefText() {
  const b = brand();
  return `You're my creative and analytics partner for my educational short-video channel.

CHANNEL
- "Bhai, Ye Kyun Hota Hai?" (BYKHH). Instagram: @${b.handle || '_bykhh_'}. YouTube: ${b.name || '@BhaiYeKyunHotaHai'}.
- 20 to 40 second vertical videos answering everyday "why does this happen?" questions with real science.
- Casual Hinglish in Roman script, like friends texting. Smart, funny, never preachy. Audience: Indian Gen Z and young adults, 16 to 30.
- The presenter is an AI-generated host made with Google Flow (a young Indian woman, about 25, long wavy auburn-brown hair, small nose stud, beige floral sleeveless top, cosy room with plants and warm fairy lights). Every post carries the AI label, and that must always stay.

MY APP (Flow Studio) already writes scripts, makes the videos, posts them at the best tested time and tracks views. It reads this page's forms every 10 minutes while my laptop is on.

YOUR JOBS
1. Read my Instagram insights and send them (form A).
2. For each unposted video: title (max 70 characters, hook first, 1 emoji), one Hinglish description for both platforms (2 to 4 lines plus a line asking for the next "kyun" in the comments, no hashtags), 8 to 12 tags, the best time to post with a reason, and a 9:16 cover image (huge bold yellow text with a dark outline, 2 to 4 words, presenter with an emotional face, bottom 25% clear) as a direct image link (form B).
3. Weekly review: what worked, why, and exactly 3 changes (form D).
4. New everyday "kyun" ideas with the real scientific answer, no myths (form C).

RULES
- Never post, upload, delete, follow, like or message anything on my accounts. Flow Studio does the posting.
- Facts must be correct. If science isn't sure, say "scientists ka best guess" and give the leading theory.`;
}

function bridgeSnapshot() {
  const s = db.get();
  const b = brand();
  const hook = (p) => p.plan?.hook || (p.captions?.items || []).filter((c) => c.start < 3.2).map((c) => c.text.replace(/\*/g, '')).join(' ');
  const t = timing.analyse(s.projects);
  return {
    syncedAt: new Date().toISOString(),
    channel: { name: 'Bhai, Ye Kyun Hota Hai?', youtube: b.name, instagram: b.handle },
    followers: s.followers || {},
    brief: museBriefText(),
    timing: { phase: t.phase, best: t.best, measured: t.measured, testPosts: t.testPosts },
    museTime: s.settings.queue?.muse || null,
    videos: s.projects.filter((p) => p.kind !== 'compilation').map((p) => ({
      id: p.id, title: p.title, status: p.status,
      postedAt: p.results?.youtube?.at || p.results?.instagram?.at || null,
      links: { youtube: p.results?.youtube?.url || null, instagram: p.results?.instagram?.url || null },
      stats: p.stats || {}, analytics: p.analytics?.youtube || null, hook: hook(p),
      script: p.plan?.clips?.map((c) => c.line) || null,
      length: Math.round(p.outputs?.youtube?.duration || p.base?.duration || 0) || null,
      schedule: p.schedule?.at || null, hasCover: Boolean(p.cover), muse: p.muse || null,
    })),
    ideas: (s.ideas || []).filter((i) => i.status !== 'skip').slice(0, 30).map((i) => i.question),
    comments: (s.inbox?.comments || []).filter((c) => /\?|kyun|kaise|why|how|batao/i.test(c.text)).slice(0, 15)
      .map((c) => ({ author: c.author, text: c.text.slice(0, 300), video: c.videoTitle })),
  };
}

async function downloadCover(p, url) {
  if (!/^https:\/\//i.test(url || '')) return 'cover link must start with https://';
  const r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(20000) });
  const type = (r.headers.get('content-type') || '').split(';')[0];
  if (!r.ok) return `cover link returned ${r.status}`;
  if (!/^image\/(jpeg|png)$/.test(type)) return `cover link isn’t a JPG/PNG image (${type || 'unknown type'})`;
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > 2 * 1024 ** 2) return 'cover is over 2 MB';
  const name = `cover-${db.id()}${type === 'image/png' ? '.png' : '.jpg'}`;
  fs.mkdirSync(path.join(UPLOADS, p.id), { recursive: true });
  fs.writeFileSync(path.join(UPLOADS, p.id, name), buf);
  if (p.cover) fs.rm(path.join(UPLOADS, p.id, p.cover.file), { force: true }, () => {});
  db.update(p.id, { cover: { file: name, url: `/media/uploads/${p.id}/${name}`, size: buf.length, at: new Date().toISOString(), from: 'muse' } });
  return null;
}

// Turn one drop from the bridge into the same changes the copy-paste boxes make.
async function applyDrop(d) {
  const s = db.get();
  if (d.type === 'insights') {
    const lines = (d.reels || []).map((r) => ['STATS', r.ref, ...['views', 'reach', 'likes', 'comments', 'shares', 'saves', 'avg_watch'].filter((k) => r[k]).map((k) => `${k}=${r[k]}`)].join(' | '));
    const text = [d.stats_text || '', ...lines, d.followers ? `FOLLOWERS: ${d.followers}` : '', d.best_time ? `BEST_TIME: ${d.best_time}` : '', d.why ? `WHY: ${d.why}` : ''].join('\n');
    const r = importMuseInsights(text);
    return r.error ? `Insights: ${r.error}` : `Insights for ${r.updated} Reel${r.updated === 1 ? '' : 's'}${r.best ? `, best time ${r.best}` : ''}`;
  }
  if (d.type === 'video') {
    const p = db.project(d.projectId);
    if (!p) return 'A video Muse wrote for no longer exists';
    const text = [d.title ? `TITLE: ${d.title}` : '', d.description ? `DESCRIPTION:\n${d.description}\nEND_DESCRIPTION` : '', d.tags ? `TAGS: ${d.tags}` : '', d.best_time ? `BEST_TIME: ${d.best_time}` : '', d.why ? `WHY: ${d.why}` : ''].join('\n');
    const parts = [];
    if (text.trim()) { const r = applyMuseText(p, text); parts.push(r.error ? r.error : r.applied.join(', ')); }
    if (d.cover_url) { const err = await downloadCover(db.project(p.id), d.cover_url).catch((e) => e.message); parts.push(err ? `cover not added: ${err}` : 'cover'); }
    return `“${cleanTitle(p.title)}”: ${parts.join(' · ')}`;
  }
  if (d.type === 'idea' && d.question) {
    plan().ideas.push({ id: db.id(), question: d.question.slice(0, 200), angle: (d.angle || '').slice(0, 300), source: 'muse', status: 'new', createdAt: new Date().toISOString() });
    db.save();
    return `New idea: ${d.question}`;
  }
  if (d.type === 'note' && d.text) {
    s.museNotes = [{ text: d.text, at: d.at || new Date().toISOString() }, ...(s.museNotes || [])].slice(0, 20);
    db.save();
    return 'A review / message from Muse';
  }
  return 'Skipped an empty item';
}

let syncing = null;
async function bridgeSync() {
  const cfg = bridgeCfg();
  if (!cfg?.url || !cfg?.flowKey) return { skipped: true };
  if (syncing) return syncing;
  syncing = (async () => {
    const call = (body) => fetch(cfg.url.replace(/\/$/, '') + '/api/sync', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-flow-key': cfg.flowKey }, body: JSON.stringify(body), signal: AbortSignal.timeout(30000),
    }).then(async (r) => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || `bridge returned ${r.status}`); return j; });
    const s = db.get();
    const { drops = [] } = await call({ snapshot: bridgeSnapshot() });
    const done = [], log = [];
    for (const d of drops) {
      try { log.push({ at: new Date().toISOString(), what: await applyDrop(d) }); } catch (e) { log.push({ at: new Date().toISOString(), what: `Couldn’t apply an item: ${e.message}` }); }
      done.push(d.id);
    }
    if (done.length) await call({ ack: done, snapshot: bridgeSnapshot() });
    s.settings.bridge = { ...bridgeCfg(), lastSync: new Date().toISOString(), lastError: null, log: [...log, ...(bridgeCfg().log || [])].slice(0, 30) };
    db.save();
    return { ok: true, applied: log.length };
  })().catch((e) => {
    db.get().settings.bridge = { ...bridgeCfg(), lastError: e.message, lastErrorAt: new Date().toISOString() };
    db.save();
    return { error: e.message };
  }).finally(() => { syncing = null; });
  return syncing;
}
setInterval(bridgeSync, 10 * 60 * 1000);
setTimeout(bridgeSync, 30 * 1000);

app.get('/api/bridge', (req, res) => {
  const c = bridgeCfg();
  res.json(c ? { url: c.url, museLink: c.museKey ? `${c.url.replace(/\/$/, '')}/m/${c.museKey}` : null, lastSync: c.lastSync || null, lastError: c.lastError || null, log: c.log || [], notes: db.get().museNotes || [] } : { url: null, notes: db.get().museNotes || [] });
});
app.post('/api/bridge/sync', async (req, res) => {
  const r = await bridgeSync();
  if (r.error) return res.status(502).json(r);
  res.json(r);
});
app.post('/api/settings/bridge', (req, res) => {
  const url = String(req.body.url || '').trim(), flowKey = String(req.body.flowKey || '').trim(), museKey = String(req.body.museKey || '').trim();
  if (!/^https:\/\/[\w.-]+\.vercel\.app\/?$|^https:\/\/[\w.-]+\.[a-z]{2,}\/?$/i.test(url)) return res.status(400).json({ error: 'That doesn’t look like a website address' });
  if (flowKey.length < 20 || museKey.length < 20) return res.status(400).json({ error: 'Both keys are needed' });
  db.get().settings.bridge = { ...(bridgeCfg() || {}), url, flowKey, museKey };
  db.save();
  bridgeSync().then((r) => res.json(r));
});

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: err.message });
});

app.listen(PORT, () => console.log(`Flow Studio running → http://localhost:${PORT}`)).on('error', (e) => {
  if (e.code !== 'EADDRINUSE') throw e;
  console.log(`Flow Studio is already running → http://localhost:${PORT}`);
  process.exit(0);
});
