/* Flow Studio — Plan page: ideas → scripts → Flow prompts, posting queue, comment inbox, hook report. */
let PL = null;
let planTab = 'ideas';
const PLAN_TABS = { ideas: '💡 Ideas & scripts', queue: '🗓 Posting queue', comments: '💬 Comments', hooks: '🎣 Hook report', muse: '🤖 Muse (Meta AI)' };
const openIdea = new Set();

const when = (iso) => new Date(iso).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const localInput = (iso) => { const d = new Date(iso); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
async function copy(text, what = 'Copied') {
  try { await navigator.clipboard.writeText(text); toast(what); } catch { toast('Couldn’t copy. Select the text and press Ctrl+C', true); }
}

async function renderPlan(tab) {
  if (tab && PLAN_TABS[tab]) planTab = tab;
  PL = await api('GET', '/api/plan');
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  if (params.get('ok')) { toast(params.get('ok')); history.replaceState(null, '', '#plan/' + planTab); }
  view.innerHTML = `
    <div class="head">
      <div><h1>Plan</h1><p class="sub">From an idea to a posted video: write the script, make the clips in Flow, queue it up, learn what hooks people.</p></div>
    </div>
    <div class="seg plan-tabs" id="planTabs">${Object.entries(PLAN_TABS).map(([k, v]) => `<button data-t="${k}" class="${k === planTab ? 'on' : ''}">${v}</button>`).join('')}</div>
    <div id="planBody"></div>`;
  view.querySelectorAll('#planTabs button').forEach((b) => (b.onclick = () => { location.hash = 'plan/' + b.dataset.t; }));
  ({ ideas: planIdeas, queue: planQueue, comments: planComments, hooks: planHooks, muse: planMuse })[planTab]();
}

// ---------------- ideas & scripts ----------------
function planIdeas() {
  const body = $('#planBody');
  const src = { manual: '✍️ You', ai: '✨ AI idea', comment: '💬 Comment' };
  const st = { new: 'New', scripted: 'Script ready', made: 'Video created', done: 'Posted', skip: 'Skipped' };
  const list = PL.ideas.filter((i) => i.status !== 'skip');
  body.innerHTML = `
    ${PL.hasKey.groq ? '' : `<div class="err">The script writer uses your free Groq key. Add it on the <a href="#settings">Login</a> page first.</div>`}
    <div class="card">
      <form id="ideaForm" class="row" style="gap:8px;flex-wrap:nowrap">
        <input type="text" id="ideaQ" placeholder="Your next “kyun” question, e.g. Neend mein achanak jhatka kyun lagta hai?" style="flex:1">
        <button class="btn primary">Add idea</button>
      </form>
      <div class="row" style="justify-content:space-between;margin-top:12px;flex-wrap:wrap;gap:8px">
        <span class="muted" style="font-size:12px">Each idea becomes a script split into 8-second clips, with a ready Google Flow prompt for every clip.</span>
        <button class="btn" id="suggestBtn">✨ Suggest 10 ideas</button>
      </div>
      <details class="adv" style="margin-top:12px">
        <summary>Presenter look (goes into every Flow prompt, so all clips show the same person and room)</summary>
        <textarea id="lookTxt" rows="4" style="margin-top:10px;width:100%">${esc(PL.look)}</textarea>
        <div class="row" style="gap:8px;margin-top:8px"><button class="btn sm primary" id="lookSave">Save look</button><button class="btn sm" id="lookReset">Reset to default</button></div>
      </details>
    </div>
    ${list.length ? list.map((i) => ideaCard(i, src, st)).join('') : `<div class="card empty"><b>No ideas yet</b>Type a question above, or let the AI suggest some.</div>`}`;

  $('#ideaForm').onsubmit = async (e) => {
    e.preventDefault();
    const q = $('#ideaQ').value.trim();
    if (!q) return;
    try { await api('POST', '/api/ideas', { question: q }); renderPlan(); } catch (err) { toast(err.message, true); }
  };
  $('#suggestBtn').onclick = async (e) => {
    e.target.disabled = true; e.target.innerHTML = '<span class="spin"></span>Thinking…';
    try { const r = await api('POST', '/api/ideas/suggest'); toast(`${r.added} new ideas added`); renderPlan(); }
    catch (err) { toast(err.message, true); e.target.disabled = false; e.target.textContent = '✨ Suggest 10 ideas'; }
  };
  $('#lookSave').onclick = async () => { await api('POST', '/api/plan/look', { look: $('#lookTxt').value }); toast('Saved. New scripts use this look.'); };
  $('#lookReset').onclick = async () => { await api('POST', '/api/plan/look', { look: '' }); renderPlan(); };

  body.querySelectorAll('[data-script]').forEach((b) => (b.onclick = async () => {
    const id = b.dataset.script;
    b.disabled = true; b.innerHTML = '<span class="spin"></span>Writing the script…';
    try {
      await api('POST', `/api/ideas/${id}/script`, { notes: body.querySelector(`[data-notes="${id}"]`)?.value || '' });
      openIdea.add(id);
      renderPlan();
    } catch (err) { toast(err.message, true); b.disabled = false; b.textContent = 'Try again'; }
  }));
  body.querySelectorAll('[data-make]').forEach((b) => (b.onclick = async () => {
    try { const p = await api('POST', `/api/ideas/${b.dataset.make}/project`); location.hash = 'project/' + p.id; } catch (err) { toast(err.message, true); }
  }));
  body.querySelectorAll('[data-toggle]').forEach((b) => (b.onclick = () => {
    const id = b.dataset.toggle;
    openIdea.has(id) ? openIdea.delete(id) : openIdea.add(id);
    planIdeas();
  }));
  body.querySelectorAll('[data-skip]').forEach((b) => (b.onclick = async () => { await api('PATCH', '/api/ideas/' + b.dataset.skip, { status: 'skip' }); renderPlan(); }));
  body.querySelectorAll('[data-delidea]').forEach((b) => (b.onclick = async () => { await api('DELETE', '/api/ideas/' + b.dataset.delidea); renderPlan(); }));
  body.querySelectorAll('[data-copy]').forEach((b) => (b.onclick = () => {
    const [id, k] = b.dataset.copy.split(':');
    const sc = PL.ideas.find((x) => x.id === id).script;
    if (k === 'all') copy(sc.clips.map((c, n) => `CLIP ${n + 1}\n${c.prompt}`).join('\n\n'), 'All Flow prompts copied');
    else copy(sc.clips[+k].prompt, `Clip ${+k + 1} prompt copied. Paste it into Flow.`);
  }));
  // hand edits to a clip line flow into its prompt
  body.querySelectorAll('[data-line]').forEach((t) => (t.onchange = async () => {
    const [id, k] = t.dataset.line.split(':');
    const sc = PL.ideas.find((x) => x.id === id).script;
    const old = sc.clips[+k].line;
    const clips = sc.clips.map((c, n) => (n === +k ? { line: t.value, prompt: c.prompt.split(old).join(t.value) } : { line: c.line, prompt: c.prompt }));
    try { await api('PATCH', '/api/ideas/' + id, { clips }); renderPlan(); } catch (err) { toast(err.message, true); }
  }));
}

function ideaCard(i, src, st) {
  const sc = i.script;
  const open = openIdea.has(i.id);
  const secsEst = sc ? sc.clips.length * 8 : 0;
  return `<div class="card idea">
    <div class="row" style="justify-content:space-between;gap:10px;align-items:flex-start">
      <div style="flex:1;min-width:0">
        <div class="idea-q">${esc(i.question)}</div>
        ${i.angle ? `<div class="muted" style="font-size:13px;margin-top:2px">${esc(i.angle)}</div>` : ''}
        <div class="row" style="gap:6px;margin-top:8px;flex-wrap:wrap">
          <span class="chip">${src[i.source] || i.source}${i.commentBy ? ' · ' + esc(i.commentBy) : ''}</span>
          <span class="chip ${i.status}">${st[i.status] || i.status}</span>
          ${sc ? `<span class="chip">${sc.clips.length} clips · ~${secsEst}s</span>` : ''}
        </div>
      </div>
      <div class="row" style="gap:6px;flex-wrap:wrap;justify-content:flex-end">
        ${i.projectId ? `<a class="btn sm primary" href="#project/${i.projectId}">Open video →</a>` : sc ? `<button class="btn sm primary" data-make="${i.id}">Create video →</button>` : ''}
        ${sc ? `<button class="btn sm" data-toggle="${i.id}">${open ? 'Hide script' : 'Show script'}</button>` : `<button class="btn sm primary" data-script="${i.id}">✍️ Write script</button>`}
        <button class="mini" data-skip="${i.id}" title="Not now">⤫</button>
        <button class="mini" data-delidea="${i.id}" title="Delete idea">🗑</button>
      </div>
    </div>
    ${!sc ? `<input type="text" data-notes="${i.id}" placeholder="Optional: anything the script must include" style="margin-top:10px;width:100%">` : ''}
    ${sc && open ? `<div class="script">
      <div class="facts" style="margin:12px 0"><span>Title <b>${esc(sc.title)}</b></span>${sc.onScreenHook ? `<span>First-second text <b>${esc(sc.onScreenHook.toUpperCase())}</b></span>` : ''}</div>
      ${sc.clips.map((c, k) => `<div class="clip-row">
        <div class="clip-n">${k + 1}</div>
        <div style="flex:1;min-width:0">
          <label class="muted" style="font-size:11px">Spoken line (${c.line.split(/\s+/).length} words${c.line.split(/\s+/).length > 18 ? ', may not fit in 8 s' : ''})</label>
          <input type="text" data-line="${i.id}:${k}" value="${esc(c.line)}" style="width:100%">
          <div class="prompt">${esc(c.prompt)}</div>
        </div>
        <button class="btn sm" data-copy="${i.id}:${k}">Copy prompt</button>
      </div>`).join('')}
      <div class="row" style="justify-content:space-between;margin-top:10px;flex-wrap:wrap;gap:8px">
        <span class="muted" style="font-size:12px">✔ ${esc(sc.factCheck || 'Check the main fact once before posting.')}</span>
        <div class="row" style="gap:6px"><button class="btn sm" data-copy="${i.id}:all">Copy all prompts</button><button class="btn sm" data-script="${i.id}">Rewrite</button></div>
      </div>
    </div>` : ''}
  </div>`;
}

// ---------------- posting queue ----------------
function planQueue() {
  const body = $('#planBody');
  const ready = app.projects.filter((p) => p.status === 'review' && !p.schedule);
  const queued = app.projects.filter((p) => p.schedule).sort((a, b) => a.schedule.at.localeCompare(b.schedule.at));
  const failed = app.projects.filter((p) => p.scheduleError);
  const days = [...Array(14)].map((_, k) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + k); return d; });
  const on = (d, iso) => iso && new Date(iso).toDateString() === d.toDateString();
  const smart = Boolean(PL.queue.smart);
  body.innerHTML = `
    <div class="card">
      <label class="check" style="display:flex;align-items:flex-start;gap:8px;margin-bottom:12px"><input type="checkbox" id="qSmart" ${smart ? 'checked' : ''} style="margin-top:3px">
        <span><b>🧠 Smart timing</b>: let Flow Studio find your best time to post.<br><span class="muted" style="font-size:12px">It tests a different time for each of the first ${PL.timing.testPosts} videos, compares how many views each gets in its first 24 hours, then posts at the winning time (and still tests another time 1 in 5 posts).</span></span></label>
      <div class="row" style="justify-content:space-between;flex-wrap:wrap;gap:10px">
        <div><h2 style="margin:0">${smart ? 'Fallback post time' : 'Daily post time'}</h2>
          <span class="muted" style="font-size:12px">${smart ? 'Only used if smart timing is switched off.' : '“Add to queue” gives each video the next free day at this time. Indian Shorts audiences peak around 7–9 PM.'}</span></div>
        <div class="row" style="gap:8px"><input type="time" id="qTime" value="${esc(PL.queue.time)}"><button class="btn" id="qSave">Save</button></div>
      </div>
      <div class="cal">${days.map((d) => {
        const q = queued.filter((p) => on(d, p.schedule.at));
        const posted = app.projects.filter((p) => on(d, p.results?.youtube?.at || p.results?.instagram?.at));
        return `<div class="cal-day ${q.length ? 'has' : ''} ${posted.length ? 'posted' : ''}" title="${esc([...q.map((p) => '🗓 ' + p.title), ...posted.map((p) => '✓ ' + p.title)].join('\n'))}">
          <span>${d.toLocaleDateString('en-IN', { weekday: 'short' })}</span><b>${d.getDate()}</b>
          <i>${q.length ? '🗓' : posted.length ? '✓' : ''}</i></div>`;
      }).join('')}</div>
      <p class="muted" style="font-size:12px;margin:10px 0 0">Your PC needs to be on with Flow Studio running at post time. If it was off, the post goes out as soon as Flow Studio starts again. Turn on “Start with Windows” on the Login page so you don’t have to think about it.</p>
    </div>
    ${PL.queue.muse ? `<div class="note" style="margin-bottom:16px">🤖 Muse suggests posting at <b>${hhmm12(PL.queue.muse.time)}</b>${PL.queue.muse.why ? `: ${esc(PL.queue.muse.why)}` : ''} <button class="btn sm" id="qMuse" style="margin-left:8px">Post daily at ${hhmm12(PL.queue.muse.time)}</button></div>` : ''}
    ${smart ? timingCard(PL.timing) : ''}
    ${failed.map((p) => `<div class="err"><b>${esc(p.title)}</b>: ${esc(p.scheduleError)} <a href="#project/${p.id}">Open</a></div>`).join('')}
    <div class="card">
      <h2>Queued</h2>
      ${queued.length ? queued.map((p) => `<div class="q-row">
        <div class="q-when">${when(p.schedule.at)}</div>
        <div style="flex:1;min-width:0"><a href="#project/${p.id}">${esc(p.title)}</a>${p.schedule.why ? `<div class="muted" style="font-size:11px">${esc(p.schedule.why)}</div>` : ''}</div>
        ${p.status !== 'review' ? `<span class="chip warn">⚠ ${p.status === 'draft' ? 'Changed: render & review again or it’s skipped' : esc(p.status)}</span>` : ''}
        <input type="datetime-local" data-when="${p.id}" value="${localInput(p.schedule.at)}">
        <button class="mini" data-unq="${p.id}" title="Take out of the queue">✕</button>
      </div>`).join('') : `<p class="muted" style="margin:0">Nothing queued yet.</p>`}
    </div>
    <div class="card">
      <h2>Ready to post</h2>
      ${ready.length ? ready.map((p) => `<div class="q-row">
        <a href="#project/${p.id}" style="flex:1;min-width:0">${esc(p.title)}</a>
        <span class="muted" style="font-size:12px">${['youtube', 'instagram'].filter((k) => p.platforms[k] && !p.results?.[k]).map((k) => (k === 'youtube' ? 'YouTube' : 'Instagram')).join(' + ')}</span>
        <button class="btn sm primary" data-q="${p.id}">Add to queue</button>
      </div>`).join('') : `<p class="muted" style="margin:0">Videos you’ve rendered and reviewed show up here.</p>`}
    </div>`;

  if ($('#qMuse')) $('#qMuse').onclick = async () => { const r = await api('POST', '/api/muse/use-time', {}); toast(`Posting daily at ${hhmm12(r.time)} (smart timing off)`); renderPlan(); };
  $('#qSmart').onchange = async (e) => {
    try { await api('POST', '/api/settings/queue', { smart: e.target.checked }); toast(e.target.checked ? 'Smart timing on. New queued videos get tested times.' : 'Smart timing off'); renderPlan(); }
    catch (err) { toast(err.message, true); }
  };
  $('#qSave').onclick = async () => {
    try { await api('POST', '/api/settings/queue', { time: $('#qTime').value }); toast('Saved'); renderPlan(); } catch (e) { toast(e.message, true); }
  };
  body.querySelectorAll('[data-q]').forEach((b) => (b.onclick = async () => {
    try { const p = await api('POST', `/api/projects/${b.dataset.q}/schedule`, { at: 'next' }); toast('Queued for ' + when(p.schedule.at)); route(); } catch (e) { toast(e.message, true); }
  }));
  body.querySelectorAll('[data-when]').forEach((inp) => (inp.onchange = async () => {
    try { const p = await api('POST', `/api/projects/${inp.dataset.when}/schedule`, { at: new Date(inp.value).toISOString() }); toast('Moved to ' + when(p.schedule.at)); route(); } catch (e) { toast(e.message, true); }
  }));
  body.querySelectorAll('[data-unq]').forEach((b) => (b.onclick = async () => { await api('DELETE', `/api/projects/${b.dataset.unq}/schedule`); route(); }));
}

function timingCard(t) {
  const max = Math.max(1, ...t.rows.map((r) => r.rel || 0));
  const fmt = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return `${((h + 11) % 12) + 1}${m ? ':' + String(m).padStart(2, '0') : ''} ${h < 12 ? 'AM' : 'PM'}`; };
  const status = t.phase === 'testing'
    ? `<b>Testing phase:</b> ${t.measured} of ${t.testPosts} test posts measured. Each video needs 24 hours (with Flow Studio running around that time) before it counts.`
    : t.confidence === 'good'
      ? `<b>Learned:</b> based on ${t.measured} videos, <b>${fmt(t.best)}</b> works best for you.`
      : `<b>Early result:</b> <b>${fmt(t.best)}</b> is ahead after ${t.measured} videos. Topic and hook matter more than time, so this firms up after about 20 videos.`;
  return `<div class="card">
    <h2>What each time does</h2>
    <div class="note" style="margin-bottom:12px">${status}</div>
    <div class="timing">${t.rows.map((r) => `<div class="t-row ${r.time === t.best && t.phase !== 'testing' ? 'best' : ''}">
      <span class="t-time">${fmt(r.time)}</span>
      <span class="t-bar"><i style="width:${r.rel ? Math.max(4, (r.rel / max) * 100) : 0}%"></i></span>
      <span class="t-val">${r.n ? `${r.rel}× typical · ${num(r.avg)} views/24 h` : r.posted ? 'measuring…' : 'not tested yet'}</span>
      <span class="muted t-n">${r.n} video${r.n === 1 ? '' : 's'}</span>
    </div>`).join('')}</div>
    <p class="muted" style="font-size:11px;margin:10px 0 0">“Typical” = your median video, so a growing channel doesn’t make later times look better. YouTube views only for now; Instagram joins once its stats are connected.</p>
  </div>`;
}

// ---------------- comments inbox ----------------
let onlyQuestions = true;
const isQuestion = (t) => /\?|kyun|kyu\b|kaise|why|how|what|kya\b|batao|explain/i.test(t);
function planComments() {
  const body = $('#planBody');
  const all = PL.inbox.comments;
  const list = onlyQuestions ? all.filter((c) => isQuestion(c.text)) : all;
  body.innerHTML = `
    ${PL.hasKey.youtube ? '' : `<div class="err">Reading comments uses your YouTube API key. Add it on the <a href="#settings">Login</a> page first.</div>`}
    <div class="card">
      <div class="row" style="justify-content:space-between;flex-wrap:wrap;gap:10px">
        <div><h2 style="margin:0">Comment inbox</h2>
          <span class="muted" style="font-size:12px">YouTube comments on your videos${PL.inbox.fetchedAt ? `, checked ${ago(PL.inbox.fetchedAt)}` : ''}. Questions people ask are your next videos. End every video with “Agla kyun comment karo!”</span></div>
        <div class="row" style="gap:8px">
          <label class="check"><input type="checkbox" id="onlyQ" ${onlyQuestions ? 'checked' : ''}> Only questions</label>
          <button class="btn" id="inboxRefresh">↻ Check now</button>
        </div>
      </div>
    </div>
    ${list.length ? `<div class="card">${list.map((c) => `<div class="cm">
      <div style="flex:1;min-width:0">
        <div class="cm-meta"><b>${esc(c.author)}</b> · ${ago(c.at)} · on <a href="#project/${c.projectId}">${esc(c.videoTitle)}</a>${c.likes ? ` · 👍 ${c.likes}` : ''}</div>
        <div class="cm-text">${esc(c.text)}</div>
      </div>
      <div class="row" style="gap:6px">
        ${c.isIdea ? `<span class="chip made">💡 In ideas</span>` : `<button class="btn sm" data-idea="${esc(c.id)}">💡 Make it an idea</button>`}
        <button class="mini" data-hide="${esc(c.id)}" title="Hide">✕</button>
      </div></div>`).join('')}</div>`
    : `<div class="card empty"><b>${all.length ? 'No questions in the comments yet' : 'No comments yet'}</b>${all.length ? 'Untick “Only questions” to see everything.' : 'They show up here when people comment on your YouTube videos.'}</div>`}`;

  $('#onlyQ').onchange = (e) => { onlyQuestions = e.target.checked; planComments(); };
  $('#inboxRefresh').onclick = async (e) => {
    e.target.disabled = true;
    try { await api('POST', '/api/inbox/refresh'); toast('Comments updated'); renderPlan(); } catch (err) { toast(err.message, true); e.target.disabled = false; }
  };
  body.querySelectorAll('[data-idea]').forEach((b) => (b.onclick = async () => {
    const c = all.find((x) => x.id === b.dataset.idea);
    try {
      await api('POST', '/api/ideas', { question: c.text.slice(0, 200), source: 'comment', commentId: c.id, commentBy: c.author });
      toast('Added to Ideas. Write its script there.');
      renderPlan();
    } catch (err) { toast(err.message, true); }
  }));
  body.querySelectorAll('[data-hide]').forEach((b) => (b.onclick = async () => { await api('POST', `/api/inbox/${encodeURIComponent(b.dataset.hide)}/dismiss`); renderPlan(); }));
}

// ---------------- hook report ----------------
function planHooks() {
  const body = $('#planBody');
  const a = PL.analytics;
  const rows = PL.insights;
  const grade = (v) => (v == null ? '' : v >= 60 ? `<span class="chip good">▲ ${v}% strong</span>` : v >= 40 ? `<span class="chip warn">● ${v}% okay</span>` : `<span class="chip bad">▼ ${v}% weak</span>`);
  const withStay = rows.filter((r) => r.analytics?.stayed != null);
  const best = withStay.length > 1 ? withStay.reduce((x, y) => (y.analytics.stayed > x.analytics.stayed ? y : x)) : null;
  body.innerHTML = `
    ${a.connected ? '' : analyticsSetup(a)}
    <div class="card">
      <div class="row" style="justify-content:space-between;flex-wrap:wrap;gap:10px">
        <div><h2 style="margin:0">What your first second does</h2>
          <span class="muted" style="font-size:12px">“Stayed” is the share of people who didn’t swipe away. Above 60% and YouTube keeps pushing the Short. ${a.fetchedAt ? `Updated ${ago(a.fetchedAt)}.` : ''}</span></div>
        <button class="btn" id="hooksRefresh">↻ Refresh</button>
      </div>
      ${best ? `<div class="note" style="margin:12px 0 0">Best hook so far: <b>“${esc(best.hook)}”</b> (${best.analytics.stayed}% stayed). Open your next scripts the same way.</div>` : ''}
      ${rows.length ? `<div class="table-wrap" style="margin-top:12px"><table>
        <thead><tr><th>Video</th><th>Opening line</th><th class="num">Views</th><th>Stayed</th><th class="num">Avg watched</th><th class="num">Likes</th><th class="num">Shares</th><th class="num">Subs</th></tr></thead>
        <tbody>${rows.map((r) => {
          const an = r.analytics || {}, st = r.stats || {};
          return `<tr>
            <td><a href="#project/${r.id}">${esc(r.title.split('|')[0])}</a><div class="muted" style="font-size:11px">${r.postedAt ? ago(r.postedAt) : ''}${r.kind === 'compilation' ? ' · compilation' : ''}</div></td>
            <td style="max-width:260px">${r.hook ? `“${esc(r.hook)}”` : '<span class="muted">–</span>'}</td>
            <td class="num">${num(an.views ?? st.views ?? 0)}</td>
            <td>${an.stayed != null ? grade(an.stayed) : '<span class="muted">–</span>'}</td>
            <td class="num">${an.avgPercent != null ? `${an.avgPercent}%<div class="muted" style="font-size:11px">${dur(an.avgDuration)} of ${dur(r.length)}</div>` : '<span class="muted">–</span>'}</td>
            <td class="num">${num(an.likes ?? st.likes ?? 0)}</td><td class="num">${an.shares != null ? num(an.shares) : '–'}</td><td class="num">${an.subs != null ? num(an.subs) : '–'}</td>
          </tr>`;
        }).join('')}</tbody></table></div>` : `<div class="empty" style="margin-top:12px"><b>Nothing posted yet</b>Posted videos show up here.</div>`}
      ${a.connected ? `<div class="row" style="justify-content:flex-end;margin-top:10px"><button class="btn sm danger" data-disc-an>Disconnect analytics</button></div>` : ''}
    </div>`;
  $('#hooksRefresh').onclick = async (e) => {
    e.target.disabled = true;
    try { await api('POST', '/api/insights/refresh'); toast('Updated'); route(); } catch (err) { toast(err.message, true); e.target.disabled = false; }
  };
  const f = $('#oauthForm');
  if (f) f.onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api('POST', '/api/settings/yt-oauth', { clientId: $('#oaId').value, clientSecret: $('#oaSecret').value });
      location.href = '/auth/yt-analytics';
    } catch (err) { toast(err.message, true); }
  };
  const d = $('[data-disc-an]');
  if (d) d.onclick = async () => { await api('POST', '/api/settings/disconnect/yt-analytics'); route(); };
}

function analyticsSetup(a) {
  return `<div class="card">
    <div class="row" style="justify-content:space-between;margin-bottom:10px"><h2 style="margin:0">🔒 Connect YouTube Analytics (free, ~10 min, once)</h2><span class="badge draft">Not connected</span></div>
    <p class="muted" style="font-size:13px;margin:0 0 10px">Views and likes already come from your API key. Swipe-away %, watch time and shares are private, so Google needs you to sign in once. Read-only: it can’t post or change anything. Use the same “Flow Studio” Google Cloud project as your API key.</p>
    <ol class="steps">
      <li>Open <a href="https://console.cloud.google.com/apis/library/youtubeanalytics.googleapis.com" target="_blank">YouTube Analytics API</a> and click <b>Enable</b>.</li>
      <li>Open <a href="https://console.cloud.google.com/auth/overview" target="_blank">Google Auth Platform</a> → <b>Get started</b>. App name <b>Flow Studio</b>, pick your email, Audience <b>External</b>, your email again → <b>Create</b>.</li>
      <li>Go to <b>Audience</b> and click <b>Publish app</b> → Confirm. (Otherwise Google logs you out every 7 days.)</li>
      <li>Go to <b>Clients</b> → <b>+ Create client</b> → type <b>Web application</b>. Under <b>Authorised redirect URIs</b> click <b>+ Add URI</b> and paste:<br><code class="copyable" title="Click to copy">${esc(a.redirect)}</code> → <b>Create</b>.</li>
      <li>Copy the <b>Client ID</b> and <b>Client secret</b> into the boxes below and click Connect.</li>
      <li>Pick your channel’s Google account. Google warns “hasn’t verified this app”, because it’s your own private app: click <b>Advanced</b> → <b>Go to Flow Studio</b> → <b>Continue</b>.</li>
    </ol>
    <form id="oauthForm" class="grid2" style="grid-template-columns:1fr 1fr auto;align-items:end;gap:10px;margin-top:12px">
      <label class="f" style="margin:0">Client ID<input type="text" id="oaId" required placeholder="….apps.googleusercontent.com"></label>
      <label class="f" style="margin:0">Client secret<input type="password" id="oaSecret" required placeholder="GOCSPX-…"></label>
      <button class="btn primary">Connect</button>
    </form>
  </div>`;
}

document.addEventListener('click', (e) => {
  const c = e.target.closest('.copyable');
  if (c) copy(c.textContent.trim());
});

// ---------------- Muse (Meta AI) ----------------
// Muse can't reach Flow Studio (it runs on Meta's servers, Flow Studio only on this PC), so this tab hands it
// everything as copy-paste: a one-time brief, and prompts that already contain your real numbers.
function museBrief() {
  const brand = app.brand || {};
  return `You're my creative and analytics partner for my educational short-video channel. Please remember all of this for our future chats.

CHANNEL
- Name: "Bhai, Ye Kyun Hota Hai?" (BYKHH). Instagram: @${brand.handle || '_bykhh_'}. YouTube: ${brand.name || '@BhaiYeKyunHotaHai'}.
- Format: 20 to 40 second vertical videos answering everyday "why does this happen?" questions (body, sleep, food, psychology, nature, home physics, tech) with real science.
- Language: casual Hinglish in Roman script, like friends texting. Smart, funny, never preachy.
- Audience: Indian Gen Z and young adults, 16 to 30.
- The presenter is an AI-generated host made with Google Flow. Every post carries the "AI info" / altered-content label, and that must always stay.

HOW I WORK (my own app, Flow Studio, already does these, so you don't need to)
- Writes scripts and Google Flow prompts, merges the clips, removes the watermark, adds captions and the subscribe/follow buttons.
- Posts to YouTube and Instagram at the best tested time, and tracks views.

WHAT I NEED FROM YOU
1. Performance reviews: when I paste my numbers, tell me what worked and what didn't, WHY (hook, topic, length, time), and exactly 3 changes for the next videos. If you can see my Instagram insights yourself, use them too and tell me if they differ from mine.
2. Reel covers: 9:16 images with 2 to 4 words of huge, bold text (yellow on dark works), the presenter's face showing an emotion, and no clutter. The presenter: a young Indian woman, about 25, long wavy auburn-brown hair, small nose stud, beige floral sleeveless top, cosy room with plants and warm fairy lights.
3. Trend scouting: everyday "kyun" questions young Indians are curious about right now, each with the real scientific reason in one line. No myths, no medical advice, nothing scary.
4. Comment replies: short, warm Hinglish replies I can post myself, that invite people to comment their next question.
5. Story ideas: polls and quizzes ("Kal ka sawaal…") that bring people back for the next video.

RULES
- Never post, upload, delete, follow, like or message anything on my accounts yourself. I post everything.
- Facts must be correct. If science isn't sure, say "scientists ka best guess" and give the leading theory.
- Keep answers short and practical.`;
}

function museReview() {
  const at = (p) => p.results?.youtube?.at || p.results?.instagram?.at;
  const posted = app.projects.filter((p) => p.results?.youtube || p.results?.instagram)
    .sort((a, b) => String(at(a)).localeCompare(String(at(b))));
  if (!posted.length) return null;
  const t = (iso) => (iso ? new Date(iso).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '–');
  const rows = posted.map((p, k) => {
    const y = p.stats?.youtube || {}, i = p.stats?.instagram || {}, an = p.analytics?.youtube || {};
    const hook = p.plan?.hook || (p.captions?.items || []).filter((c) => c.start < 3.2).map((c) => c.text.replace(/\*/g, '')).join(' ');
    return `${k + 1}. "${p.title.split('|')[0].trim()}"
   Posted: ${t(at(p))} · Length: ${Math.round(p.outputs?.youtube?.duration || p.base?.duration || 0)}s
   Opening line: "${hook || 'n/a'}"
   YouTube: ${y.views ?? '–'} views, ${y.likes ?? '–'} likes, ${y.comments ?? '–'} comments${an.stayed != null ? `, ${an.stayed}% stayed (didn't swipe), ${an.avgPercent}% watched on average` : ''}
   Instagram: ${i.views ?? '–'} views, ${i.reach ?? '–'} accounts reached, ${i.likes ?? '–'} likes, ${i.comments ?? '–'} comments, ${i.shares ?? '–'} shares, ${i.saves ?? '–'} saves`;
  }).join('\n');
  const tm = PL.timing;
  return `Here are my numbers so far. Give me a performance review as we agreed: what worked, why, and exactly 3 changes for my next videos.

Followers: YouTube ${app.followers.youtube ?? '–'}, Instagram ${app.followers.instagram ?? '–'}

${rows}

Best posting time so far (my app's test): ${tm.best && tm.phase !== 'testing' ? tm.best : `still testing (${tm.measured} of ${tm.testPosts} test posts measured)`}.`;
}

function museCover(p) {
  const text = (p.plan?.onScreenHook || p.title.split('|')[0].replace(/[^\p{L}\p{N}\s?]/gu, '').trim().split(/\s+/).slice(0, 4).join(' ')).toUpperCase();
  return `Make a 9:16 Instagram Reel / YouTube Shorts cover image for my video "${p.title.split('|')[0].trim()}".
- Huge bold text at the top: "${text}" (yellow letters with a dark outline). No other text.
- The presenter (from my brief): young Indian woman, about 25, long wavy auburn-brown hair, small nose stud, beige floral sleeveless top, with a curious, surprised expression, looking at the camera.
- Background: cosy room with plants and warm fairy lights, slightly blurred.
- High contrast and readable as a small thumbnail. Keep the bottom 25% clear, since Instagram puts its own text there.`;
}

const MUSE_QUICK = [
  ['Trend scouting', 'Give me 15 everyday "kyun hota hai" questions young Indians are curious about right now, each with the real scientific reason in one line. No myths. Mark the 3 you think will go most viral and why.'],
  ['Comment replies', 'Here are comments on my latest video. Write a short, warm Hinglish reply for each that invites them to comment their next "kyun" question:\n\n<paste comments from Flow Studio → Plan → Comments>'],
  ['Story for tomorrow', 'Make a 9:16 Instagram Story graphic teasing tomorrow\'s video: "Kal ka sawaal: <question>?" with a poll sticker idea ("Pata hai?" Yes / No). Playful, bold, my channel style.'],
];

function planMuse() {
  const body = $('#planBody');
  const review = museReview();
  const covers = app.projects.filter((p) => p.status !== 'draft' || p.plan).slice(0, 8);
  const ig = app.connections.instagram || {};
  body.innerHTML = `<div class="card" id="bridgeCard"><h2>🌐 Muse bridge</h2><p class="muted">Loading…</p></div>` + museInsightsCard() + `
    <div class="card">
      <h2>How Muse fits in</h2>
      <ul class="steps" style="margin:0">
        <li><b>Flow Studio keeps doing the machine work</b>: scripts, merging, captions, posting, queue, best time, and the stats. Instagram stats are read from your logged-in Chrome every 6 hours${ig.statsAt ? ` (last ${ago(ig.statsAt)})` : ''}, no Meta API needed.</li>
        <li><b>Muse does the thinking and the pictures</b>: reads your Instagram insights, picks the best time, writes each video’s title, description and tags, makes the cover, reviews what’s working, scouts trends and drafts replies.</li>
        <li><b>On each video’s page</b> there’s a 🤖 Muse card: copy its prompt into Meta AI, paste the reply back, add the cover, then Approve or Queue. Flow Studio uploads it with Muse’s text and cover.</li>
        <li>Muse runs on Meta’s servers and can’t open Flow Studio, so copy from here and paste into Meta AI (the Meta AI app, meta.ai, or search “Meta AI” in Instagram messages).</li>
        <li><b>Don’t let Muse post for you.</b> Flow Studio already posts carefully. Two tools posting to one new account is what Instagram’s spam checks look for.</li>
      </ul>
    </div>
    <div class="card">
      <div class="row" style="justify-content:space-between;gap:10px;flex-wrap:wrap"><div><h2 style="margin:0">1 · The brief (paste once)</h2>
        <span class="muted" style="font-size:12px">Tells Muse who you are, what to do and what never to do. Paste it as your first message, and again if it forgets.</span></div>
        <button class="btn primary" data-mcopy="brief">Copy brief</button></div>
      <pre class="muse">${esc(museBrief())}</pre>
    </div>
    <div class="card">
      <div class="row" style="justify-content:space-between;gap:10px;flex-wrap:wrap"><div><h2 style="margin:0">2 · Weekly review (with your real numbers)</h2>
        <span class="muted" style="font-size:12px">Built from your latest YouTube and Instagram stats. Paste it into Muse every Sunday.</span></div>
        ${review ? `<button class="btn primary" data-mcopy="review">Copy review prompt</button>` : ''}</div>
      ${review ? `<pre class="muse">${esc(review)}</pre>` : `<p class="muted" style="margin:10px 0 0">Shows up once you’ve posted a video.</p>`}
    </div>
    <div class="card">
      <h2>3 · Cover image prompts</h2>
      <p class="muted" style="font-size:12px;margin:-6px 0 10px">Paste into Meta AI to get a cover, download it, then pick it as the cover (Instagram: “Edit cover” on the Reel; YouTube Studio: thumbnail).</p>
      ${covers.length ? covers.map((p) => `<div class="q-row"><span style="flex:1;min-width:0">${esc(p.title)}</span><button class="btn sm" data-mcover="${p.id}">Copy cover prompt</button></div>`).join('') : '<p class="muted" style="margin:0">Make a video first.</p>'}
    </div>
    <div class="card">
      <h2>4 · Quick prompts</h2>
      ${MUSE_QUICK.map(([t, q], k) => `<div class="q-row"><span style="flex:1;min-width:0"><b>${t}</b><br><span class="muted" style="font-size:12px">${esc(q.split('\n')[0])}</span></span><button class="btn sm" data-mq="${k}">Copy</button></div>`).join('')}
    </div>`;
  bindMuseInsights();
  loadBridgeCard();
  body.querySelectorAll('[data-mcopy]').forEach((b) => (b.onclick = () => copy(b.dataset.mcopy === 'brief' ? museBrief() : museReview(), 'Copied. Paste it into Meta AI.')));
  body.querySelectorAll('[data-mcover]').forEach((b) => (b.onclick = () => copy(museCover(app.projects.find((p) => p.id === b.dataset.mcover)), 'Cover prompt copied')));
  body.querySelectorAll('[data-mq]').forEach((b) => (b.onclick = () => copy(MUSE_QUICK[+b.dataset.mq][1], 'Copied')));
}

// ---------------- Muse ↔ Flow Studio, by copy-paste ----------------
const hhmm12 = (t) => { if (!t) return ''; const [h, m] = t.split(':').map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
const nextAt = (t) => { const [h, m] = t.split(':').map(Number); const d = new Date(); d.setHours(h, m, 0, 0); if (d < Date.now() + 10 * 60000) d.setDate(d.getDate() + 1); return d; };

function recentResults(limit = 6) {
  const at = (p) => p.results?.youtube?.at || p.results?.instagram?.at;
  return app.projects.filter(at).sort((a, b) => String(at(b)).localeCompare(String(at(a)))).slice(0, limit)
    .map((p) => `- "${p.title.split('|')[0].trim()}" posted ${new Date(at(p)).toLocaleString('en-IN', { weekday: 'short', hour: 'numeric', minute: '2-digit' })}: YouTube ${p.stats?.youtube?.views ?? '–'} views, Instagram ${p.stats?.instagram?.views ?? '–'} views, ${p.stats?.instagram?.shares ?? '–'} shares`)
    .join('\n') || '- nothing posted yet';
}

function museVideoPrompt(p) {
  const lines = p.plan?.clips?.map((c) => c.line) || (p.captions?.items || []).map((c) => c.text.replace(/\*/g, ''));
  const len = Math.round(p.outputs?.youtube?.duration || p.base?.duration || (p.plan ? p.plan.clips.length * 8 : 0));
  return `Help me finish this video before I post it (use my channel brief).

VIDEO: ${p.plan?.question || p.title.split('|')[0].trim()}
LENGTH: ${len ? len + ' seconds, ' : ''}vertical
WHAT SHE SAYS: ${lines.length ? lines.join(' ') : '(no script yet)'}
MY RECENT RESULTS:
${recentResults()}

Please:
1. A YouTube Shorts title: max 70 characters, the hook first, 1 emoji.
2. ONE description for both YouTube and Instagram: 2 to 4 short Hinglish lines, then a line asking people to comment their next "kyun" question. No hashtags in it.
3. 8 to 12 tags (my app turns them into hashtags on Instagram).
4. Check my Instagram insights and tell me the best time (India time) to post this one, with a one-line reason.
5. Make a 9:16 cover image: huge bold yellow text with a dark outline, 2 to 4 words, at the top; my presenter with a curious, surprised face; cosy warm room behind her; the bottom 25% kept clear.

Reply with the text in EXACTLY this format (my app reads it), then the cover image:
TITLE: ...
DESCRIPTION:
...
END_DESCRIPTION
TAGS: tag1, tag2, tag3
BEST_TIME: HH:MM
WHY: ...`;
}

function museInsightsPrompt() {
  const reels = app.projects.filter((p) => p.results?.instagram?.url);
  return `Please open my Instagram insights (@${app.brand?.handle || '_bykhh_'}) and get these numbers for each Reel below, then tell me the best time to post.

REELS:
${reels.map((p, k) => `${k + 1}. ${p.results.instagram.url} (posted ${new Date(p.results.instagram.at).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })})`).join('\n') || '(none yet)'}

Reply ONLY in this format, one STATS line per Reel (my app reads it):
STATS | <reel link> | views=NUMBER | reach=NUMBER | likes=NUMBER | comments=NUMBER | shares=NUMBER | saves=NUMBER | avg_watch=SECONDS
FOLLOWERS: NUMBER
BEST_TIME: HH:MM
WHY: one line, based on when my followers are most active and what has worked`;
}

// Card on each video's page.
function museProjectCard(p) {
  const m = p.muse;
  return `<div class="card" id="museCard">
    <div class="row" style="justify-content:space-between;margin-bottom:6px"><h2 style="margin:0">🤖 Muse</h2><a href="#plan/muse" class="muted" style="font-size:12px">How it works</a></div>
    <p class="muted" style="font-size:12px;margin:0 0 10px">Muse writes the title, description, tags and cover and picks the time. Flow Studio posts it.</p>
    <div class="muse-step"><b>1</b><span>Copy this and paste it into Meta AI.</span><button class="btn sm primary" id="museCopy">Copy prompt</button></div>
    <div class="muse-step" style="align-items:flex-start"><b>2</b><div style="flex:1;min-width:0">
      <span>Paste Muse’s reply here:</span>
      <textarea id="museReply" rows="4" placeholder="TITLE: …&#10;DESCRIPTION:&#10;…&#10;END_DESCRIPTION&#10;TAGS: …&#10;BEST_TIME: 19:30" style="width:100%;margin-top:6px"></textarea>
      <button class="btn sm" id="museApply" style="margin-top:6px">Apply to this video</button>
      ${m ? `<div class="muted" style="font-size:12px;margin-top:6px">Applied ${ago(m.at)}${m.bestTime ? ` · Muse’s time <b>${hhmm12(m.bestTime)}</b>${m.why ? ` (${esc(m.why)})` : ''}` : ''}</div>
        ${m.bestTime && p.status === 'review' && !p.schedule ? `<button class="btn sm good" id="museQueue" style="margin-top:6px">🗓 Queue at ${hhmm12(m.bestTime)}</button>` : ''}` : ''}
    </div></div>
    <div class="muse-step" style="align-items:flex-start"><b>3</b><div style="flex:1;min-width:0">
      <span>Download Muse’s cover and add it here. It’s set as the cover on Instagram and YouTube when this posts.</span>
      ${p.cover ? `<div class="cover-prev"><img src="${esc(p.cover.url)}" alt="Cover"><button class="mini" id="coverDel" title="Remove cover">✕</button></div>` : ''}
      <label class="btn sm" style="margin-top:6px;display:inline-block">${p.cover ? 'Replace cover' : 'Add cover image'}<input type="file" id="coverPick" accept="image/jpeg,image/png" hidden></label>
      <div class="muted" style="font-size:11px;margin-top:4px">JPG or PNG under 2 MB. YouTube only allows custom covers on verified channels (youtube.com/verify, free with a phone number).</div>
    </div></div>
  </div>`;
}

function bindMuseCard() {
  const card = $('#museCard');
  if (!card) return;
  $('#museCopy').onclick = () => copy(museVideoPrompt(P), 'Copied. Paste it into Meta AI.');
  $('#museApply').onclick = async (e) => {
    const text = $('#museReply').value.trim();
    if (!text) return toast('Paste Muse’s reply first', true);
    e.target.disabled = true;
    try {
      const r = await api('POST', `/api/projects/${P.id}/muse`, { text });
      toast('Applied: ' + r.applied.join(', '));
      renderProject(P.id);
    } catch (err) { toast(err.message, true); e.target.disabled = false; }
  };
  const q = $('#museQueue');
  if (q) q.onclick = async () => {
    try {
      P = await api('POST', `/api/projects/${P.id}/schedule`, { at: nextAt(P.muse.bestTime).toISOString() });
      toast('Queued for ' + new Date(P.schedule.at).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }));
      renderProject(P.id);
    } catch (err) { toast(err.message, true); }
  };
  $('#coverPick').onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    const fd = new FormData();
    fd.append('cover', f);
    try { P = await xhrUpload(`/api/projects/${P.id}/cover`, fd, () => {}); toast('Cover added. It’s used when this video posts.'); renderProject(P.id); }
    catch (err) { toast(err.message, true); }
  };
  const del = $('#coverDel');
  if (del) del.onclick = async () => { P = await api('DELETE', `/api/projects/${P.id}/cover`); renderProject(P.id); };
}

// Insights section on the Plan → Muse tab.
function museInsightsCard() {
  const q = PL.queue.muse;
  return `<div class="card">
    <div class="row" style="justify-content:space-between;gap:10px;flex-wrap:wrap"><div><h2 style="margin:0">0 · Instagram insights from Muse</h2>
      <span class="muted" style="font-size:12px">Ask Muse to read your insights, paste its answer back, and the Dashboard, smart timing and reviews use it. (Flow Studio also reads them itself every 6 hours as a backup.)</span></div>
      <button class="btn primary" id="miCopy">Copy insights request</button></div>
    <textarea id="miReply" rows="4" placeholder="STATS | https://www.instagram.com/… | views=1200 | reach=800 | likes=50 | …&#10;FOLLOWERS: 25&#10;BEST_TIME: 19:30&#10;WHY: …" style="width:100%;margin-top:12px"></textarea>
    <div class="row" style="justify-content:space-between;margin-top:8px;flex-wrap:wrap;gap:8px">
      <span class="muted" style="font-size:12px">${PL.museInsightsAt ? `Last import ${ago(PL.museInsightsAt)}` : 'Nothing imported yet'}${q ? ` · Muse’s best time <b>${hhmm12(q.time)}</b>${q.why ? ` (${esc(q.why)})` : ''}` : ''}</span>
      <div class="row" style="gap:8px">${q ? `<button class="btn sm" id="miUse">Post daily at ${hhmm12(q.time)}</button>` : ''}<button class="btn sm primary" id="miImport">Import</button></div>
    </div>
  </div>`;
}

function bindMuseInsights() {
  if (!$('#miCopy')) return;
  $('#miCopy').onclick = () => copy(museInsightsPrompt(), 'Copied. Paste it into Meta AI.');
  $('#miImport').onclick = async (e) => {
    const text = $('#miReply').value.trim();
    if (!text) return toast('Paste Muse’s answer first', true);
    e.target.disabled = true;
    try {
      const r = await api('POST', '/api/muse/insights', { text });
      toast(`Imported ${r.updated} Reel${r.updated === 1 ? '' : 's'}${r.best ? ` · best time ${hhmm12(r.best)}` : ''}`);
      renderPlan();
    } catch (err) { toast(err.message, true); e.target.disabled = false; }
  };
  const use = $('#miUse');
  if (use) use.onclick = async () => {
    const r = await api('POST', '/api/muse/use-time', {});
    toast(`Queue now posts daily at ${hhmm12(r.time)} (smart timing off)`);
    renderPlan();
  };
}

// The private site on Vercel that Muse can open by itself.
async function loadBridgeCard() {
  const el = $('#bridgeCard');
  if (!el) return;
  const b = await api('GET', '/api/bridge').catch(() => ({}));
  if (!b.url) {
    el.innerHTML = `<h2>🌐 Muse bridge</h2><p class="muted" style="margin:0">Not set up yet. Once it is, Muse gets its own private page with all your numbers and forms to send work back, with no copy-paste and even while this laptop is off.</p>`;
    return;
  }
  el.innerHTML = `<div class="row" style="justify-content:space-between;gap:10px;flex-wrap:wrap">
      <div><h2 style="margin:0">🌐 Muse bridge</h2>
        <span class="muted" style="font-size:12px">Muse’s private page. Give Muse this link once: “Open this page whenever I ask about my channel, and send your work through its forms.”</span></div>
      <div class="row" style="gap:8px"><button class="btn primary" id="brCopy">Copy Muse’s link</button><button class="btn" id="brSync">↻ Sync now</button></div></div>
    <div class="facts" style="margin:12px 0 0"><span>Last sync <b>${b.lastSync ? ago(b.lastSync) : 'not yet'}</b></span><span>Syncs every 10 min while Flow Studio runs</span></div>
    ${b.lastError ? `<div class="err" style="margin-top:10px">Last sync failed: ${esc(b.lastError)}</div>` : ''}
    ${b.log.length ? `<h3 style="margin:14px 0 6px;font-size:14px">What Muse sent</h3>${b.log.slice(0, 8).map((l) => `<div class="q-row"><span class="muted" style="font-size:12px;min-width:90px">${ago(l.at)}</span><span style="flex:1">${esc(l.what)}</span></div>`).join('')}` : ''}
    ${b.notes.length ? `<h3 style="margin:14px 0 6px;font-size:14px">Latest review from Muse <span class="muted" style="font-weight:400">· ${ago(b.notes[0].at)}</span></h3><pre class="muse">${esc(b.notes[0].text)}</pre>` : ''}`;
  $('#brCopy').onclick = () => copy(b.museLink, 'Muse’s link copied. Keep it private.');
  $('#brSync').onclick = async (e) => {
    e.target.disabled = true;
    try { const r = await api('POST', '/api/bridge/sync'); toast(r.applied ? `Synced. Applied ${r.applied} item${r.applied === 1 ? '' : 's'} from Muse.` : 'Synced'); renderPlan(); }
    catch (err) { toast(err.message, true); e.target.disabled = false; }
  };
}
