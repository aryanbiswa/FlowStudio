/* Flow Studio — single-page front end. No build step. */
const $ = (sel, root = document) => root.querySelector(sel);
const view = $('#view');
const esc = (s = '') => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const full = new Intl.NumberFormat('en');
const num = (n) => (n >= 10000 ? compact.format(n) : full.format(n || 0));
const dur = (s) => (s ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}` : "–");
const mb = (b) => (b ? (b / 1024 ** 2).toFixed(1) + ' MB' : '–');
const ago = (iso) => {
  if (!iso) return 'never';
  const m = Math.round((Date.now() - new Date(iso)) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(iso).toLocaleDateString();
};
const STATUS = { draft: 'Draft', rendering: 'Rendering…', review: 'Ready to review', publishing: 'Publishing…', published: 'Published' };
const badge = (s) => `<span class="badge ${s}">${STATUS[s] || s}</span>`;

let app = { projects: [], connections: {}, followers: {} };
let pollTimer = null;

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || res.statusText);
  return json;
}

function toast(msg, bad = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (bad ? ' bad' : '');
  t.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (t.hidden = true), bad ? 6000 : 3000);
}

async function loadState() {
  app = await api('GET', '/api/state');
  const c = app.connections;
  $('#navConn').innerHTML = `
    <div><span class="dot ${c.canPost?.youtube ? "on" : ""}"></span>YouTube</div>
    <div><span class="dot ${c.canPost?.instagram ? "on" : ""}"></span>Instagram</div>`;
}

// ---------------- router ----------------
async function route() {
  clearTimeout(pollTimer);
  $('#tip').hidden = true;
  const [path, query] = (location.hash.slice(1) || 'dashboard').split('?');
  const params = new URLSearchParams(query || '');
  const [page, id] = path.split('/');
  document.querySelectorAll('[data-nav]').forEach((a) =>
    a.classList.toggle('active', a.dataset.nav === page || (page === 'project' && a.dataset.nav === 'studio'))
  );
  try {
    await loadState();
    if (page === 'studio') renderStudio();
    else if (page === 'plan') await renderPlan(id);
    else if (page === 'project') await renderProject(id);
    else if (page === 'settings') renderSettings(params);
    else renderDashboard();
  } catch (e) {
    view.innerHTML = `<div class="err">${esc(e.message)}</div>`;
  }
}
window.addEventListener('hashchange', route);

// ---------------- dashboard ----------------
function renderDashboard() {
  const pub = app.projects.filter((p) => p.results?.youtube || p.results?.instagram);
  const sum = (plat, key) => pub.reduce((s, p) => s + (p.stats?.[plat]?.[key] || 0), 0);
  const t = (key) => ({ yt: sum('youtube', key), ig: sum('instagram', key) });
  const views = t('views'), likes = t('likes'), comments = t('comments');
  const counts = Object.fromEntries(Object.keys(STATUS).map((s) => [s, app.projects.filter((p) => p.status === s).length]));
  const anyConn = app.connections.youtube?.stats || app.connections.instagram?.stats;

  view.innerHTML = `
    <div class="head">
      <div><h1>Dashboard</h1><p class="sub">Stats updated ${ago(app.statsUpdatedAt)} · refreshes every 30 min while the app is running</p></div>
      <div class="row">
        <button class="btn" id="refresh" ${anyConn ? '' : 'disabled'}>↻ Refresh stats</button>
        <a class="btn primary" href="#studio" id="newFromDash">+ New video</a>
      </div>
    </div>
    ${app.connections.youtube?.stats ? '' : `<div class="note" style="margin-bottom:16px">To see live YouTube views here, add your free YouTube API key on the <a href="#settings">Login</a> page (5 minutes).</div>`}
    <div class="tiles">
      <div class="card tile hero">
        <div class="label">Total views</div>
        <div class="value">${num(views.yt + views.ig)}</div>
        <div class="split"><span><i class="key yt"></i>YouTube ${num(views.yt)}</span><span><i class="key ig"></i>Instagram ${num(views.ig)}</span></div>
      </div>
      <div class="card tile"><div class="label">Likes</div><div class="value">${num(likes.yt + likes.ig)}</div>
        <div class="split"><span>YT ${num(likes.yt)}</span><span>IG ${num(likes.ig)}</span></div></div>
      <div class="card tile"><div class="label">Comments</div><div class="value">${num(comments.yt + comments.ig)}</div>
        <div class="split"><span>YT ${num(comments.yt)}</span><span>IG ${num(comments.ig)}</span></div></div>
      <div class="card tile"><div class="label">YouTube subscribers</div><div class="value">${app.connections.youtube?.stats && app.followers.youtube != null ? num(app.followers.youtube) : '–'}</div></div>
      <div class="card tile"><div class="label">Instagram followers</div><div class="value">${app.followers.instagram != null ? num(app.followers.instagram) : '–'}</div></div>
    </div>
    <div class="grid2">
      <div class="card chart">
        <div class="chart-head">
          <h2 style="margin:0">Views per video</h2>
          <div class="legend"><span><i class="key yt"></i>YouTube</span><span><i class="key ig"></i>Instagram</span></div>
        </div>
        <div id="chart"></div>
      </div>
      <div class="card">
        <h2>Pipeline</h2>
        <div class="pipeline">
          ${['draft', 'review', 'published'].map((s) => `<div class="pipe-row"><span>${badge(s)}</span><b>${counts[s] + (s === 'draft' ? counts.rendering : s === 'review' ? counts.publishing : 0)}</b></div>`).join('')}
        </div>
        <p class="muted" style="font-size:12px;margin:12px 0 0">Draft → add clips & render · Review → watch & approve · Published → live on your channels</p>
      </div>
    </div>
    <div class="card">
      <h2>All videos</h2>
      ${app.projects.length ? `<div class="table-wrap"><table>
        <thead><tr><th>Video</th><th>Status</th>
          <th class="num"><i class="key yt"></i>Views</th><th class="num">Likes</th><th class="num">Comments</th>
          <th class="num"><i class="key ig"></i>Views</th><th class="num">Likes</th><th class="num">Comments</th><th>Links</th></tr></thead>
        <tbody>${app.projects.map((p) => {
          const y = p.stats?.youtube || {}, i = p.stats?.instagram || {};
          const yr = p.results?.youtube, ir = p.results?.instagram;
          const c = (v, has) => (has ? num(v || 0) : '<span class="muted">–</span>');
          return `<tr>
            <td><a href="#project/${p.id}">${esc(p.title)}</a></td><td>${badge(p.status)}</td>
            <td class="num">${c(y.views, yr)}</td><td class="num">${c(y.likes, yr)}</td><td class="num">${c(y.comments, yr)}</td>
            <td class="num">${c(i.views, ir && p.stats?.instagram)}</td><td class="num">${c(i.likes, ir && p.stats?.instagram)}</td><td class="num">${c(i.comments, ir && p.stats?.instagram)}</td>
            <td><span class="row" style="gap:8px">${yr ? `<a href="${esc(yr.url)}" target="_blank">YouTube ↗</a>` : ''}${ir ? `<a href="${esc(ir.url)}" target="_blank">Instagram ↗</a>` : ''}</span></td>
          </tr>`;
        }).join('')}</tbody></table></div>`
        : `<div class="empty"><b>No videos yet</b>Create your first one in the Studio.</div>`}
    </div>`;

  drawChart($('#chart'), pub.slice(0, 10));
  $('#refresh').onclick = async (e) => {
    e.target.disabled = true;
    e.target.textContent = 'Refreshing…';
    try { await api('POST', '/api/stats/refresh'); toast('Stats updated'); } catch (err) { toast(err.message, true); }
    route();
  };
  $('#newFromDash').onclick = (e) => { e.preventDefault(); newProject(); };
}

// Grouped horizontal bars: one row per video, YouTube + Instagram views.
function drawChart(el, rows) {
  if (!rows.length) {
    el.innerHTML = `<div class="empty"><b>Nothing published yet</b>Views show up here once a video goes live.</div>`;
    return;
  }
  const W = el.clientWidth || 600, padL = 4, padR = 56, barH = 12, gap = 2, rowH = 58, top = 4;
  const max = Math.max(1, ...rows.flatMap((p) => [p.stats?.youtube?.views || 0, p.stats?.instagram?.views || 0]));
  const step = niceStep(max);
  const axisMax = Math.ceil(max / step) * step;
  const x = (v) => padL + (v / axisMax) * (W - padL - padR);
  const H = top + rows.length * rowH + 22;
  const ticks = [];
  for (let v = 0; v <= axisMax; v += step) ticks.push(v);

  const bar = (cls, y, v) => {
    const w = Math.max(v > 0 ? 3 : 0, x(v) - padL);
    // 4px rounded data end, square at the baseline.
    const r = Math.min(4, w / 2);
    const d = w ? `M${padL},${y} h${w - r} a${r},${r} 0 0 1 ${r},${r} v${barH - 2 * r} a${r},${r} 0 0 1 ${-r},${r} h${-(w - r)} z` : '';
    return `<path class="${cls}" d="${d}"/><text x="${padL + w + 6}" y="${y + barH - 2}">${num(v)}</text>`;
  };

  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="Views per video, YouTube and Instagram">
    ${ticks.map((v) => `<line class="gridline" x1="${x(v)}" x2="${x(v)}" y1="${top}" y2="${H - 20}"/>
      <text x="${x(v)}" y="${H - 4}" text-anchor="middle">${num(v)}</text>`).join('')}
    ${rows.map((p, i) => {
      const y0 = top + i * rowH;
      const title = p.title.length > 48 ? p.title.slice(0, 47) + '…' : p.title;
      return `<g data-i="${i}">
        <text x="${padL}" y="${y0 + 14}" style="fill:var(--text);font-weight:500">${esc(title)}</text>
        ${bar('bar-yt', y0 + 22, p.stats?.youtube?.views || 0)}
        ${bar('bar-ig', y0 + 22 + barH + gap, p.stats?.instagram?.views || 0)}
        <rect class="hit" x="0" y="${y0}" width="${W}" height="${rowH}"/>
      </g>`;
    }).join('')}
  </svg>`;

  const tip = $('#tip');
  el.querySelectorAll('g[data-i]').forEach((g) => {
    const p = rows[+g.dataset.i];
    g.addEventListener('mousemove', (e) => {
      const y = p.stats?.youtube || {}, ig = p.stats?.instagram || {};
      tip.innerHTML = `<div class="t">${esc(p.title)}</div>
        <div class="r"><span><i class="key yt"></i>YouTube views</span><b>${full.format(y.views || 0)}</b></div>
        <div class="r"><span>Likes · comments</span><b>${full.format(y.likes || 0)} · ${full.format(y.comments || 0)}</b></div>
        <div class="r" style="margin-top:4px"><span><i class="key ig"></i>Instagram views</span><b>${full.format(ig.views || 0)}</b></div>
        <div class="r"><span>Likes · comments</span><b>${full.format(ig.likes || 0)} · ${full.format(ig.comments || 0)}</b></div>`;
      tip.hidden = false;
      const tx = Math.min(e.clientX + 14, innerWidth - tip.offsetWidth - 8);
      tip.style.left = tx + 'px';
      tip.style.top = e.clientY + 14 + 'px';
    });
    g.addEventListener('mouseleave', () => (tip.hidden = true));
  });
}

function niceStep(max) {
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) || mag * 10;
}

// ---------------- studio ----------------
// Pick rendered Shorts (in order) → one long landscape video with chapters.
function openCompilation() {
  const ok = app.projects.filter((p) => p.base && p.kind !== 'compilation').sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const order = [];
  document.querySelector('.modal')?.remove();
  const m = document.createElement('div');
  m.className = 'modal';
  const draw = () => {
    m.innerHTML = `<div class="modal-box" style="width:min(620px,100%)">
      <div class="slots-head" style="margin-bottom:10px;flex-wrap:nowrap;align-items:flex-start"><div style="flex:1;min-width:0"><h2 style="margin:0">🎞 New compilation</h2>
        <span class="muted" style="font-size:12px">Tick videos in the order they should play. Long videos earn watch hours, which count toward monetization.</span></div>
        <button class="mini" data-close style="font-size:18px">×</button></div>
      ${ok.length < 2 ? `<div class="empty"><b>Not enough videos yet</b>Render at least 2 videos first.</div>` : ok.map((p) => {
        const n = order.indexOf(p.id);
        return `<label class="comp-row ${n > -1 ? 'on' : ''}"><input type="checkbox" data-pick="${p.id}" ${n > -1 ? 'checked' : ''}>
          <span class="comp-n">${n > -1 ? n + 1 : ''}</span><span style="flex:1;min-width:0">${esc(p.title)}</span><span class="muted">${dur(p.base.duration)}</span></label>`;
      }).join('')}
      <div class="row" style="justify-content:space-between;margin-top:14px">
        <span class="muted">${order.length} picked · ${dur(order.reduce((t, id) => t + (app.projects.find((p) => p.id === id)?.base?.duration || 0), 0))} total</span>
        <button class="btn primary" id="compMake" ${order.length < 2 ? 'disabled' : ''}>Create compilation</button>
      </div></div>`;
    m.querySelectorAll('[data-pick]').forEach((c) => (c.onchange = () => {
      const id = c.dataset.pick, k = order.indexOf(id);
      k > -1 ? order.splice(k, 1) : order.push(id);
      draw();
    }));
    m.querySelector('[data-close]').onclick = () => m.remove();
    const mk = m.querySelector('#compMake');
    if (mk) mk.onclick = async () => {
      mk.disabled = true; mk.textContent = 'Copying videos…';
      try { const p = await api('POST', '/api/compilations', { projectIds: order }); m.remove(); location.hash = 'project/' + p.id; }
      catch (e) { toast(e.message, true); mk.disabled = false; mk.textContent = 'Create compilation'; }
    };
  };
  m.addEventListener('pointerdown', (e) => e.target === m && m.remove());
  draw();
  document.body.appendChild(m);
}

async function newProject() {
  const p = await api('POST', '/api/projects', { title: 'Untitled video' });
  location.hash = 'project/' + p.id;
}

function renderStudio() {
  view.innerHTML = `
    <div class="head">
      <div><h1>Studio</h1><p class="sub">Each video = a set of Flow clips → merged, watermark removed → approved → published.</p></div>
      <div class="row" style="gap:8px"><button class="btn" id="compBtn" title="Stitch several Shorts into one long YouTube video">🎞 New compilation</button><button class="btn primary" id="newBtn">+ New video</button></div>
    </div>
    ${app.projects.length ? `<div class="projects">${app.projects.map((p) => {
      const clips = p.slots.filter(Boolean);
      const src = Object.values(p.outputs || {})[0]?.url || clips[0]?.url;
      return `<div class="card proj" data-id="${p.id}">
        <div class="thumb">${src ? `<img src="${thumbUrl(src, 0.5)}" alt="" loading="lazy">` : 'No clips yet'}</div>
        <div class="body">
          <div class="title">${esc(p.title)}</div>
          <div class="row" style="justify-content:space-between">${badge(p.status)}<span class="muted" style="font-size:12px">${p.kind === 'compilation' ? '🎞 compilation · ' : ''}${clips.length} clip${clips.length === 1 ? '' : 's'} · ${ago(p.updatedAt)}</span></div>
          ${p.schedule ? `<div class="muted" style="font-size:12px;margin-top:6px">🗓 ${new Date(p.schedule.at).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</div>` : ''}
        </div>
      </div>`;
    }).join('')}</div>`
    : `<div class="card empty"><b>No videos yet</b>Hit “New video”, drop in your Flow clips, and the app does the rest.</div>`}`;
  $('#newBtn').onclick = newProject;
  $('#compBtn').onclick = openCompilation;
  // Recycle bin: deleted videos stay restorable for 14 days.
  api('GET', '/api/trash').then((t) => {
    if (!t.length || !location.hash.startsWith('#studio')) return;
    const box = document.createElement('div');
    box.className = 'card';
    box.style.marginTop = '16px';
    box.innerHTML = `<h2>🗑 Recently deleted</h2><p class="muted" style="font-size:12px;margin:-6px 0 10px">Kept for 14 days, then removed for good.</p>
      ${t.map((x) => `<div class="q-row"><span style="flex:1;min-width:0">${esc(x.title)} <span class="muted" style="font-size:12px">· ${x.clips} clips · deleted ${ago(x.deletedAt)}</span></span><button class="btn sm" data-restore="${x.id}">Restore</button></div>`).join('')}`;
    view.appendChild(box);
    box.querySelectorAll('[data-restore]').forEach((b) => (b.onclick = async () => {
      try { await api('POST', `/api/trash/${b.dataset.restore}/restore`); toast('Restored'); route(); } catch (e) { toast(e.message, true); }
    }));
  }).catch(() => {});
  view.querySelectorAll('.proj').forEach((c) => (c.onclick = () => (location.hash = 'project/' + c.dataset.id)));
}

// ---------------- project editor ----------------
let P = null; // current project
const uploading = {}; // slot index -> pct

async function renderProject(id) {
  P = await api('GET', '/api/projects/' + id);
  const c = app.connections;
  view.innerHTML = `
    <div class="head">
      <div><a href="#studio" class="muted">← Studio</a><h1 id="hTitle" style="margin-top:4px">${esc(P.title)}</h1></div>
      <div id="hBadge">${badge(P.status)}</div>
    </div>
    <div class="editor">
      <div class="stack">
        <div class="card">
          <h2>Details</h2>
          <label class="f">Title <span class="muted" style="font-weight:400">(YouTube only)</span><input type="text" id="fTitle" maxlength="100" value="${esc(P.title)}"></label>
          <label class="f">Description <span class="muted" style="font-weight:400">(YouTube description + Instagram caption)</span><textarea id="fDesc" rows="5" placeholder="Instagram only gets this text plus your tags as hashtags">${esc(P.description)}</textarea></label>
          <label class="f">Tags / hashtags <span class="muted" style="font-weight:400">comma separated</span>
            <input type="text" id="fTags" value="${esc(P.tags.join(', '))}" placeholder="science, space, shorts"></label>
          <label class="f">YouTube visibility
            <select id="fPrivacy">${['public', 'unlisted', 'private'].map((v) => `<option ${P.privacy === v ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
          <div class="f" style="margin-bottom:0">Publish to
            <label class="check"><input type="checkbox" id="fYT" ${P.platforms.youtube ? 'checked' : ''}> YouTube ${c.youtube?.connected ? '' : '<span class="muted">(not connected)</span>'}</label>
            <label class="check"><input type="checkbox" id="fIG" ${P.platforms.instagram ? 'checked' : ''}> Instagram Reels ${c.instagram?.connected ? '' : '<span class="muted">(not connected)</span>'}</label>
          </div>
        </div>
        ${museProjectCard(P)}
        ${P.plan ? planCard() : ''}
        ${P.kind === 'compilation' ? `<div class="note">Compilation of ${P.slots.filter(Boolean).length} videos. It renders as a landscape 1920×1080 YouTube video with chapters in the description and the captions carried over.</div>` : ''}
        <button class="btn danger" id="delProj">Delete this video</button>
      </div>
      <div class="stack">
        <div class="card">
          <div class="slots-head">
            <div><h2 style="margin:0">Clips</h2><span class="muted" style="font-size:12px">Drag to reorder · drop several files at once to fill boxes in name order</span></div>
            <div class="row">
              <div class="stepper"><button id="slotMinus" title="Remove an empty box">−</button><span id="slotCount"></span><button id="slotPlus" title="Add a box">+</button></div>
              <button class="btn" id="bulkBtn">Add many…</button>
            </div>
          </div>
          <div class="slots" id="slots"></div>
          <input type="file" id="filePick" accept="video/*" multiple hidden>
          <input type="file" id="bulkPick" accept="video/*" multiple hidden>
        </div>
        <div class="card" id="wmCard"></div>
        <div class="card" id="capCard"></div>
        <div class="card" id="ctaCard"></div>
        <div class="card" id="pipeCard"></div>
      </div>
    </div>`;

  // details autosave
  const save = debounce(async () => {
    const tags = $('#fTags').value.split(',').map((t) => t.trim().replace(/^#/, '')).filter(Boolean);
    try {
      P = await api('PATCH', '/api/projects/' + P.id, {
        title: $('#fTitle').value.trim() || 'Untitled video',
        description: $('#fDesc').value,
        tags,
        privacy: $('#fPrivacy').value,
        platforms: { youtube: $('#fYT').checked, instagram: $('#fIG').checked },
      });
      $('#hTitle').textContent = P.title;
      renderPipeline();
      renderCtaPreviews();
    } catch (e) { toast(e.message, true); }
  }, 500);
  ['fTitle', 'fDesc', 'fTags'].forEach((i) => $('#' + i).addEventListener('input', save));
  ['fPrivacy', 'fYT', 'fIG'].forEach((i) => $('#' + i).addEventListener('change', save));

  $('#delProj').onclick = async (e) => {
    if (e.target.dataset.armed !== '1') {
      e.target.dataset.armed = '1';
      e.target.textContent = 'Click again to delete (kept 14 days in Recently deleted)';
      setTimeout(() => { e.target.dataset.armed = ''; e.target.textContent = 'Delete this video'; }, 3000);
      return;
    }
    await api('DELETE', '/api/projects/' + P.id);
    location.hash = 'studio';
  };

  $('#slotPlus').onclick = () => setSlots([...ids(), null]);
  $('#slotMinus').onclick = () => {
    const s = ids();
    const lastEmpty = s.lastIndexOf(null);
    if (s.length <= 1) return;
    if (lastEmpty === -1) return toast('All boxes have clips — remove a clip first (× on the clip)', true);
    s.splice(lastEmpty, 1);
    setSlots(s);
  };
  $('#bulkBtn').onclick = () => $('#bulkPick').click();
  $('#bulkPick').onchange = (e) => { bulkUpload([...e.target.files]); e.target.value = ''; };
  $('#filePick').onchange = (e) => {
    const files = [...e.target.files];
    // Pick one clip for this box, or several at once: they fill this box and the ones after it, in name order.
    if (files.length === 1) uploadToSlot(+e.target.dataset.slot, files[0]);
    else if (files.length > 1) bulkUpload(files, +e.target.dataset.slot);
    e.target.value = '';
  };

  view.querySelectorAll('[data-pcopy]').forEach((b) => (b.onclick = () => {
    const k = b.dataset.pcopy;
    const clips = P.plan.clips;
    const text = k === 'all' ? clips.map((c, n) => `CLIP ${n + 1}\n${c.prompt}`).join('\n\n') : clips[+k].prompt;
    navigator.clipboard.writeText(text).then(() => toast(k === 'all' ? 'All prompts copied' : `Clip ${+k + 1} prompt copied. Paste it into Flow.`), () => toast('Couldn’t copy', true));
  }));

  bindMuseCard();
  renderSlots();
  renderWatermark();
  renderCaptions();
  renderCta();
  renderPipeline();
  poll();
}

const ids = () => P.slots.map((c) => c?.id || null);

function planCard() {
  const pl = P.plan;
  return `<div class="card">
    <div class="row" style="justify-content:space-between;margin-bottom:6px"><h2 style="margin:0">📝 Script & Flow prompts</h2><button class="btn sm" data-pcopy="all">Copy all</button></div>
    <p class="muted" style="font-size:12px;margin:0 0 10px">Make each clip in Google Flow with its prompt, then drop the clips into the boxes in order. Captions use these exact lines: click “Time it to the speech” after adding the clips.</p>
    ${pl.onScreenHook ? `<div class="facts" style="margin-bottom:8px"><span>First-second text <b>${esc(pl.onScreenHook.toUpperCase())}</b></span></div>` : ''}
    ${pl.clips.map((c, k) => `<div class="pclip">
      <div class="row" style="justify-content:space-between;gap:8px"><b>Clip ${k + 1}</b><button class="btn sm" data-pcopy="${k}">Copy prompt</button></div>
      <div style="font-size:13px;margin-top:4px">“${esc(c.line)}”</div>
    </div>`).join('')}
    ${pl.factCheck ? `<p class="muted" style="font-size:11px;margin:8px 0 0">✔ ${esc(pl.factCheck)}</p>` : ''}
  </div>`;
}

async function setSlots(next) {
  try {
    P = await api('PATCH', '/api/projects/' + P.id, { slots: next });
    renderSlots();
    renderPipeline();
    if (!$('#wmVideo') || $('#wmVideo').dataset.src !== (P.slots.find(Boolean)?.url || '')) renderWatermark();
  } catch (e) { toast(e.message, true); }
}

function renderSlots() {
  const el = $('#slots');
  const n = P.slots.length;
  const filled = P.slots.filter(Boolean).length;
  $('#slotCount').textContent = `${filled}/${n} boxes`;
  el.innerHTML =
    P.slots.map((c, i) => {
      const up = uploading[i];
      if (!c) {
        return `<div class="slot" data-i="${i}">
          <span class="num">${i + 1}</span>
          <div class="drop" data-pick="${i}">${up != null
            ? `<div style="width:100%"><div class="progress"><div style="width:${up}%"></div></div><div style="margin-top:6px">Uploading ${up}%</div></div>`
            : `<div><span class="plus">+</span>Drop clip ${i + 1}<br><span class="muted">or click to pick one or more</span></div>`}</div>
          <div class="meta"><span class="name muted">Empty</span>
            ${n > 1 ? `<button class="mini" data-rmbox="${i}" title="Remove this box">🗑</button>` : ''}</div>
        </div>`;
      }
      return `<div class="slot filled" data-i="${i}" draggable="true">
        <span class="num">${i + 1}</span>
        <button class="x" data-rmclip="${i}" title="Remove clip (keep box)">×</button>
        <div class="clip-pic" data-play="${i}"><img src="${thumbUrl(c.url, c.trim ? c.trim.start + 0.05 : 0.3)}" alt="" draggable="false" loading="lazy"></div>
        ${c.trim || c.hide ? `<span class="trim-tag">${c.trim ? `<span title="Only ${secs(c.trim.start)} → ${secs(c.trim.end)} goes into the video">✂ ${(c.trim.end - c.trim.start).toFixed(1)}s</span>` : ''}${c.trim && c.hide ? ' · ' : ''}${c.hide ? '<span title="Text in this clip is blurred out">🧽 text hidden</span>' : ''}</span>` : ''}
        ${up != null ? `<div class="up"><div class="progress"><div style="width:${up}%"></div></div></div>` : ''}
        <div class="meta">
          <button class="mini" data-move="${i}:-1" title="Move left" ${i === 0 ? 'disabled' : ''}>‹</button>
          <span class="name" title="${esc(c.name)}">${esc(c.name)}</span>
          <span class="muted" style="font-size:11px">${c.duration ? dur(c.trim ? c.trim.end - c.trim.start : c.duration) : ''}</span>
          <button class="mini" data-trim="${i}" title="Edit: cut this clip or hide text Flow put in it">✂</button>
          <button class="mini" data-move="${i}:1" title="Move right" ${i === n - 1 ? 'disabled' : ''}>›</button>
          <button class="mini" data-rmbox="${i}" title="Remove clip and box">🗑</button>
        </div>
      </div>`;
    }).join('') +
    `<div class="slot add" id="addSlot" title="Add another box"><div><span class="plus">+</span>Add box</div></div>`;

  // Hover a box to preview it. The video exists only while hovering, so the page stays light.
  el.querySelectorAll('[data-play]').forEach((box) => {
    const c = P.slots[+box.dataset.play];
    let v = null;
    box.addEventListener('mouseenter', () => {
      v = document.createElement('video');
      Object.assign(v, { muted: true, playsInline: true, loop: !c.trim, preload: 'auto' });
      v.src = c.url + (c.trim ? `#t=${c.trim.start}` : '');
      // only the part that is kept
      v.addEventListener('timeupdate', () => { if (c.trim && v.currentTime >= c.trim.end) v.currentTime = c.trim.start; });
      v.addEventListener('playing', () => v.classList.add('on'));
      box.appendChild(v);
      v.play().catch(() => {});
    });
    box.addEventListener('mouseleave', () => { if (v) { v.pause(); v.removeAttribute('src'); v.load(); v.remove(); v = null; } });
  });
  el.querySelectorAll('[data-trim]').forEach((b) => (b.onclick = () => openTrim(+b.dataset.trim)));
  $('#addSlot').onclick = () => setSlots([...ids(), null]);
  el.querySelectorAll('[data-pick]').forEach((d) => (d.onclick = () => {
    if (uploading[d.dataset.pick] != null) return;
    const fp = $('#filePick');
    fp.dataset.slot = d.dataset.pick;
    fp.click();
  }));
  el.querySelectorAll('[data-rmclip]').forEach((b) => (b.onclick = () => { const s = ids(); s[+b.dataset.rmclip] = null; setSlots(s); }));
  el.querySelectorAll('[data-rmbox]').forEach((b) => (b.onclick = () => { const s = ids(); s.splice(+b.dataset.rmbox, 1); setSlots(s); }));
  el.querySelectorAll('[data-move]').forEach((b) => (b.onclick = () => {
    const [i, d] = b.dataset.move.split(':').map(Number);
    const s = ids();
    [s[i], s[i + d]] = [s[i + d], s[i]];
    setSlots(s);
  }));

  // drag & drop: reorder clips between boxes, or drop files from the desktop
  el.querySelectorAll('.slot[data-i]').forEach((slot) => {
    const i = +slot.dataset.i;
    slot.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/slot', String(i)); slot.classList.add('dragging'); });
    slot.addEventListener('dragend', () => slot.classList.remove('dragging'));
    slot.addEventListener('dragover', (e) => { e.preventDefault(); slot.classList.add('over'); });
    slot.addEventListener('dragleave', () => slot.classList.remove('over'));
    slot.addEventListener('drop', (e) => {
      e.preventDefault();
      slot.classList.remove('over');
      const from = e.dataTransfer.getData('text/slot');
      if (from !== '') {
        const s = ids();
        const f = +from;
        if (f === i) return;
        [s[f], s[i]] = [s[i], s[f]];
        return setSlots(s);
      }
      const files = [...e.dataTransfer.files].filter((f) => f.type.startsWith('video/') || /\.(mp4|mov|webm|mkv)$/i.test(f.name));
      if (files.length === 1) uploadToSlot(i, files[0]);
      else if (files.length > 1) bulkUpload(files);
    });
  });
  const add = $('#addSlot');
  add.addEventListener('dragover', (e) => { e.preventDefault(); add.classList.add('over'); });
  add.addEventListener('dragleave', () => add.classList.remove('over'));
  add.addEventListener('drop', (e) => {
    e.preventDefault();
    add.classList.remove('over');
    const files = [...e.dataTransfer.files];
    if (files.length) bulkUpload(files);
  });
}

const thumbUrl = (src, t = 0.3) => `/api/thumb?f=${encodeURIComponent(src.split(/[?#]/)[0])}&t=${(+t).toFixed(2)}`;

// ---------------- clip trimmer ----------------
const secs = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;

function openTrim(i) {
  const c = P.slots[i];
  if (!c) return;
  document.querySelector('.modal')?.remove();
  const m = document.createElement('div');
  m.className = 'modal';
  m.innerHTML = `
    <div class="modal-box" role="dialog" aria-modal="true" aria-label="Edit clip ${i + 1}">
      <div class="slots-head" style="margin-bottom:10px">
        <div><h2 style="margin:0">Edit clip ${i + 1}</h2><span class="muted" style="font-size:12px">${esc(c.name)}</span></div>
        <button class="mini" data-close title="Close (Esc)" style="font-size:18px">×</button>
      </div>
      <div class="trim-stage"><div class="trim-vwrap">
        <video id="trV" src="${esc(c.url)}" preload="auto" playsinline></video>
        <div class="hide-box" id="hdBox" hidden title="Drag over the text. Drag the corner to resize."><span class="hide-rs"></span></div>
      </div></div>
      <div class="trim-bar" id="trBar">
        <div class="trim-film" id="trFilm"></div>
        <div class="trim-shade" id="trShadeL"></div><div class="trim-shade" id="trShadeR"></div>
        <div class="trim-sel" id="trSel"></div>
        <div class="trim-h" id="trHS" data-h="start" title="Drag to set where the clip starts"></div>
        <div class="trim-h" id="trHE" data-h="end" title="Drag to set where the clip ends"></div>
        <div class="trim-head" id="trHead"></div>
      </div>
      <div class="trim-read">
        <label>Start <input type="number" id="trS" step="0.1" min="0"></label>
        <span class="muted" id="trNow"></span>
        <label>End <input type="number" id="trE" step="0.1" min="0"></label>
      </div>
      <div class="trim-keep" id="trKeep"></div>
      <div class="hide-sec">
        <label class="check"><input type="checkbox" id="hdOn"> 🧽 Hide text that Flow burned into this clip</label>
        <div id="hdCtl" hidden>
          <div class="muted" style="font-size:12px;margin:6px 0 8px">Drag the box over the text (the corner resizes). It gets blurred out like the watermark, only between these times:</div>
          <div class="row" style="gap:8px;flex-wrap:wrap;font-size:13px">
            From <input type="number" id="hdS" step="0.1" min="0" style="width:72px"> <button class="btn" id="hdSetS">From here</button>
            to <input type="number" id="hdE" step="0.1" min="0" style="width:72px"> <button class="btn" id="hdSetE">Until here</button>
            <button class="btn" id="hdAll">Whole clip</button>
          </div>
        </div>
      </div>
      <div class="row" style="justify-content:space-between;margin-top:14px;flex-wrap:wrap;gap:8px">
        <div class="row" style="gap:8px;flex-wrap:wrap">
          <button class="btn" id="trSetS" title="Shortcut: I">⇤ Start here</button>
          <button class="btn" id="trPlay" title="Shortcut: Space">▶ Play the cut</button>
          <button class="btn" id="trSetE" title="Shortcut: O">End here ⇥</button>
        </div>
        <div class="row" style="gap:8px">
          <button class="btn" id="trReset">Use whole clip</button>
          <button class="btn primary" id="trSave">Save cut</button>
        </div>
      </div>
      <div class="muted" style="font-size:11px;margin-top:10px">Keys: Space play · I / O set start / end · ← → step one frame (hold Shift for 1 s) · Esc close</div>
    </div>`;
  document.body.appendChild(m);

  const v = $('#trV', m);
  const bar = $('#trBar', m);
  let D = c.duration || 0;
  let S = c.trim?.start || 0;
  let E = c.trim?.end || 0;
  let playingCut = false;
  let raf = 0;
  // Box over burned-in text, in % of the frame, plus the time it's on screen (clip seconds).
  const hb = c.hide?.[0] ? { ...c.hide[0] } : { x: 22, y: 67.5, w: 56, h: 7.5, start: 0, end: null };
  $('#hdOn', m).checked = Boolean(c.hide?.length);

  const pct = (t) => (D ? (t / D) * 100 : 0);
  const draw = () => {
    if (!D) return;
    $('#trSel', m).style.cssText = `left:${pct(S)}%;width:${pct(E - S)}%`;
    $('#trShadeL', m).style.cssText = `left:0;width:${pct(S)}%`;
    $('#trShadeR', m).style.cssText = `left:${pct(E)}%;right:0`;
    $('#trHS', m).style.left = pct(S) + '%';
    $('#trHE', m).style.left = pct(E) + '%';
    $('#trHead', m).style.left = pct(v.currentTime) + '%';
    if (document.activeElement !== $('#trS', m)) $('#trS', m).value = S.toFixed(1);
    if (document.activeElement !== $('#trE', m)) $('#trE', m).value = E.toFixed(1);
    $('#trNow', m).textContent = secs(v.currentTime);
    const cutS = S, cutE = D - E;
    const parts = [cutS > 0.05 && `${cutS.toFixed(1)}s from the start`, cutE > 0.05 && `${cutE.toFixed(1)}s from the end`].filter(Boolean);
    $('#trKeep', m).innerHTML = `Keeps <b>${(E - S).toFixed(1)}s</b> of ${D.toFixed(1)}s <span class="muted">· ${parts.length ? 'cutting ' + parts.join(' and ') : 'nothing cut yet'}</span>`;
    const on = $('#hdOn', m).checked;
    $('#hdCtl', m).hidden = !on;
    const box = $('#hdBox', m);
    box.hidden = !on;
    if (on) {
      if (hb.end == null || hb.end > D) hb.end = D;
      box.style.cssText = `left:${hb.x}%;top:${hb.y}%;width:${hb.w}%;height:${hb.h}%`;
      box.classList.toggle('live', v.currentTime >= hb.start && v.currentTime <= hb.end);
      if (document.activeElement !== $('#hdS', m)) $('#hdS', m).value = hb.start.toFixed(1);
      if (document.activeElement !== $('#hdE', m)) $('#hdE', m).value = hb.end.toFixed(1);
    }
  };
  const tick = () => {
    if (playingCut && v.currentTime >= E) { v.pause(); v.currentTime = E; playingCut = false; }
    draw();
    raf = requestAnimationFrame(tick);
  };
  const setS = (t) => { S = Math.max(0, Math.min(t, E - 0.3)); draw(); };
  const setE = (t) => { E = Math.min(D, Math.max(t, S + 0.3)); draw(); };
  const seek = (t) => { v.currentTime = Math.max(0, Math.min(D, t)); draw(); };

  v.addEventListener('loadedmetadata', () => {
    D = v.duration;
    if (!E || E > D) E = D;
    S = Math.max(0, Math.min(S, E - 0.3));
    v.currentTime = S;
    draw();
    filmstrip(c.url, $('#trFilm', m), D).catch(() => {});
  });
  v.addEventListener('play', () => ($('#trPlay', m).textContent = '❚❚ Pause'));
  v.addEventListener('pause', () => ($('#trPlay', m).textContent = '▶ Play the cut'));

  const togglePlay = () => {
    if (!v.paused) return v.pause();
    if (v.currentTime < S || v.currentTime >= E - 0.05) v.currentTime = S;
    playingCut = true;
    v.play().catch(() => {});
  };
  v.onclick = togglePlay;
  raf = requestAnimationFrame(tick);

  // Drag a yellow handle to move the cut, or click / drag anywhere else on the bar to move the playhead.
  const timeAt = (x) => { const r = bar.getBoundingClientRect(); return Math.max(0, Math.min(1, (x - r.left) / r.width)) * D; };
  bar.addEventListener('pointerdown', (e) => {
    if (!D) return;
    e.preventDefault();
    v.pause();
    const h = e.target.dataset.h;
    bar.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const t = timeAt(ev.clientX);
      if (h === 'start') { setS(t); seek(S); } else if (h === 'end') { setE(t); seek(E); } else seek(t);
    };
    move(e);
    bar.onpointermove = move;
    bar.onpointerup = () => { bar.onpointermove = bar.onpointerup = null; };
  });

  // hide-text box: drag to move, corner to resize
  const boxEl = $('#hdBox', m);
  boxEl.addEventListener('pointerdown', (e) => {
    e.preventDefault(); e.stopPropagation();
    v.pause();
    const r = v.getBoundingClientRect();
    const resize = e.target.classList.contains('hide-rs');
    const o = { ...hb, cx: e.clientX, cy: e.clientY };
    boxEl.setPointerCapture(e.pointerId);
    boxEl.onpointermove = (ev) => {
      const dx = ((ev.clientX - o.cx) / r.width) * 100, dy = ((ev.clientY - o.cy) / r.height) * 100;
      if (resize) { hb.w = Math.max(3, Math.min(100 - hb.x, o.w + dx)); hb.h = Math.max(2, Math.min(100 - hb.y, o.h + dy)); }
      else { hb.x = Math.max(0, Math.min(100 - hb.w, o.x + dx)); hb.y = Math.max(0, Math.min(100 - hb.h, o.y + dy)); }
      draw();
    };
    boxEl.onpointerup = () => { boxEl.onpointermove = boxEl.onpointerup = null; };
  });
  $('#hdOn', m).onchange = draw;
  $('#hdS', m).onchange = (e) => { hb.start = Math.max(0, Math.min(+e.target.value || 0, hb.end - 0.1)); draw(); };
  $('#hdE', m).onchange = (e) => { hb.end = Math.min(D, Math.max(+e.target.value || D, hb.start + 0.1)); draw(); };
  $('#hdSetS', m).onclick = () => { hb.start = Math.min(v.currentTime, hb.end - 0.1); draw(); };
  $('#hdSetE', m).onclick = () => { hb.end = Math.max(v.currentTime, hb.start + 0.1); draw(); };
  $('#hdAll', m).onclick = () => { hb.start = 0; hb.end = D; draw(); };

  $('#trS', m).onchange = (e) => { setS(+e.target.value || 0); seek(S); };
  $('#trE', m).onchange = (e) => { setE(+e.target.value || D); seek(E); };
  $('#trSetS', m).onclick = () => setS(v.currentTime);
  $('#trSetE', m).onclick = () => setE(v.currentTime);
  $('#trPlay', m).onclick = togglePlay;
  $('#trReset', m).onclick = () => { S = 0; E = D; draw(); };

  const keys = (e) => {
    if (e.target.tagName === 'INPUT') return;
    const step = e.shiftKey ? 1 : 1 / 30;
    if (e.key === 'Escape') close();
    else if (e.key === ' ') { e.preventDefault(); togglePlay(); }
    else if (e.key === 'i' || e.key === 'I') setS(v.currentTime);
    else if (e.key === 'o' || e.key === 'O') setE(v.currentTime);
    else if (e.key === 'ArrowLeft') { e.preventDefault(); v.pause(); seek(v.currentTime - step); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); v.pause(); seek(v.currentTime + step); }
  };
  const close = () => { cancelAnimationFrame(raf); v.pause(); document.removeEventListener('keydown', keys); m.remove(); };
  document.addEventListener('keydown', keys);
  m.addEventListener('pointerdown', (e) => e.target === m && close());
  $('[data-close]', m).onclick = close;

  $('#trSave', m).onclick = async () => {
    const btn = $('#trSave', m);
    btn.disabled = true;
    try {
      const hide = $('#hdOn', m).checked ? [{ x: hb.x, y: hb.y, w: hb.w, h: hb.h, start: hb.start, end: hb.end }] : [];
      P = await api('PUT', `/api/projects/${P.id}/clips/${c.id}/trim`, { start: S, end: E, hide });
      close();
      const t = P.slots[i]?.trim;
      toast((t ? `Clip ${i + 1} cut to ${(t.end - t.start).toFixed(1)}s` : `Clip ${i + 1} uses the whole clip`) + (P.slots[i]?.hide ? ', text hidden' : '') + '. Render again to see it.');
      renderSlots();
      renderCaptions();
      renderPipeline();
    } catch (e) { btn.disabled = false; toast(e.message, true); }
  };
}

// Little thumbnails along the trim bar so you can see where the scene changes.
async function filmstrip(url, el, D) {
  const n = 10;
  const v = document.createElement('video');
  v.muted = true; v.preload = 'auto'; v.src = url;
  await new Promise((r, j) => { v.addEventListener('loadeddata', r, { once: true }); v.addEventListener('error', j, { once: true }); });
  const h = 56, w = Math.round(h * (v.videoWidth / v.videoHeight || 16 / 9));
  for (let k = 0; k < n && el.isConnected; k++) {
    v.currentTime = Math.min(D - 0.05, (D * (k + 0.5)) / n);
    await new Promise((r) => v.addEventListener('seeked', r, { once: true }));
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    cv.getContext('2d').drawImage(v, 0, 0, w, h);
    el.appendChild(cv);
  }
  v.removeAttribute('src'); v.load();
}

function xhrUpload(url, form, onPct) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', url);
    x.upload.onprogress = (e) => e.lengthComputable && onPct(Math.round((e.loaded / e.total) * 100));
    x.onload = () => {
      const j = JSON.parse(x.responseText || '{}');
      x.status < 300 ? resolve(j) : reject(new Error(j.error || 'Upload failed'));
    };
    x.onerror = () => reject(new Error('Upload failed — is the server running?'));
    x.send(form);
  });
}

async function uploadToSlot(i, file) {
  const fd = new FormData();
  fd.append('clip', file);
  uploading[i] = 0;
  renderSlots();
  try {
    P = await xhrUpload(`/api/projects/${P.id}/slots/${i}`, fd, (pct) => { uploading[i] = pct; renderSlotProgress(i, pct); });
  } catch (e) { toast(e.message, true); }
  delete uploading[i];
  renderSlots();
  renderPipeline();
  if (!$('#wmVideo')) renderWatermark();
}

async function bulkUpload(files, at = null) {
  if (!files.length) return;
  const fd = new FormData();
  files.forEach((f) => fd.append('clips', f));
  // show progress on the boxes that will receive files
  const s = ids();
  const targets = [];
  if (at != null) {
    for (let k = at; k < s.length && targets.length < files.length && !s[k]; k++) targets.push(k);
  } else {
    s.forEach((c, i) => !c && targets.length < files.length && targets.push(i));
    while (targets.length < files.length) targets.push(s.length + targets.length - s.filter((c) => !c).length);
  }
  const shown = targets.filter((i) => i < s.length);
  shown.forEach((i) => (uploading[i] = 0));
  renderSlots();
  toast(`Uploading ${files.length} clips…`);
  try {
    P = await xhrUpload(`/api/projects/${P.id}/clips${at != null ? '?at=' + at : ''}`, fd, (pct) => shown.forEach((i) => { uploading[i] = pct; renderSlotProgress(i, pct); }));
    toast(`${files.length} clips added`);
  } catch (e) { toast(e.message, true); }
  shown.forEach((i) => delete uploading[i]);
  renderSlots();
  renderPipeline();
  if (!$('#wmVideo')) renderWatermark();
}

function renderSlotProgress(i, pct) {
  const slot = $(`#slots .slot[data-i="${i}"]`);
  const bar = slot?.querySelector('.progress > div');
  if (bar) bar.style.width = pct + '%';
  const label = slot?.querySelector('.drop div > div:last-child');
  if (label) label.textContent = `Uploading ${pct}%`;
}

// ---------------- watermark ----------------
function renderWatermark() {
  const card = $('#wmCard');
  const first = P.slots.find(Boolean);
  const wm = P.watermark;
  card.innerHTML = `
    <div class="slots-head">
      <div><h2 style="margin:0">Watermark removal</h2><span class="muted" style="font-size:12px">Drag the red box over the Flow watermark. Drag the corner to resize. Applied to every clip.</span></div>
      <div class="seg" id="wmMethod">
        <button data-m="delogo" class="${wm.method === 'delogo' ? 'on' : ''}">Blur out</button>
        <button data-m="crop" class="${wm.method === 'crop' ? 'on' : ''}">Crop edges</button>
        <button data-m="none" class="${wm.method === 'none' ? 'on' : ''}">Off</button>
      </div>
    </div>
    ${first ? `<div class="wm-stage" id="wmStage">
        <div class="wm-frame" id="wmFrame">
          <video id="wmVideo" data-src="${esc(first.url)}" src="${esc(first.url)}#t=1" muted preload="metadata" playsinline style="width:100%;height:100%"></video>
          ${wm.method === 'none' ? '' : `<div class="wm-box" id="wmBox"><span id="wmLabel"></span><div class="h"></div></div>`}
        </div>
      </div>
      <div class="row" style="margin-bottom:10px"><span class="muted" style="font-size:12px">Scrub</span><input type="range" id="wmScrub" min="0" max="1000" value="0" style="flex:1"><span class="muted" style="font-size:12px;min-width:34px" id="wmTime">0:00</span></div>
      <div class="row" style="justify-content:space-between">
        <span class="muted" style="font-size:12px">${wm.method === 'crop'
          ? 'Crop trims the right and bottom edges by the box size, then scales back up (a slight zoom, no blur).'
          : wm.method === 'delogo' ? 'Blur out fills the box using surrounding pixels. Keep the box tight around the watermark.' : 'Clips are merged as they are.'}</span>
        <button class="btn sm" id="wmReset">Reset to bottom-right</button>
      </div>`
    : `<div class="empty" style="padding:24px">Add a clip to position the watermark box.</div>`}`;

  card.querySelectorAll('#wmMethod button').forEach((b) => (b.onclick = () => saveWatermark({ ...P.watermark, method: b.dataset.m }, true)));
  if (!first) return;
  $('#wmReset').onclick = () => saveWatermark({ method: P.watermark.method, x: 78.5, y: 87.5, w: 14.4, h: 9.5 }, true);

  const v = $('#wmVideo'), frame = $('#wmFrame'), stage = $('#wmStage');
  const fit = () => {
    if (!v.videoWidth) return;
    const ar = v.videoWidth / v.videoHeight;
    const maxW = stage.clientWidth, maxH = 420;
    const w = Math.min(maxW, maxH * ar);
    frame.style.width = w + 'px';
    frame.style.height = w / ar + 'px';
    frame.style.left = (maxW - w) / 2 + 'px';
    stage.style.height = w / ar + 'px';
  };
  v.addEventListener('loadedmetadata', fit);
  $('#wmScrub').oninput = (e) => {
    if (!v.duration) return;
    v.currentTime = (e.target.value / 1000) * v.duration;
    $('#wmTime').textContent = dur(v.currentTime);
  };
  new ResizeObserver(fit).observe(stage);

  const box = $('#wmBox');
  if (!box) return;
  let cur = { ...P.watermark };
  const clampBox = () => {
    cur.w = Math.min(Math.max(cur.w, 2), 60);
    cur.h = Math.min(Math.max(cur.h, 2), 60);
    if (cur.method === 'crop') { cur.x = 100 - cur.w; cur.y = 100 - cur.h; }
    cur.x = Math.min(Math.max(cur.x, 0), 100 - cur.w);
    cur.y = Math.min(Math.max(cur.y, 0), 100 - cur.h);
  };
  const paint = () => {
    clampBox();
    Object.assign(box.style, { left: cur.x + '%', top: cur.y + '%', width: cur.w + '%', height: cur.h + '%' });
    $('#wmLabel').textContent = `${cur.w.toFixed(0)}% × ${cur.h.toFixed(0)}%`;
  };
  paint();
  box.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const resize = e.target.classList.contains('h');
    const r = frame.getBoundingClientRect();
    const sx = e.clientX, sy = e.clientY, start = { ...cur };
    box.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const dx = ((ev.clientX - sx) / r.width) * 100;
      const dy = ((ev.clientY - sy) / r.height) * 100;
      if (resize || cur.method === 'crop') {
        // in crop mode the box is pinned to the corner, so dragging resizes it
        const sign = cur.method === 'crop' && !resize ? -1 : 1;
        cur.w = start.w + sign * dx;
        cur.h = start.h + sign * dy;
      } else {
        cur.x = start.x + dx;
        cur.y = start.y + dy;
      }
      paint();
    };
    const up = () => {
      box.removeEventListener('pointermove', move);
      box.removeEventListener('pointerup', up);
      const round = (n) => Math.round(n * 10) / 10;
      saveWatermark({ ...cur, x: round(cur.x), y: round(cur.y), w: round(cur.w), h: round(cur.h) });
    };
    box.addEventListener('pointermove', move);
    box.addEventListener('pointerup', up);
  });
}

async function saveWatermark(wm, rerender = false) {
  if (wm.method === 'crop') { wm.x = 100 - wm.w; wm.y = 100 - wm.h; }
  try {
    P = await api('PATCH', '/api/projects/' + P.id, { watermark: wm });
    if (rerender) renderWatermark();
    renderPipeline();
  } catch (e) { toast(e.message, true); }
}

// ---------------- captions ----------------
const CAP_DEFAULTS = { enabled: false, mode: 'auto', style: 'pop', size: 'm', position: 'lower', uppercase: true, items: [], script: '' };
const CAP_SIZE = { s: 0.056, m: 0.068, l: 0.084 };
const capClean = (w) => w.replace(/\*/g, '');
const fmtT = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
const parseT = (s) => {
  const m = String(s).trim().match(/^(?:(\d+):)?(\d+(?:\.\d+)?)$/);
  return m ? (+m[1] || 0) * 60 + +m[2] : NaN;
};
let capRaf = null;

const cap = () => ({ ...CAP_DEFAULTS, ...P.captions });

async function saveCaptions(patch, rerender = true) {
  P.captions = { ...cap(), ...patch };
  try {
    P = await api('PATCH', '/api/projects/' + P.id, { captions: P.captions });
    if (rerender) renderCaptions();
    renderPipeline();
  } catch (e) { toast(e.message, true); }
}
const saveCaptionsSoon = debounce(() => saveCaptions({}, false), 700);

function renderCaptions() {
  const card = $('#capCard');
  if (!card) return;
  cancelAnimationFrame(capRaf);
  const c = cap();
  const job = P.captionJob || {};
  const busy = job.state === 'running';
  const groqOn = app.connections.groq?.connected;
  const baseUrl = P.base && !P.baseStale ? `/media/renders/${P.id}/base.mp4` : null;
  const engineNote = {
    groq: 'Written in Hinglish by AI (Groq), timed word by word.',
    'local-english': 'Written offline, so these are in English. Add a free Groq key on the Login page for Hinglish, or switch to “I’ll write them”.',
    'script-words': 'Your script, matched word by word to the speech.',
    'script-timed': 'Your script, timed to the speech in the video.',
    'script-even': 'No speech found, so your script is spread evenly across the video.',
  }[c.engine];

  card.innerHTML = `
    <div class="slots-head">
      <div><h2 style="margin:0">Captions</h2>
        <span class="muted" style="font-size:12px">Short punchy lines, 1 to 4 words at a time, with the spoken word highlighted. They sit above where Reels and Shorts draw their own text.</span></div>
      <label class="check"><input type="checkbox" id="capOn" ${c.enabled ? 'checked' : ''}> On</label>
    </div>
    ${c.enabled ? `
      <div class="seg" id="capMode" style="margin-bottom:14px">
        <button data-m="auto" class="${c.mode === 'auto' ? 'on' : ''}">✨ Make them for me</button>
        <button data-m="script" class="${c.mode === 'script' ? 'on' : ''}">✍️ I'll write them</button>
      </div>
      ${c.mode === 'auto' ? `
        <div class="row" style="justify-content:space-between;margin-bottom:14px">
          <span class="muted" style="font-size:13px;max-width:560px">${groqOn
            ? 'Listens to the video and writes Hinglish captions in Roman script, the way people type on Instagram.'
            : 'No Groq key yet, so this runs offline and writes <b>English</b> captions. For Hinglish, add a free key on the <a href="#settings">Login</a> page (about 2 minutes) or use “I’ll write them”.'}</span>
          <button class="btn primary" id="capGen" ${busy ? 'disabled' : ''}>${c.items.length ? 'Regenerate captions' : 'Generate captions'}</button>
        </div>` : `
        <label class="f">Your script <span class="muted" style="font-weight:400">(paste the lines you gave Flow, in Hinglish. A new line starts a new caption. Wrap a word in *stars* to make it pop.)</span>
          <textarea id="capScript" rows="5" placeholder="Bro, tumhari voice tumhe itni buri kyun lagti hai?&#10;Actually yeh tumhari *galti* nahi hai…">${esc(c.script)}</textarea></label>
        <div class="row" style="justify-content:space-between;margin:-4px 0 14px">
          <span class="muted" style="font-size:12px">The app listens for when words are spoken and times your lines to match.</span>
          <button class="btn primary" id="capGen" ${busy ? 'disabled' : ''}>Time it to the speech</button>
        </div>`}
      ${P.captionsOutdated && c.items.length && !busy ? `<div class="err" style="margin-bottom:14px">⚠ You changed or cut the clips after these captions were made, so their timing may be off. Click <b>${c.mode === 'auto' ? 'Regenerate captions' : 'Time it to the speech'}</b> to re-time them.</div>` : ''}
      ${busy ? `<div class="note" style="margin-bottom:14px"><span class="spin"></span> ${esc(job.phase || 'Working…')}</div>` : ''}
      ${job.state === 'error' ? `<div class="err">${esc(job.error)}</div>` : ''}
      <div class="cap-controls">
        <div class="f">Style<div class="seg" id="capStyle">${[['pop', 'Pop'], ['box', 'Box'], ['clean', 'Clean']].map(([k, l]) => `<button data-v="${k}" class="${c.style === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>
        <div class="f">Size<div class="seg" id="capSize">${[['s', 'S'], ['m', 'M'], ['l', 'L']].map(([k, l]) => `<button data-v="${k}" class="${c.size === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>
        <div class="f">Position<div class="seg" id="capPos">${[['lower', 'Lower'], ['middle', 'Middle'], ['top', 'Top']].map(([k, l]) => `<button data-v="${k}" class="${c.position === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>
        <label class="check" style="align-self:end;margin-bottom:22px"><input type="checkbox" id="capUpper" ${c.uppercase ? 'checked' : ''} ${c.style === 'clean' ? 'disabled' : ''}> ALL CAPS</label>
      </div>
      ${c.items.length ? `
        <div class="cap-edit">
          <div>
            ${baseUrl ? `<div class="cap-stage" id="capStage"><div class="cap-frame" id="capFrame">
                <video id="capVideo" src="${esc(baseUrl)}" controls playsinline preload="metadata"></video>
                <div class="cap-overlay"><div id="capLine" class="cap-line"></div></div>
              </div></div>
              <p class="muted" style="font-size:12px;margin:6px 0 0">Live preview, close to the final look. Edits show up instantly.</p>`
            : `<div class="empty" style="padding:24px">Clips changed. Merge again to preview the captions.</div>`}
          </div>
          <div>
            <div class="row" style="justify-content:space-between;margin-bottom:8px">
              <b style="font-size:13px">${c.items.length} captions</b>
              <span class="muted" style="font-size:12px">${esc(engineNote || '')}</span>
            </div>
            <div class="cap-list" id="capList">
              ${c.items.map((it, i) => `<div class="cap-row" data-i="${i}">
                <button class="mini" data-play="${i}" title="Play from here">▶</button>
                <input class="t" data-k="start" value="${fmtT(it.start)}" title="Start (m:ss.s)">
                <input class="t" data-k="end" value="${fmtT(it.end)}" title="End (m:ss.s)">
                <input class="txt" data-k="text" value="${esc(it.text)}" maxlength="80">
                <button class="mini" data-add="${i}" title="Add a caption after this one">＋</button>
                <button class="mini" data-del="${i}" title="Delete">×</button>
              </div>`).join('')}
            </div>
            <p class="muted" style="font-size:12px;margin:8px 0 0">Tip: wrap a word in *stars* to make it pop in green.</p>
          </div>
        </div>` : busy ? '' : `<div class="empty" style="padding:20px">No captions yet. ${c.mode === 'auto' ? 'Hit “Generate captions”.' : 'Paste your script and hit “Time it to the speech”.'}</div>`}` : ''}`;

  $('#capOn').onchange = (e) => saveCaptions({ enabled: e.target.checked });
  if (!c.enabled) return;
  card.querySelectorAll('#capMode button').forEach((b) => (b.onclick = () => saveCaptions({ mode: b.dataset.m })));
  [['capStyle', 'style'], ['capSize', 'size'], ['capPos', 'position']].forEach(([id, key]) =>
    card.querySelectorAll(`#${id} button`).forEach((b) => (b.onclick = () => saveCaptions({ [key]: b.dataset.v }))));
  $('#capUpper').onchange = (e) => saveCaptions({ uppercase: e.target.checked });
  if ($('#capScript')) $('#capScript').addEventListener('input', (e) => { P.captions = { ...cap(), script: e.target.value }; saveCaptionsSoon(); });
  if ($('#capGen')) $('#capGen').onclick = async () => {
    try {
      P = await api('POST', `/api/projects/${P.id}/captions/generate`, { mode: c.mode, script: $('#capScript')?.value || '' });
      renderCaptions();
      poll();
    } catch (e) { toast(e.message, true); }
  };

  const list = $('#capList');
  if (list) {
    list.addEventListener('input', (e) => {
      const row = e.target.closest('.cap-row');
      if (!row || e.target.dataset.k !== 'text') return;
      P.captions.items[+row.dataset.i].text = e.target.value;
      drawCaption();
      saveCaptionsSoon();
    });
    list.addEventListener('change', (e) => {
      const row = e.target.closest('.cap-row');
      const k = e.target.dataset.k;
      if (!row || (k !== 'start' && k !== 'end')) return;
      const it = P.captions.items[+row.dataset.i];
      const v = parseT(e.target.value);
      if (isNaN(v) || (k === 'start' && v >= it.end) || (k === 'end' && v <= it.start)) {
        e.target.value = fmtT(it[k]);
        return toast('Use m:ss.s, with the start before the end', true);
      }
      it[k] = Math.round(v * 100) / 100;
      delete it.wt; // hand-edited timing: spread the highlight evenly instead
      e.target.value = fmtT(it[k]);
      drawCaption();
      saveCaptions({}, false);
    });
    list.querySelectorAll('[data-del]').forEach((b) => (b.onclick = () => {
      const items = [...c.items];
      items.splice(+b.dataset.del, 1);
      saveCaptions({ items });
    }));
    list.querySelectorAll('[data-add]').forEach((b) => (b.onclick = async () => {
      const i = +b.dataset.add, items = [...c.items];
      const cur = items[i], next = items[i + 1];
      const start = cur.end, end = next ? Math.max(start + 0.3, next.start) : start + 1.5;
      items.splice(i + 1, 0, { id: Date.now(), start, end, text: '' });
      await saveCaptions({ items });
      $(`#capList .cap-row[data-i="${i + 1}"] .txt`)?.focus();
    }));
    list.querySelectorAll('[data-play]').forEach((b) => (b.onclick = () => {
      const v = $('#capVideo');
      if (!v) return;
      v.currentTime = P.captions.items[+b.dataset.play].start + 0.01;
      v.play().catch(() => {});
    }));
  }

  const v = $('#capVideo');
  if (v) {
    const fit = () => {
      if (!v.videoWidth) return;
      const stage = $('#capStage'), frame = $('#capFrame');
      if (!stage || !frame) return;
      const ar = v.videoWidth / v.videoHeight, maxH = 460;
      const w = Math.min(stage.clientWidth, maxH * ar);
      frame.style.width = w + 'px';
      frame.style.height = w / ar + 'px';
      drawCaption();
    };
    v.addEventListener('loadedmetadata', fit);
    new ResizeObserver(fit).observe($('#capStage'));
    const loop = () => { drawCaption(); if (!v.paused) capRaf = requestAnimationFrame(loop); };
    v.addEventListener('play', loop);
    v.addEventListener('seeked', drawCaption);
    v.addEventListener('timeupdate', drawCaption);
  }
}

// Browser approximation of the burned-in look (lib/captions.js is the source of truth).
function drawCaption() {
  const v = $('#capVideo'), line = $('#capLine');
  if (!v || !line || !v.videoWidth) return;
  const c = cap();
  const t = v.currentTime;
  const i = c.items.findIndex((it) => t >= it.start && t < it.end);
  document.querySelectorAll('#capList .cap-row.now').forEach((r) => r.classList.remove('now'));
  if (i === -1) { line.innerHTML = ''; return; }
  $(`#capList .cap-row[data-i="${i}"]`)?.classList.add('now');
  const it = c.items[i];
  const words = it.text.split(/\s+/).filter(Boolean);
  const weights = words.map((w) => capClean(w).length + 2);
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  let acc = 0, active = words.length - 1;
  if (Array.isArray(it.wt) && it.wt.length === words.length) {
    // Real word times from the speech: highlight the last word that has started.
    active = Math.max(0, it.wt.findLastIndex(([s]) => t >= s));
  } else {
    for (let k = 0; k < words.length; k++) {
      acc += weights[k];
      if (t < it.start + ((it.end - it.start) * acc) / total) { active = k; break; }
    }
  }
  const scale = $('#capFrame').clientWidth / v.videoWidth;
  const fs = Math.min(v.videoWidth, v.videoHeight) * (CAP_SIZE[c.size] || CAP_SIZE.m) * scale;
  const vertical = v.videoWidth < v.videoHeight;
  const y = c.position === 'top' ? (vertical ? 0.2 : 0.14) : c.position === 'middle' ? 0.5 : vertical ? 0.66 : 0.84;
  line.className = `cap-line ${c.style}` + (c.uppercase && c.style !== 'clean' ? ' upper' : '');
  line.style.fontSize = fs + 'px';
  line.style.top = y * 100 + '%';
  const karaoke = c.style !== 'clean';
  line.innerHTML = `<span>${words.map((w, k) => `<span class="${karaoke && k === active ? 'on' : w.includes('*') ? 'em' : ''}">${esc(capClean(w))}</span>`).join(' ')}</span>`;
}

// ---------------- subscribe / follow buttons ----------------
const POSITIONS = [
  ['auto', 'Auto: find the calmest spot'], ['tl', 'Top left'], ['tc', 'Top centre'], ['tr', 'Top right'],
  ['ml', 'Middle left (vertical videos)'], ['bl', 'Bottom left'], ['bc', 'Bottom centre'], ['br', 'Bottom right'],
];
let previewV = Date.now();

function renderCta() {
  const card = $('#ctaCard');
  const c = { enabled: true, when: 'end', endCard: false, position: 'auto', ...P.cta };
  const b = app.brand || {};
  card.innerHTML = `
    <div class="slots-head">
      <div><h2 style="margin:0">Subscribe & follow buttons</h2>
        <span class="muted" style="font-size:12px">Animated buttons added after the merge. The app watches the video to place them where they won't cover the action.</span></div>
      <label class="check"><input type="checkbox" id="ctaOn" ${c.enabled ? 'checked' : ''}> On</label>
    </div>
    ${c.enabled ? `
      <div class="brand-row">
        <div class="avatar-pick" id="avPick" title="Upload your channel picture">
          ${b.avatar ? `<img src="${esc(b.avatar)}" alt="">` : `<span>${esc((b.name || '?')[0].toUpperCase())}</span>`}
          <em>Change</em>
        </div>
        <label class="f">YouTube channel name<input type="text" id="bName" maxlength="60" value="${esc(b.name)}" placeholder="Curious Minds"></label>
        <label class="f">Instagram handle<input type="text" id="bHandle" maxlength="30" value="${esc(b.handle)}" placeholder="@curiousminds"></label>
        <label class="f" style="max-width:70px;min-width:70px">Colour<input type="color" id="bColor" value="${esc(b.color || '#2a78d6')}"></label>
        <input type="file" id="avFile" accept="image/png,image/jpeg,image/webp" hidden>
      </div>
      <p class="muted" style="font-size:12px;margin:-6px 0 14px">Your channel name, handle and picture are saved for every video. Click the circle to upload a picture.</p>
      <div class="cta-grid">
        <div class="f">When should the pop-up appear?
          <div class="seg" id="ctaWhen">
            ${[['end', 'End of video'], ['mid', 'Mid-video'], ['both', 'Both'], ['off', 'No pop-up']].map(([k, l]) => `<button data-w="${k}" class="${c.when === k ? 'on' : ''}">${l}</button>`).join('')}
          </div>
        </div>
        <label class="f">Where?
          <select id="ctaPos">${POSITIONS.map(([k, l]) => `<option value="${k}" ${c.position === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
        </label>
      </div>
      <label class="check" style="margin-bottom:14px"><input type="checkbox" id="ctaEnd" ${c.endCard ? 'checked' : ''}>
        Add a 4.5-second end screen (the last frame blurred, with a big button)</label>
      <div class="cta-previews" id="ctaPreviews"></div>` : ''}`;

  const saveCta = async (patch) => {
    try {
      P = await api('PATCH', '/api/projects/' + P.id, { cta: { ...c, ...patch } });
      renderCta();
      renderPipeline();
    } catch (e) { toast(e.message, true); }
  };
  $('#ctaOn').onchange = (e) => saveCta({ enabled: e.target.checked });
  if (!c.enabled) return;
  card.querySelectorAll('#ctaWhen button').forEach((btn) => (btn.onclick = () => saveCta({ when: btn.dataset.w })));
  $('#ctaPos').onchange = (e) => saveCta({ position: e.target.value });
  $('#ctaEnd').onchange = (e) => saveCta({ endCard: e.target.checked });

  const saveBrand = debounce(async () => {
    try {
      app.brand = await api('POST', '/api/settings/brand', { name: $('#bName').value.trim(), handle: $('#bHandle').value.trim(), color: $('#bColor').value });
      const av = $('#avPick span');
      if (av) av.textContent = (app.brand.name || '?')[0].toUpperCase();
      brandChanged();
    } catch (e) { toast(e.message, true); }
  }, 600);
  ['bName', 'bHandle'].forEach((i) => $('#' + i).addEventListener('input', saveBrand));
  $('#bColor').addEventListener('change', saveBrand);
  $('#avPick').onclick = () => $('#avFile').click();
  $('#avFile').onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    const fd = new FormData();
    fd.append('avatar', f);
    try {
      const r = await fetch('/api/settings/brand/avatar', { method: 'POST', body: fd });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error);
      app.brand = j;
      renderCta();
      brandChanged();
    } catch (err) { toast(err.message, true); }
  };
  renderCtaPreviews();
}

async function brandChanged() {
  previewV = Date.now();
  renderCtaPreviews();
  // A video that's already rendered still shows the old name and picture.
  if (P.status === 'review') {
    P = await api('PATCH', '/api/projects/' + P.id, { cta: P.cta });
    renderPipeline();
  }
}

function renderCtaPreviews() {
  const el = $('#ctaPreviews');
  if (!el) return;
  const c = { when: 'end', endCard: false, ...P.cta };
  const plats = ['youtube', 'instagram'].filter((k) => P.platforms[k]);
  if (!plats.length) plats.push('youtube');
  const w = P.base?.width || 1280, h = P.base?.height || 720;
  const img = (kind, k) => `/api/cta/preview?kind=${kind}&platform=${k}&w=${w}&h=${h}&v=${previewV}`;
  const name = { youtube: 'YouTube', instagram: 'Instagram' };
  el.innerHTML = plats.map((k) => `
    ${c.when !== 'off' ? `<figure><div class="pv pop"><img src="${img('popup', k)}" alt=""></div><figcaption>${name[k]} pop-up (animates: pops in, gets clicked)</figcaption></figure>` : ''}
    ${c.endCard ? `<figure><div class="pv end"><img src="${img('end', k)}" alt=""></div><figcaption>${name[k]} end screen</figcaption></figure>` : ''}`).join('');
}

// ---------------- render / review / publish ----------------
let viewTab = 'youtube';

function renderPipeline() {
  const card = $('#pipeCard');
  if (!card) return;
  $('#hBadge').innerHTML = badge(P.status);
  const clips = P.slots.filter(Boolean);
  const c = app.connections;
  const targets = ['youtube', 'instagram'].filter((k) => P.platforms[k]);
  const label = { youtube: 'YouTube', instagram: 'Instagram' };
  const outs = P.outputs || {};
  const errs = Object.entries(P.errors || {});
  const ctaOn = P.cta?.enabled && (P.cta.when !== 'off' || P.cta.endCard);
  const capOn = P.captions?.enabled && P.captions.items?.length;
  const onlyButtons = P.base && !P.baseStale && Object.keys(outs).length;

  let html = P.error ? `<div class="err">${esc(P.error)}</div>` : '';

  if (P.status === 'rendering') {
    html += `<h2 id="phase">${esc(P.renderPhase || 'Rendering…')}</h2>
      <div class="progress"><div style="width:${P.renderProgress}%"></div></div>
      <p class="muted" id="pct" style="margin:8px 0 0">${P.renderProgress}% · you can leave this page, it keeps going</p>`;
  } else if (P.status === 'draft') {
    const extras = [capOn && 'captions', ctaOn && 'buttons'].filter(Boolean).join(' & ');
    const what = onlyButtons ? 'Apply changes (quick re-render)' : extras ? `Merge, remove watermark & add ${extras}` : 'Merge & remove watermark';
    const versions = targets.length > 1 ? 'a YouTube and an Instagram version' : `a ${label[targets[0] || 'youtube']} version`;
    html += `<h2>Build the final video</h2>
      ${Object.keys(outs).length ? `<div class="note" style="margin-bottom:12px">${onlyButtons
        ? 'Captions or button settings changed. Only those get redone, so the clips are not merged again.'
        : 'Clips or watermark changed since the last render. Render again to update the final video.'}</div>` : ''}
      <div class="row" style="justify-content:space-between">
        <span class="muted">${clips.length ? `${clips.length} clip${clips.length > 1 ? 's' : ''} in order · empty boxes are skipped${ctaOn || capOn ? ` · makes ${versions}` : ''}` : 'Add your Flow clips above to start.'}</span>
        <button class="btn primary" id="renderBtn" ${clips.length ? '' : 'disabled'}>${what}</button>
      </div>`;
  } else if (Object.keys(outs).length) {
    const tabs = Object.keys(outs);
    if (!outs[viewTab]) viewTab = tabs[0];
    const o = outs[viewTab];
    const endAt = Math.max(0, o.duration - 4.5);
    html += `<div class="final">
      <div class="row" style="justify-content:space-between;margin-bottom:12px">
        <h2 style="margin:0">${P.status === 'published' ? 'Final video' : 'Review the final video'}</h2>
        <div class="row">
          ${tabs.length > 1 ? `<div class="seg" id="verTabs">${tabs.map((k) => `<button data-k="${k}" class="${k === viewTab ? 'on' : ''}">${label[k]} version</button>`).join('')}</div>` : ''}
          <a class="btn sm" href="${esc(o.url)}" download="${esc(P.title)} (${label[viewTab]}).mp4">Download</a>
          ${P.status !== 'publishing' ? `<button class="btn sm" id="rerender">Render again</button>` : ''}
        </div>
      </div>
      <video src="${esc(o.url)}" controls playsinline preload="metadata"></video>
      <div class="facts"><span>Length <b>${dur(o.duration)}</b></span><span>Size <b>${o.width}×${o.height}</b> ${o.height > o.width ? '(vertical)' : '(landscape)'}</span><span>File <b>${mb(o.size)}</b></span><span>Clips <b>${clips.length}</b></span>${o.captions ? `<span>Captions <b>${o.captions} lines</b></span>` : ''}</div>
      ${(o.placements || []).length || o.endCard ? `<div class="placements"><b>Buttons in this version</b><ul>
        ${(o.placements || []).map((pl) => `<li><span class="when">${dur(pl.start)}</span>${pl.when === 'mid' ? 'Mid-video' : 'End'} pop-up at the <b>${esc(pl.label)}</b>. ${esc(pl.reason)}, ${esc(pl.why)}. <a href="#" data-seek="${pl.start}">Jump there</a></li>`).join('')}
        ${o.endCard ? `<li><span class="when">${dur(endAt)}</span>End screen with the ${viewTab === 'youtube' ? 'Subscribe button and bell' : 'Follow button'}. <a href="#" data-seek="${endAt.toFixed(2)}">Jump there</a></li>` : ''}
      </ul></div>` : ''}
      ${o.width > o.height && P.platforms.instagram ? `<div class="note" style="margin-bottom:12px">This video is landscape. Instagram Reels show it with black bars. Vertical (9:16) Flow clips look much better on Reels and Shorts.</div>` : ''}
    </div>`;

    // YouTube stays manual until Google audits the API project (API uploads are locked private before that).
    const pending = targets.filter((k) => !P.results?.[k]);
    const auto = pending.filter((k) => k !== 'youtube' || c.ytAuto);
    const manual = pending.filter((k) => !auto.includes(k));
    const missing = auto.filter((k) => !c.canPost?.[k]);

    if (P.status === 'review') {
      html += `<div class="row" style="justify-content:space-between;border-top:1px solid var(--border);padding-top:14px">
        <span class="muted">${auto.length ? `Publishes to ${auto.map((k) => label[k]).join(' + ')} automatically` : targets.length ? 'Nothing to auto-publish for this video' : '<b>No platform picked</b>, so tick one under Details'}
          ${missing.length ? `<br><span style="color:var(--bad)">Connect ${missing.map((k) => label[k]).join(' & ')} on the <a href="#settings">Login</a> page first.</span>` : ''}</span>
        ${auto.length ? `<div class="row" style="gap:8px">
          ${P.schedule ? '' : `<button class="btn" id="queueBtn" ${missing.length ? 'disabled' : ''} title="Posts it automatically on the next free day at your daily post time">🗓 Add to queue</button>`}
          <button class="btn good" id="approveBtn" ${missing.length ? 'disabled' : ''}>✓ Approve & publish now</button></div>` : ''}
      </div>`;
    }
    if (P.schedule) {
      html += `<div class="note sched"><span>🗓 Posts automatically <b>${new Date(P.schedule.at).toLocaleString('en-IN', { weekday: 'long', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</b>${P.status === 'draft' ? '. <b>You changed something</b>: render and check it again before then, or the post is skipped.' : '. Keep your PC on with Flow Studio running.'}</span>
        <span class="row" style="gap:6px"><a class="btn sm" href="#plan/queue">Change</a><button class="btn sm" id="unqueueBtn">Cancel</button></span></div>`;
    }
    if (P.scheduleError) html += `<div class="err">${esc(P.scheduleError)}</div>`;

    if (['publishing', 'published'].includes(P.status) || errs.length) {
      html += `<div style="border-top:1px solid var(--border);padding-top:10px;margin-top:4px">
        ${targets.filter((k) => P.results?.[k] || auto.includes(k)).map((k) => {
          const r = P.results?.[k], err = P.errors?.[k], pct = P.publishProgress?.[k] || 0;
          return `<div class="pub-row"><b>${label[k]}</b>
            ${r ? `<span class="badge published">Live ✓${r.manual ? ' · posted by you' : ''}</span>` : err ? `<span style="color:var(--bad);font-size:12px">${esc(err)}${P.errorShots?.[k] ? ` · <a href="${esc(P.errorShots[k])}" target="_blank">See what it saw</a>` : ''}${P.needsLogin?.[k] ? ` · <a href="#" data-relogin="${k}">Log in again</a>` : ''}</span>` : `<div><div class="progress"><div style="width:${pct}%"></div></div><div class="muted" style="font-size:12px;margin-top:4px">${esc(P.publishStep?.[k] || (pct ? "" : "Waiting its turn…"))}</div></div>`}
            ${r ? `<a href="${esc(r.url)}" target="_blank">Open ↗</a>` : `<span class="muted">${err ? 'failed' : pct + '%'}</span>`}</div>`;
        }).join('')}
        ${P.status === 'published' && auto.length ? `<button class="btn" id="approveBtn">Retry failed platforms</button>` : ''}
        ${unpublishBlock()}
      </div>`;
    }

    // Post by hand, then paste the link so the dashboard tracks views.
    if (P.status !== 'publishing') {
      const linkable = [...manual, ...auto];
      html += linkable.map((k) => {
        const must = manual.includes(k);
        return `<div class="manual-row ${must ? 'must' : ''}">
          <div><b>${label[k]}${must ? ': post this one yourself' : ''}</b>
            <span class="muted">${must
              ? 'Download the <b>YouTube version</b>, upload it in the YouTube app or Studio (tick “Altered or synthetic content: Yes”), then paste the link here so the dashboard tracks it.'
              : 'Posted it yourself instead? Paste the link so the dashboard tracks it.'}</span></div>
          <div class="row" style="flex-wrap:nowrap">
            <input type="text" data-link="${k}" placeholder="${k === 'youtube' ? 'https://youtube.com/shorts/…' : 'https://instagram.com/reel/…'}">
            <button class="btn sm" data-savelink="${k}">Save link</button>
          </div>
        </div>`;
      }).join('');
    }
  }
  card.innerHTML = html;

  const go = async () => {
    try { P = await api('POST', `/api/projects/${P.id}/render`); renderPipeline(); poll(); } catch (e) { toast(e.message, true); }
  };
  if ($('#renderBtn')) $('#renderBtn').onclick = go;
  if ($('#rerender')) $('#rerender').onclick = go;
  card.querySelectorAll('#verTabs button').forEach((b) => (b.onclick = () => { viewTab = b.dataset.k; renderPipeline(); }));
  card.querySelectorAll('[data-seek]').forEach((a) => (a.onclick = (e) => {
    e.preventDefault();
    const v = card.querySelector('.final video');
    v.currentTime = +a.dataset.seek;
    v.play().catch(() => {});
  }));
  card.querySelectorAll('[data-relogin]').forEach((a) => (a.onclick = async (e) => {
    e.preventDefault();
    try { await api('POST', '/api/browser/login', { platform: a.dataset.relogin }); toast('Log in in the Chrome window, close it, then click Retry'); }
    catch (err) { toast(err.message, true); }
  }));
  const un = $('#unpublishBtn');
  if (un) un.onclick = async () => {
    if (un.dataset.armed !== '1') {
      un.dataset.armed = '1';
      un.textContent = '⚠ Click again: deletes it forever from ' + Object.keys(P.results).map((k) => (k === 'youtube' ? 'YouTube' : 'Instagram')).join(' + ');
      setTimeout(() => { if (un.isConnected) { un.dataset.armed = ''; un.textContent = '🗑 Delete from all platforms'; } }, 5000);
      return;
    }
    un.disabled = true;
    try { P = await api('POST', `/api/projects/${P.id}/unpublish`); renderPipeline(); poll(); } catch (e) { toast(e.message, true); un.disabled = false; }
  };
  card.querySelectorAll('[data-savelink]').forEach((b) => (b.onclick = async () => {
    const k = b.dataset.savelink;
    const url = card.querySelector(`[data-link="${k}"]`).value.trim();
    if (!url) return toast('Paste the video link first', true);
    b.disabled = true;
    try {
      P = await api('POST', `/api/projects/${P.id}/link`, { platform: k, url });
      toast('Linked. Views will show on the Dashboard.');
      renderPipeline();
    } catch (err) { toast(err.message, true); b.disabled = false; }
  }));
  if ($('#queueBtn')) $('#queueBtn').onclick = async (e) => {
    e.target.disabled = true;
    try {
      P = await api('POST', `/api/projects/${P.id}/schedule`, { at: 'next' });
      toast('Queued. It posts ' + new Date(P.schedule.at).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }));
      renderPipeline();
    } catch (err) { toast(err.message, true); e.target.disabled = false; }
  };
  if ($('#unqueueBtn')) $('#unqueueBtn').onclick = async () => { P = await api('DELETE', `/api/projects/${P.id}/schedule`); renderPipeline(); };
  if ($('#approveBtn')) $('#approveBtn').onclick = async (e) => {
    if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
    e.target.disabled = true;
    try { P = await api('POST', `/api/projects/${P.id}/approve`); renderPipeline(); poll(); } catch (err) { toast(err.message, true); e.target.disabled = false; }
  };
}

// Delete-from-everywhere button + live progress while it runs.
function unpublishBlock() {
  const u = P.unpublish || {};
  const label = { youtube: 'YouTube', instagram: 'Instagram' };
  const posted = Object.keys(P.results || {});
  let html = '';
  if (u.state === 'running') {
    html += `<div class="note" style="margin-top:12px"><span class="spin"></span> Deleting… ${Object.entries(u.step || {}).map(([k, s]) => `<b>${label[k]}:</b> ${esc(s)}`).join(' · ')}</div>`;
  } else {
    if (u.state === 'error') html += Object.entries(u.errors || {}).map(([k, e]) => `<div class="err" style="margin-top:12px">${label[k]}: ${esc(e)}</div>`).join('');
    if (posted.length && P.status === 'published') {
      html += `<div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn danger" id="unpublishBtn">🗑 Delete from all platforms</button></div>`;
    }
  }
  return html;
}

function poll() {
  clearTimeout(pollTimer);
  if (!['rendering', 'publishing'].includes(P?.status) && P?.captionJob?.state !== 'running' && P?.unpublish?.state !== 'running') return;
  pollTimer = setTimeout(async () => {
    if (!location.hash.startsWith('#project/' + P.id)) return;
    const prev = P.status;
    const prevJob = JSON.stringify(P.captionJob || {});
    P = await api('GET', '/api/projects/' + P.id);
    if (JSON.stringify(P.captionJob || {}) !== prevJob) {
      renderCaptions();
      if (P.captionJob?.state === 'done') { toast(`${P.captionJob.count} captions ready. Edit anything below.`); renderPipeline(); }
    }
    if (P.status !== prev || P.status === 'publishing' || P.unpublish?.state === 'running' || prevJob !== JSON.stringify(P.captionJob || {})) renderPipeline();
    else {
      const bar = $('#pipeCard .progress > div');
      if (bar) bar.style.width = P.renderProgress + '%';
      if ($('#pct')) $('#pct').textContent = `${P.renderProgress}% · you can leave this page, it keeps going`;
      if ($('#phase')) $('#phase').textContent = P.renderPhase || 'Rendering…';
    }
    if (P.status === 'review' && prev === 'rendering') { toast('Final video ready. Review it below.'); renderCtaPreviews(); }
    if (prev === 'publishing' && P.status !== 'publishing') {
      const failed = Object.keys(P.errors || {});
      const msg = failed.length ? `Couldn’t post to ${failed.map((k) => (k === 'youtube' ? 'YouTube' : 'Instagram')).join(' & ')}. Open Flow Studio to see why.` : 'Posted everywhere ✓';
      failed.length ? toast(msg, true) : toast('Published!');
      if ('Notification' in window && Notification.permission === 'granted') new Notification(`“${P.title}”`, { body: msg });
      loadState();
    }
    poll();
  }, 1200);
}

// ---------------- settings ----------------
function loginCard(k, c) {
  const b = c.browser || {};
  const on = b.login?.[k];
  const name = k === 'youtube' ? 'YouTube' : 'Instagram';
  const tip = k === 'youtube'
    ? 'Log in with your Google account. No channel yet? YouTube Studio will ask you to create one right after you log in. Do it in the same window (1 minute).'
    : 'Use a Professional (Creator) account, and keep Instagram’s language set to English.';
  return `<div class="card login-card">
    <div class="row" style="justify-content:space-between">
      <h2 style="margin:0"><i class="key ${k === 'youtube' ? 'yt' : 'ig'}"></i>${name}</h2>
      ${on ? '<span class="badge published">Connected ✓</span>' : '<span class="badge draft">Not connected</span>'}
    </div>
    <p class="muted" style="font-size:13px;margin:10px 0 14px">${on
      ? `Approved videos post to ${name} automatically, through Chrome, at a person's pace.`
      : tip}</p>
    ${on
      ? `<div class="row"><button class="btn" data-test="${k}">Test</button><button class="btn" data-logout="${k}">Log out</button></div>`
      : `<button class="btn primary" data-login="${k}">Log in to ${name}</button>`}
  </div>`;
}

function ytKeyCard(c) {
  const on = c.youtube?.statsKey;
  return `<div class="card">
        <div class="row" style="justify-content:space-between;margin-bottom:12px">
          <h2 style="margin:0">📊 YouTube stats on the Dashboard</h2>
          ${on ? `<span class="badge published">Connected</span>` : `<span class="badge draft">Not connected</span>`}
        </div>
        ${on ? `<p class="muted" style="font-size:13px;margin:0 0 12px">Views, likes, comments and subscribers update every 30 minutes.</p>
          <button class="btn danger" data-disc="youtube-key">Remove key</button>` : `
          <ol class="steps">
            <li>Open <a href="https://console.cloud.google.com/projectcreate" target="_blank">Google Cloud: new project</a>, name it “Flow Studio” and click <b>Create</b>. Free, no card needed.</li>
            <li>Make sure “Flow Studio” is the project picked at the top of the page.</li>
            <li>Open <a href="https://console.cloud.google.com/apis/library/youtube.googleapis.com" target="_blank">YouTube Data API v3</a> and click <b>Enable</b>.</li>
            <li>Open <a href="https://console.cloud.google.com/apis/credentials" target="_blank">Credentials</a> → <b>+ Create credentials</b> → <b>API key</b>, and copy it.</li>
            <li>Paste it below.</li>
          </ol>
          <form id="ytKeyForm" style="margin-top:12px">
            <label class="f">YouTube API key<input type="password" id="ytKey" required placeholder="AIza…"></label>
            <button class="btn primary">Save & verify</button>
          </form>`}
        <p class="muted" style="font-size:12px;margin:12px 0 0">Reads only public numbers. It can't upload or change anything. Free quota: 10,000 units a day, and a refresh uses about 2.</p>
      </div>`;
}

function groqCard(c) {
  return `<div class="card">
        <div class="row" style="justify-content:space-between;margin-bottom:12px">
          <h2 style="margin:0">✨ Hinglish captions (Groq)</h2>
          ${c.groq?.connected ? `<span class="badge published">Connected</span>` : `<span class="badge draft">Not connected</span>`}
        </div>
        ${c.groq?.connected ? `<button class="btn danger" data-disc="groq">Remove key</button>` : `
          <ol class="steps">
            <li>Open <a href="https://console.groq.com/keys" target="_blank">console.groq.com/keys</a> and sign in with Google. It's free, no card needed.</li>
            <li>Click <b>Create API Key</b>, name it “Flow Studio”, and copy it.</li>
            <li>Paste it below.</li>
          </ol>
          <form id="groqForm" style="margin-top:12px">
            <label class="f">Groq API key<input type="password" id="groqKey" required placeholder="gsk_…"></label>
            <button class="btn primary">Save & verify</button>
          </form>`}
        <p class="muted" style="font-size:12px;margin:12px 0 0">Used to understand the speech in your clips (Whisper large-v3) and write it as Hinglish captions. Your audio goes to Groq only when you click Generate. Without a key, captions are made offline in English.</p>
      </div>`;
}

function bindLogin(c) {
  view.querySelectorAll('[data-login]').forEach((btn) => (btn.onclick = async () => {
    try {
      await api('POST', '/api/browser/login', { platform: btn.dataset.login });
      toast('Log in in the Chrome window that opened, then close that window');
      route();
    } catch (e) { toast(e.message, true); }
  }));
  view.querySelectorAll('[data-logout]').forEach((btn) => (btn.onclick = async () => {
    btn.disabled = true;
    try { await api('POST', '/api/browser/logout', { platform: btn.dataset.logout }); route(); } catch (e) { toast(e.message, true); btn.disabled = false; }
  }));
  const bg = $('#bgMode');
  if (bg) bg.onchange = () => api('POST', '/api/settings/browser-background', { on: bg.checked }).then(() => toast(bg.checked ? 'Posting in the background' : 'Posting with the window visible'));
  view.querySelectorAll('[data-test]').forEach((btn) => (btn.onclick = async () => {
    const k = btn.dataset.test;
    btn.disabled = true;
    btn.textContent = 'Testing…';
    const res = await fetch('/api/browser/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ platform: k }) });
    const j = await res.json().catch(() => ({}));
    if (res.ok) toast(`${k === 'youtube' ? 'YouTube' : 'Instagram'} works: logged in, and the upload window opens ✓`);
    else {
      toast(j.error || 'Test failed', true);
      if (j.shot) window.open(j.shot, '_blank');
    }
    route();
  }));
  // While the login window is open, keep checking until it's closed and the login is confirmed.
  if (c.browser?.loginOpen) {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(() => location.hash.startsWith('#settings') && route(), 2500);
  }
}

function renderSettings(params) {
  if (params.get('ok')) toast(params.get('ok'));
  if (params.get('err')) toast(params.get('err'), true);
  if (params.toString()) history.replaceState(null, '', '#settings');
  const c = app.connections;
  view.innerHTML = `
    <div class="head"><div><h1>Login</h1><p class="sub">Log in once. After that, “Approve & publish” posts your video to each platform by itself.</p></div></div>
    ${c.browser?.loginOpen ? '<div class="note" style="margin-bottom:16px"><span class="spin"></span> A Chrome window is open. Log in there, then <b>close that window</b>. This page updates by itself.</div>' : ''}
    ${c.browser?.available ? '' : '<div class="err">Google Chrome isn’t installed, so browser login isn’t available.</div>'}
    <label class="check" style="display:flex;margin-bottom:14px"><input type="checkbox" id="bgMode" ${c.browser?.background !== false ? 'checked' : ''}>
      Post in the background. Chrome works off-screen, and you're only told when something needs you.</label>
    <div class="login-grid">
      ${loginCard('instagram', c)}
      ${loginCard('youtube', c)}
      ${ytKeyCard(c)}
      ${groqCard(c)}
      <div class="card" id="pcCard"><h2>💻 This computer</h2><p class="muted">Loading…</p></div>
    </div>
    <details class="adv">
      <summary>Advanced: official APIs (optional, not needed if you log in above)</summary>
      <div class="grid2" style="grid-template-columns:1fr 1fr;margin-top:14px">
      <div class="card">
        <div class="row" style="justify-content:space-between;margin-bottom:12px">
          <h2 style="margin:0"><i class="key yt"></i>YouTube</h2>
          ${c.youtube.connected ? `<span class="badge published">Connected${c.youtube.name ? ' · ' + esc(c.youtube.name) : ''}</span>` : `<span class="badge draft">Not connected</span>`}
        </div>
        ${c.youtube.connected
          ? `<button class="btn danger" data-disc="youtube">Disconnect</button>`
          : c.youtube.configured
            ? `<a class="btn primary" href="/auth/youtube">Connect YouTube channel</a>`
            : `<ol class="steps">
                <li>Open <a href="https://console.cloud.google.com/projectcreate" target="_blank">Google Cloud Console</a> and create a project called “Flow Studio”.</li>
                <li>Search <b>YouTube Data API v3</b> in the top bar and click <b>Enable</b>.</li>
                <li>Open <b>Google Auth Platform</b> (the OAuth consent screen), click <b>Get started</b>, choose <b>External</b>, and fill in the app name and your email.</li>
                <li>Go to <b>Audience</b> and click <b>Publish app</b>. Without this, Google logs you out every 7 days. You'll see a “Google hasn't verified this app” warning when connecting: click <b>Advanced → Go to Flow Studio</b>. That's fine, it's your own app.</li>
                <li>Go to <b>Clients → Create client → Web application</b> and add this redirect URI: <code>http://localhost:4000/auth/youtube/callback</code></li>
                <li>Copy the client ID and secret into <code>.env</code> as YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET, then restart the app.</li>
              </ol>`}
        <div class="note" style="margin-top:12px;font-size:12px">
          <b>Uploads stay manual until Google's free audit is approved.</b> Before that, YouTube locks API uploads to private. Until then you upload the YouTube version yourself and paste the link, and the dashboard still tracks views. Apply here once connected:
          <a href="https://support.google.com/youtube/contact/yt_api_form" target="_blank">YouTube API audit form</a>.
          <label class="check" style="margin-top:8px;display:flex"><input type="checkbox" id="ytAudited" ${c.ytAudited ? 'checked' : ''}> Google approved my audit, so upload to YouTube automatically</label>
        </div>
      </div>
      <div class="card">
        <div class="row" style="justify-content:space-between;margin-bottom:12px">
          <h2 style="margin:0"><i class="key ig"></i>Instagram</h2>
          ${c.instagram.connected ? `<span class="badge published">Connected${c.instagram.name ? ' · ' + esc(c.instagram.name) : ''}</span>` : `<span class="badge draft">Not connected</span>`}
        </div>
        ${c.instagram.connected ? `<button class="btn danger" data-disc="instagram">Disconnect</button>` : `
          <ol class="steps">
            <li>Switch your Instagram to a <b>Professional (Creator or Business)</b> account.</li>
            <li>At <a href="https://developers.facebook.com/apps" target="_blank">Meta for Developers</a>, create an app → add <b>Instagram</b> → “API setup with Instagram login”.</li>
            <li>Under <b>Generate access tokens</b>, click <b>Add account</b> and log in with your Instagram, then click <b>Generate token</b> and allow publishing.</li>
            <li>Paste the token below. The app finds your account itself.</li>
          </ol>
          <form id="igForm" style="margin-top:12px">
            <label class="f">Access token<input type="password" id="igToken" required placeholder="IGAA…"></label>
            <button class="btn primary">Save & verify</button>
          </form>`}
        <p class="muted" style="font-size:12px;margin:12px 0 0">Instagram tokens last 60 days. You'll re-paste a fresh one about every two months.</p>
      </div>

    </div>
    </details>`;
  bindLogin(c);
  const au = $('#ytAudited');
  if (au) au.onchange = async () => {
    await api('POST', '/api/settings/youtube-audit', { audited: au.checked });
    toast(au.checked ? 'YouTube will now upload automatically' : 'YouTube uploads set back to manual');
  };
  const yk = $('#ytKeyForm');
  if (yk) yk.onsubmit = async (e) => {
    e.preventDefault();
    const btn = yk.querySelector('button');
    btn.disabled = true; btn.textContent = 'Checking…';
    try {
      const r = await api('POST', '/api/settings/youtube-key', { key: $('#ytKey').value });
      toast(`YouTube stats connected${r.followers != null ? ` · ${r.followers} subscribers` : ''}. See the Dashboard.`);
      route();
    } catch (err) { btn.disabled = false; btn.textContent = 'Save & verify'; toast(err.message, true); }
  };
  const pc = $('#pcCard');
  if (pc) api('GET', '/api/settings/autostart').then((a) => {
    pc.innerHTML = `<h2>💻 This computer</h2>
      <label class="check" style="display:flex"><input type="checkbox" id="autoStart" ${a.on ? 'checked' : ''}> Start Flow Studio with Windows, in the background</label>
      <p class="muted" style="font-size:12px;margin:6px 0 12px">Needed for queued posts and stats while you’re not using it. No window opens; just visit localhost:4000.</p>
      <div class="facts" style="margin:0"><span>Backup <b>${a.lastBackup ? ago(a.lastBackup) : 'not yet'}</b></span></div>
      <p class="muted" style="font-size:12px;margin:6px 0 0">Projects, captions and settings are copied to <code>data\\backups</code> every 6 hours (last 14 days kept). Copy that folder to Google Drive now and then.</p>`;
    $('#autoStart').onchange = async (e) => {
      try { const r = await api('POST', '/api/settings/autostart', { on: e.target.checked }); toast(r.on ? 'Flow Studio will start with Windows' : 'Turned off'); }
      catch (err) { toast(err.message, true); e.target.checked = !e.target.checked; }
    };
  }).catch(() => {});
  const g = $('#groqForm');
  if (g) g.onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api('POST', '/api/settings/groq', { key: $('#groqKey').value });
      toast('Groq connected. Captions will now be in Hinglish.');
      route();
    } catch (err) { toast(err.message, true); }
  };

  view.querySelectorAll('[data-disc]').forEach((b) => (b.onclick = async () => {
    await api('POST', '/api/settings/disconnect/' + b.dataset.disc);
    route();
  }));
  const f = $('#igForm');
  if (f) f.onsubmit = async (e) => {
    e.preventDefault();
    try {
      const r = await api('POST', '/api/settings/instagram', { token: $('#igToken').value });
      toast('Instagram connected: @' + r.username);
      route();
    } catch (err) { toast(err.message, true); }
  };
}

function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

route();
