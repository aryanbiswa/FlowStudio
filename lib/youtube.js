// YouTube Data API v3: OAuth, upload, and stats.
const fs = require('fs');
const { google } = require('googleapis');
const db = require('./db');

const SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
];

function configured() {
  return Boolean(process.env.YOUTUBE_CLIENT_ID && process.env.YOUTUBE_CLIENT_SECRET);
}

function client() {
  const oauth = new google.auth.OAuth2(
    process.env.YOUTUBE_CLIENT_ID,
    process.env.YOUTUBE_CLIENT_SECRET,
    `${process.env.PUBLIC_URL || 'http://localhost:' + (process.env.PORT || 4000)}/auth/youtube/callback`
  );
  const saved = db.get().tokens.youtube;
  if (saved) oauth.setCredentials(saved);
  // Google rotates access tokens — keep the refreshed ones.
  oauth.on('tokens', (t) => {
    db.get().tokens.youtube = { ...db.get().tokens.youtube, ...t };
    db.save();
  });
  return oauth;
}

const connected = () => configured() && Boolean(db.get().tokens.youtube?.refresh_token);

// Public numbers (views, likes, comments, subscribers) only need a free API key, no sign-in.
const apiKey = () => db.get().settings.ytApiKey || process.env.YOUTUBE_API_KEY || '';
const statsReady = () => connected() || Boolean(apiKey());
const statsAuth = () => (connected() ? client() : apiKey());

async function verifyKey(key) {
  const yt = google.youtube({ version: 'v3', auth: key });
  await yt.i18nRegions.list({ part: ['snippet'], hl: 'en' }); // 1 quota unit, fails on a bad key
}

function authUrl() {
  return client().generateAuthUrl({ access_type: 'offline', prompt: 'consent', scope: SCOPES });
}

async function handleCallback(code) {
  const oauth = client();
  const { tokens } = await oauth.getToken(code);
  db.get().tokens.youtube = tokens;
  db.save();
  oauth.setCredentials(tokens);
  const yt = google.youtube({ version: 'v3', auth: oauth });
  const { data } = await yt.channels.list({ part: ['snippet'], mine: true });
  db.get().channel.youtube = { title: data.items?.[0]?.snippet?.title || 'YouTube channel' };
  db.save();
}

async function upload(file, meta, onProgress = () => {}) {
  const yt = google.youtube({ version: 'v3', auth: client() });
  const size = fs.statSync(file).size;
  const res = await yt.videos.insert(
    {
      part: ['snippet', 'status'],
      requestBody: {
        snippet: {
          title: meta.title.slice(0, 100),
          description: meta.description || '',
          tags: meta.tags || [],
          categoryId: '27', // Education
        },
        status: {
          privacyStatus: meta.privacy || 'public',
          selfDeclaredMadeForKids: false,
          // AI-generated footage: YouTube requires this disclosure for realistic synthetic media.
          containsSyntheticMedia: true,
        },
      },
      media: { body: fs.createReadStream(file) },
    },
    { onUploadProgress: (e) => onProgress(Math.round((e.bytesRead / size) * 100)) }
  );
  return { id: res.data.id, url: `https://www.youtube.com/watch?v=${res.data.id}` };
}

async function stats(ids) {
  const yt = google.youtube({ version: 'v3', auth: statsAuth() });
  const out = {};
  let channelId = null;
  for (let i = 0; i < ids.length; i += 50) {
    const { data } = await yt.videos.list({ part: ['statistics', 'snippet'], id: ids.slice(i, i + 50) });
    for (const v of data.items || []) {
      channelId = channelId || v.snippet?.channelId;
      out[v.id] = {
        views: +v.statistics.viewCount || 0,
        likes: +v.statistics.likeCount || 0,
        comments: +v.statistics.commentCount || 0,
      };
    }
  }
  // With only a key there is no "mine", so ask about the channel the videos belong to.
  const who = connected() ? { mine: true } : channelId ? { id: [channelId] } : null;
  let followers = null;
  if (who) {
    const { data } = await yt.channels.list({ part: ['statistics', 'snippet'], ...who });
    const ch = data.items?.[0];
    followers = +ch?.statistics?.subscriberCount || 0;
    if (ch?.snippet?.title) { db.get().channel.youtube = { ...db.get().channel.youtube, title: ch.snippet.title }; }
  }
  return { videos: out, followers };
}

module.exports = { configured, connected, statsReady, apiKey, verifyKey, authUrl, handleCallback, upload, stats };
