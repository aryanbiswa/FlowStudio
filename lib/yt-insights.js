// Comments (free API key) and private YouTube Analytics (Google sign-in, read-only).
const { google } = require('googleapis');
const db = require('./db');
const youtube = require('./youtube');

// ---- comments: public, the API key is enough ----
async function comments(videos) {
  const key = youtube.apiKey();
  if (!key) throw new Error('Add your YouTube API key on the Login page first');
  const yt = google.youtube({ version: 'v3', auth: key });
  const out = [];
  for (const v of videos) {
    try {
      const { data } = await yt.commentThreads.list({ part: ['snippet'], videoId: v.id, maxResults: 50, order: 'time', textFormat: 'plainText' });
      for (const t of data.items || []) {
        const c = t.snippet.topLevelComment.snippet;
        out.push({
          id: t.id, videoId: v.id, videoTitle: v.title, projectId: v.projectId,
          author: c.authorDisplayName, text: c.textDisplay, likes: c.likeCount || 0,
          replies: t.snippet.totalReplyCount || 0, at: c.publishedAt,
        });
      }
    } catch (e) {
      // Comments turned off, or the video was just deleted: skip it.
      if (![403, 404].includes(e.code)) throw e;
    }
  }
  return out.sort((a, b) => b.at.localeCompare(a.at));
}

// ---- analytics: needs a Google sign-in with read-only access ----
const SCOPES = ['https://www.googleapis.com/auth/yt-analytics.readonly', 'https://www.googleapis.com/auth/youtube.readonly'];
const creds = () => {
  const s = db.get().settings.ytOAuth || {};
  return { id: s.clientId || process.env.YOUTUBE_CLIENT_ID || '', secret: s.clientSecret || process.env.YOUTUBE_CLIENT_SECRET || '' };
};
const configured = () => Boolean(creds().id && creds().secret);
const redirect = () => `http://localhost:${process.env.PORT || 4000}/auth/yt-analytics/callback`;

function client() {
  const { id, secret } = creds();
  const o = new google.auth.OAuth2(id, secret, redirect());
  const saved = db.get().tokens.ytAnalytics;
  if (saved) o.setCredentials(saved);
  o.on('tokens', (t) => { db.get().tokens.ytAnalytics = { ...db.get().tokens.ytAnalytics, ...t }; db.save(); });
  return o;
}
const connected = () => configured() && Boolean(db.get().tokens.ytAnalytics?.refresh_token);
const authUrl = () => client().generateAuthUrl({ access_type: 'offline', prompt: 'consent', scope: SCOPES });
async function handleCallback(code) {
  const { tokens } = await client().getToken(code);
  db.get().tokens.ytAnalytics = tokens;
  db.save();
}

const day = (d) => new Date(d).toISOString().slice(0, 10);

/** Per-video retention numbers. "Stayed" = engaged views / views, the same split Studio shows for Shorts. */
async function report(videos) {
  if (!connected() || !videos.length) return {};
  const ya = google.youtubeAnalytics({ version: 'v2', auth: client() });
  const start = day(Math.min(...videos.map((v) => new Date(v.at || Date.now()))) - 86400000);
  const base = { ids: 'channel==MINE', startDate: start, endDate: day(Date.now()), dimensions: 'video', filters: 'video==' + videos.map((v) => v.id).join(','), maxResults: 200, sort: '-views' };
  let rows, cols;
  try {
    const { data } = await ya.reports.query({ ...base, metrics: 'views,engagedViews,averageViewDuration,averageViewPercentage,likes,shares,subscribersGained' });
    rows = data.rows || []; cols = data.columnHeaders.map((c) => c.name);
  } catch (e) {
    // Older API projects may not offer engagedViews yet; retry without it.
    const { data } = await ya.reports.query({ ...base, metrics: 'views,averageViewDuration,averageViewPercentage,likes,shares,subscribersGained' });
    rows = data.rows || []; cols = data.columnHeaders.map((c) => c.name);
  }
  const out = {};
  for (const r of rows) {
    const o = Object.fromEntries(cols.map((c, i) => [c, r[i]]));
    out[o.video] = {
      views: o.views || 0,
      stayed: o.engagedViews != null && o.views ? Math.round((o.engagedViews / o.views) * 1000) / 10 : null,
      avgDuration: o.averageViewDuration ?? null,
      avgPercent: o.averageViewPercentage != null ? Math.round(o.averageViewPercentage * 10) / 10 : null,
      likes: o.likes || 0, shares: o.shares || 0, subs: o.subscribersGained || 0,
    };
  }
  return out;
}

module.exports = { comments, configured, connected, authUrl, handleCallback, report, redirect };
