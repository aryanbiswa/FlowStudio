// Muse's desk: everything about the channel on one private page, plus forms to send work back. Needs MUSE_KEY in the URL.
import { readJSON, keyOK } from '../lib/store.js';

const esc = (s = '') => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const ist = (iso) => (iso ? new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '–');
const ago = (iso) => { if (!iso) return 'never'; const m = Math.round((Date.now() - new Date(iso)) / 60000); return m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };
const n = (v) => (v == null ? '–' : v);
const t12 = (t) => { if (!t) return ''; const [h, m] = t.split(':').map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  const key = req.query.key;
  if (!keyOK(key, process.env.MUSE_KEY)) return res.status(404).send('Not found');
  const s = (await readJSON('snapshot.json')) || null;
  if (req.query.format === 'json') return res.json(s || { error: 'No data yet. Turn on the laptop with Flow Studio running.' });
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(page(s, key));
}

function page(s, key) {
  const k = esc(key);
  if (!s) return shell(`<h1>Muse's desk</h1><p>No data yet. Flow Studio sends it the first time it syncs from the laptop.</p>`);
  const posted = s.videos.filter((v) => v.postedAt);
  const pending = s.videos.filter((v) => !v.postedAt && ['review', 'draft'].includes(v.status));
  const reels = posted.filter((v) => v.links?.instagram);
  return shell(`
<header><h1>Muse's desk · ${esc(s.channel?.name || 'BYKHH')}</h1>
<p class="muted">Private page for Meta AI (Muse). Data from Flow Studio, last synced <b>${ago(s.syncedAt)}</b> (${ist(s.syncedAt)} IST).
Machine-readable copy: <a href="?format=json">JSON</a>.</p></header>

<section><h2>Your brief</h2><pre>${esc(s.brief)}</pre></section>

<section><h2>What I need from you today</h2><ol>
${reels.length ? `<li>Read my Instagram insights for the ${reels.length} Reel${reels.length > 1 ? 's' : ''} below and send them with <a href="#insights">form A</a>.</li>` : ''}
${pending.length ? `<li>For each unposted video below, write the title, description and tags, pick the best time, and give me a cover image link, using <a href="#videos">form B</a>.</li>` : ''}
<li>Review how my videos are doing (numbers below) and send your review with <a href="#note">form D</a>: what worked, why, and exactly 3 changes.</li>
<li>Send 3 to 5 new video ideas with <a href="#ideas">form C</a>.</li></ol>
<p class="muted">Flow Studio posts the videos itself. Please never post, upload, delete, follow, like or message anything on my accounts.</p></section>

<section><h2>Channel numbers</h2>
<p>Followers: YouTube <b>${n(s.followers?.youtube)}</b> · Instagram <b>${n(s.followers?.instagram)}</b></p>
<p>Best posting time so far: ${s.timing?.best && s.timing.phase !== 'testing' ? `<b>${t12(s.timing.best)}</b> (from ${s.timing.measured} videos)` : `still testing (${n(s.timing?.measured)} of ${n(s.timing?.testPosts)} test posts measured)`}${s.museTime ? ` · Your last suggestion: ${t12(s.museTime.time)}` : ''}</p>
${posted.length ? `<div class="scroll"><table><thead><tr><th>Video</th><th>Posted (IST)</th><th>Opening line</th><th>YT views</th><th>YT likes</th><th>Stayed</th><th>IG views</th><th>IG reach</th><th>IG likes</th><th>IG shares</th><th>IG saves</th></tr></thead><tbody>
${posted.map((v) => `<tr><td>${esc(v.title)}${v.links?.youtube ? ` <a href="${esc(v.links.youtube)}">YT</a>` : ''}${v.links?.instagram ? ` <a href="${esc(v.links.instagram)}">IG</a>` : ''}</td><td>${ist(v.postedAt)}</td><td>${esc(v.hook)}</td>
<td>${n(v.stats?.youtube?.views)}</td><td>${n(v.stats?.youtube?.likes)}</td><td>${v.analytics?.stayed != null ? v.analytics.stayed + '%' : '–'}</td>
<td>${n(v.stats?.instagram?.views)}</td><td>${n(v.stats?.instagram?.reach)}</td><td>${n(v.stats?.instagram?.likes)}</td><td>${n(v.stats?.instagram?.shares)}</td><td>${n(v.stats?.instagram?.saves)}</td></tr>`).join('')}
</tbody></table></div>` : '<p>Nothing posted yet.</p>'}
</section>

${s.comments?.length ? `<section><h2>Recent questions in the comments</h2><ul>${s.comments.map((c) => `<li><b>${esc(c.author)}</b> on “${esc(c.video)}”: ${esc(c.text)}</li>`).join('')}</ul></section>` : ''}

<section id="insights"><h2>Form A · Instagram insights</h2>
${reels.length ? `<form method="post" action="/api/drop"><input type="hidden" name="key" value="${k}"><input type="hidden" name="type" value="insights">
${reels.map((v, i) => `<fieldset><legend>${esc(v.title)}<br><a href="${esc(v.links.instagram)}">${esc(v.links.instagram)}</a> · posted ${ist(v.postedAt)}</legend>
<input type="hidden" name="r${i}_ref" value="${esc(v.links.instagram)}">
<div class="grid">${['views', 'reach', 'likes', 'comments', 'shares', 'saves'].map((f) => `<label>${f}<input name="r${i}_${f}" inputmode="numeric" placeholder="${n(v.stats?.instagram?.[f])}"></label>`).join('')}
<label>avg watch (seconds)<input name="r${i}_avg_watch" inputmode="numeric"></label></div></fieldset>`).join('')}
<div class="grid"><label>Instagram followers now<input name="followers" inputmode="numeric"></label><label>Best time to post (HH:MM, India time)<input name="best_time" placeholder="19:30"></label></div>
<label>Why that time (one line)<input name="why"></label>
<button>Send insights</button></form>` : '<p>No Reels posted yet.</p>'}</section>

<section id="videos"><h2>Form B · Title, description, tags, time and cover for a video</h2>
${pending.length ? pending.map((v) => `<form method="post" action="/api/drop" class="video"><input type="hidden" name="key" value="${k}"><input type="hidden" name="type" value="video"><input type="hidden" name="projectId" value="${esc(v.id)}">
<h3>${esc(v.title)}</h3>
<p class="muted">${v.length ? v.length + ' s · ' : ''}status: ${esc(v.status)}${v.schedule ? ` · queued for ${ist(v.schedule)}` : ''}${v.hasCover ? ' · has a cover' : ''}</p>
${v.script?.length ? `<p><b>What she says:</b> ${esc(v.script.join(' '))}</p>` : ''}
<label>Title (YouTube, max 70 characters)<input name="title" maxlength="100"></label>
<label>Description (YouTube + Instagram caption, no hashtags)<textarea name="description" rows="4"></textarea></label>
<label>Tags (comma separated, become hashtags on Instagram)<input name="tags"></label>
<div class="grid"><label>Best time (HH:MM, India time)<input name="best_time" placeholder="19:30"></label><label>Why<input name="why"></label></div>
<label>Cover image link (a direct link to a 9:16 JPG or PNG under 2 MB)<input name="cover_url" type="url"></label>
<button>Send for this video</button></form>`).join('') : '<p>No unposted videos right now.</p>'}</section>

<section id="ideas"><h2>Form C · New video idea</h2>
<form method="post" action="/api/drop"><input type="hidden" name="key" value="${k}"><input type="hidden" name="type" value="idea">
<label>Question (Hinglish, e.g. "Pyaaz kaatne pe aansu kyun aate hain?")<input name="question" required></label>
<label>The real scientific answer, one line<input name="angle"></label><button>Send idea</button></form>
${s.ideas?.length ? `<p class="muted">Already on my list (don't repeat): ${s.ideas.map((i) => esc(i)).join(' · ')}</p>` : ''}</section>

<section id="note"><h2>Form D · Review or message</h2>
<form method="post" action="/api/drop"><input type="hidden" name="key" value="${k}"><input type="hidden" name="type" value="note">
<label>Your review: what worked, why, and 3 changes<textarea name="text" rows="6" required></textarea></label><button>Send</button></form></section>`);
}

function shell(body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>Muse's desk</title>
<style>
:root{--bg:#f7f6f2;--card:#fff;--text:#1d1d1b;--muted:#6f6e68;--line:#e2e0d8;--accent:#2a78d6}
@media (prefers-color-scheme:dark){:root{--bg:#141413;--card:#1d1d1b;--text:#f3f2ec;--muted:#a3a29a;--line:#33332f;--accent:#4b93ea}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.55 system-ui,-apple-system,Segoe UI,sans-serif}
main{max-width:920px;margin:0 auto;padding:24px 16px 60px}h1{font-size:24px;margin:0 0 6px}h2{font-size:18px;margin:0 0 10px}h3{margin:0 0 4px;font-size:15px}
section,header{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px 18px;margin-bottom:14px}
.muted{color:var(--muted);font-size:13px}a{color:var(--accent)}pre{white-space:pre-wrap;font:13px/1.5 ui-monospace,Consolas,monospace;background:var(--bg);padding:12px;border-radius:8px;margin:0}
.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:13px}th,td{border-bottom:1px solid var(--line);padding:6px 8px;text-align:left;vertical-align:top}th{color:var(--muted);font-weight:600}
label{display:block;font-size:13px;color:var(--muted);margin:8px 0}input,textarea{display:block;width:100%;margin-top:4px;padding:8px 10px;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--text);font:inherit}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:0 12px}fieldset{border:1px solid var(--line);border-radius:10px;margin:0 0 12px;padding:10px 12px;min-width:0}legend{font-size:13px;padding:0 6px;max-width:100%;overflow-wrap:anywhere}a{overflow-wrap:anywhere}
form.video{border-top:1px solid var(--line);padding-top:12px;margin-top:12px}form.video:first-of-type{border-top:0;margin-top:0;padding-top:0}
button{margin-top:10px;background:var(--accent);color:#fff;border:0;border-radius:8px;padding:9px 16px;font:600 14px system-ui;cursor:pointer}
</style></head><body><main>${body}</main></body></html>`;
}
