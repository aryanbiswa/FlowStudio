// Smart post timing: test different times first, then favour the one whose videos do best in their first 24 hours.
const SLOTS = ['08:00', '11:00', '13:00', '16:00', '18:00', '19:30', '21:00', '22:30'];
const TEST_POSTS = SLOTS.length; // one test post per time before trusting the numbers
const EXPLORE = 0.2;             // after that, 1 in 5 posts still tries another time

const toMin = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
const minOfDay = (d) => d.getHours() * 60 + d.getMinutes();

// Which test time a post belongs to (nearest one, within an hour).
function slotOf(iso) {
  if (!iso) return null;
  const m = minOfDay(new Date(iso));
  let best = null, gap = Infinity;
  for (const s of SLOTS) {
    const g = Math.abs(toMin(s) - m);
    if (g < gap) { gap = g; best = s; }
  }
  return gap <= 60 ? best : null;
}

/** Views 24 h after posting, read off the snapshots the stats refresh saves (straight line between two readings). */
function viewsAt(log = [], postedAt, hours = 24) {
  if (!postedAt) return null;
  const t0 = new Date(postedAt).getTime();
  const target = t0 + hours * 3600e3;
  const pts = [{ t: t0, v: 0 }, ...log.map((x) => ({ t: new Date(x.t).getTime(), v: x.v }))].sort((a, b) => a.t - b.t);
  const i = pts.findIndex((p) => p.t >= target);
  if (i <= 0) return null;                       // not 24 h old yet, or no reading since
  if (pts[i].t - target > 24 * 3600e3) return null; // PC was off too long around the 24 h mark: don't guess
  const a = pts[i - 1], b = pts[i];
  return Math.round(a.v + ((b.v - a.v) * (target - a.t)) / Math.max(1, b.t - a.t));
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : 0; };

/** Per-time results. Each video is compared with the channel's typical video, so growth over time doesn't skew it. */
function analyse(projects, platform = 'youtube') {
  const posted = projects.filter((p) => p.results?.[platform]?.at && p.kind !== 'compilation');
  const videos = posted.map((p) => {
    const at = p.results[platform].at;
    return { id: p.id, title: p.title, at, slot: slotOf(at), v24: viewsAt(p.statsLog?.[platform], at) };
  });
  const measured = videos.filter((v) => v.v24 != null);
  const mid = median(measured.map((v) => v.v24)) || 1;
  for (const v of measured) v.rel = Math.round((v.v24 / mid) * 100) / 100;
  const rows = SLOTS.map((time) => {
    const vs = measured.filter((v) => v.slot === time);
    return {
      time, n: vs.length,
      posted: videos.filter((v) => v.slot === time).length,
      avg: vs.length ? Math.round(vs.reduce((s, v) => s + v.v24, 0) / vs.length) : null,
      rel: vs.length ? Math.round((vs.reduce((s, v) => s + v.rel, 0) / vs.length) * 100) / 100 : null,
    };
  });
  const ranked = rows.filter((r) => r.n >= 2).sort((a, b) => b.rel - a.rel);
  const fallback = rows.filter((r) => r.n >= 1).sort((a, b) => b.rel - a.rel);
  const best = (ranked[0] || fallback[0] || null)?.time || null;
  const phase = measured.length < TEST_POSTS ? 'testing' : 'learned';
  const confidence = measured.length >= 20 ? 'good' : measured.length >= TEST_POSTS ? 'early' : 'none';
  return { slots: SLOTS, rows, videos, measured: measured.length, testPosts: TEST_POSTS, phase, best, confidence };
}

/** Pick the time for the next queued video. `queued` = times already given to videos waiting in the queue. */
function pickTime(projects, queued = [], rand = Math.random) {
  const a = analyse(projects);
  const uses = Object.fromEntries(SLOTS.map((s) => [s, 0]));
  for (const v of a.videos) if (v.slot) uses[v.slot]++;
  for (const t of queued) { const s = slotOf(t); if (s) uses[s]++; }
  const least = () => {
    const min = Math.min(...SLOTS.map((s) => uses[s]));
    const pool = SLOTS.filter((s) => uses[s] === min);
    return pool[Math.floor(rand() * pool.length)];
  };
  if (a.phase === 'testing' || !a.best) {
    return { time: least(), why: `Testing different times (${a.measured} of ${a.testPosts} test posts measured)` };
  }
  if (rand() < EXPLORE) {
    const t = least();
    return { time: t, why: `Trying ${t} again to keep learning (1 in 5 posts)` };
  }
  const r = a.rows.find((x) => x.time === a.best);
  return { time: a.best, why: `Best time so far: videos at ${a.best} get ${r.rel}× your typical views in 24 h` };
}

module.exports = { SLOTS, TEST_POSTS, slotOf, viewsAt, analyse, pickTime };
