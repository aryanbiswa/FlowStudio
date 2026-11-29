// Instagram Reels publishing + insights via the Instagram Graph API.
// Uses resumable upload, so the video does not need a public URL — works from localhost.
const fs = require('fs');
const db = require('./db');

const VERSION = () => process.env.IG_API_VERSION || 'v23.0';
// graph.instagram.com for "Instagram API with Instagram login" tokens (IGAA…),
// graph.facebook.com for Facebook-login tokens (EAA…) tied to a Page.
const HOST = () => process.env.IG_GRAPH_HOST || 'graph.instagram.com';

const creds = () => ({
  token: db.get().settings.igToken || process.env.IG_ACCESS_TOKEN,
  userId: db.get().settings.igUserId || process.env.IG_USER_ID,
});

const connected = () => Boolean(creds().token && creds().userId);

async function graph(path, { method = 'GET', params = {} } = {}) {
  const { token } = creds();
  const url = new URL(`https://${HOST()}/${VERSION()}/${path}`);
  const body = new URLSearchParams({ ...params, access_token: token });
  let res;
  if (method === 'GET') {
    body.forEach((v, k) => url.searchParams.set(k, v));
    res = await fetch(url);
  } else {
    res = await fetch(url, { method, body });
  }
  const json = await res.json();
  if (!res.ok || json.error) throw new Error(`Instagram: ${json.error?.message || res.statusText}`);
  return json;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function verify() {
  // Only the token is needed: look up the account ID it belongs to.
  if (!creds().userId) {
    const who = await graph('me', { params: { fields: 'user_id,username' } });
    db.get().settings.igUserId = String(who.user_id || who.id);
  }
  const me = await graph(creds().userId, { params: { fields: 'username,followers_count' } });
  db.get().channel.instagram = { title: '@' + me.username };
  db.save();
  return me;
}

// For Reels posted by hand: turn instagram.com/reel/<code>/ into the media ID that stats need.
async function findByLink(link) {
  const code = (String(link).match(/instagram\.com\/(?:[\w.]+\/)?(?:reel|reels|p|tv)\/([\w-]+)/) || [])[1];
  if (!code) throw new Error('That doesn’t look like an Instagram post or Reel link');
  let page = await graph(`${creds().userId}/media`, { params: { fields: 'id,permalink', limit: '50' } });
  for (let i = 0; i < 6 && page; i++) {
    const hit = (page.data || []).find((m) => (m.permalink || '').includes(`/${code}`));
    if (hit) return { id: hit.id, url: hit.permalink };
    const next = page.paging?.cursors?.after;
    page = next ? await graph(`${creds().userId}/media`, { params: { fields: 'id,permalink', limit: '50', after: next } }) : null;
  }
  throw new Error('Couldn’t find that Reel on your connected Instagram account');
}

async function upload(file, meta, onProgress = () => {}) {
  const { token, userId } = creds();
  const caption = [meta.description, (meta.tags || []).map((t) => '#' + t.replace(/\s+/g, '')).join(' ')]
    .filter(Boolean)
    .join('\n\n')
    .slice(0, 2200);

  // 1. Create a resumable Reels container.
  const container = await graph(`${userId}/media`, {
    method: 'POST',
    params: { media_type: 'REELS', upload_type: 'resumable', caption, share_to_feed: 'true' },
  });
  onProgress(5);

  // 2. Push the bytes.
  const data = fs.readFileSync(file);
  const up = await fetch(
    container.uri || `https://rupload.facebook.com/ig-api-upload/${VERSION()}/${container.id}`,
    {
      method: 'POST',
      headers: { Authorization: `OAuth ${token}`, offset: '0', file_size: String(data.length) },
      body: data,
    }
  );
  if (!up.ok) throw new Error(`Instagram upload failed: ${await up.text()}`);
  onProgress(60);

  // 3. Wait for Instagram to finish processing (can take a few minutes).
  for (let i = 0; i < 60; i++) {
    const s = await graph(container.id, { params: { fields: 'status_code,status' } });
    if (s.status_code === 'FINISHED') break;
    if (s.status_code === 'ERROR' || s.status_code === 'EXPIRED')
      throw new Error(`Instagram processing ${s.status_code}: ${s.status || ''}`);
    onProgress(60 + Math.min(30, i));
    await sleep(10000);
  }

  // 4. Publish.
  const pub = await graph(`${userId}/media_publish`, { method: 'POST', params: { creation_id: container.id } });
  const info = await graph(pub.id, { params: { fields: 'permalink' } });
  onProgress(100);
  return { id: pub.id, url: info.permalink };
}

async function stats(ids) {
  const out = {};
  for (const id of ids) {
    try {
      const m = await graph(id, { params: { fields: 'like_count,comments_count' } });
      let views = 0;
      try {
        const ins = await graph(`${id}/insights`, { params: { metric: 'views' } });
        views = ins.data?.find((d) => d.name === 'views')?.values?.[0]?.value || 0;
      } catch {
        /* insights can lag for very new posts */
      }
      out[id] = { views, likes: m.like_count || 0, comments: m.comments_count || 0 };
    } catch (e) {
      console.warn('IG stats failed for', id, e.message);
    }
  }
  const me = await graph(creds().userId, { params: { fields: 'followers_count' } });
  return { videos: out, followers: me.followers_count || 0 };
}

module.exports = { connected, verify, upload, stats, findByLink };
